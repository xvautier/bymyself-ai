import AppKit
import BYMYSELFCore
import SwiftUI

// JSCore and the native kernel stay on one serial executor. A run owns exactly one
// copy of the weights, even when classifying an entire vault.
private actor QwenWorker {
    private var model: ProjectNarrative.Classifier?

    func load(_ file: URL) throws {
        model = try ProjectNarrative.Classifier(file: file) { _, _, _ in }
    }

    func evaluate(_ text: String, stream: AsyncStream<ProjectNarrative.Activity>.Continuation) throws
        -> ProjectNarrative.Classification {
        defer { stream.finish() }
        guard let model else { throw ProjectNarrative.Failure.runtime }
        return try model.classify(text) { stream.yield($0) }
    }
}

@MainActor
final class QwenSession: ObservableObject {
    enum Scope { case one, pending, all }
    @Published private(set) var file: URL?
    @Published private(set) var status = ""
    @Published private(set) var progress: LocalInferenceProgress?
    @Published private(set) var failed = false
    private var picker: NSOpenPanel?
    private var task: Task<Void, Never>?
    private var generation = UUID()

    func select() {
        guard picker == nil, task == nil else { return }
        let panel = NSOpenPanel()
        panel.title = "Choose local classification model"
        panel.message = "Choose a fully downloaded Qwen2.5 1.5B Instruct Q4_K_M GGUF file on this Mac (about 940 MiB)."
        panel.prompt = "Use Model"
        panel.canDownloadUbiquitousContents = false
        panel.canResolveUbiquitousConflicts = false
        panel.resolvesAliases = false
        panel.showsHiddenFiles = true
        picker = panel
        panel.begin { [weak self, weak panel] result in
            guard let self, let panel, panel === self.picker else { return }
            self.picker = nil
            guard result == .OK, let url = panel.url, url.isFileURL else { return }
            self.file = url
            self.failed = false
            self.status = "Ready · choose Try one to test the model before a longer run."
        }
    }

    func reset() {
        generation = UUID()
        let open = picker
        picker = nil
        open?.cancel(nil)
        task?.cancel()
        task = nil
        file = nil
        progress = nil
        failed = false
        status = ""
    }

    func pause() { if progress?.phase == .tagging { progress?.phase = .pausing } }
    func resume() {
        guard progress?.phase == .paused || progress?.phase == .pausing else { return }
        progress?.phase = .tagging
    }
    func stop() {
        guard progress != nil, progress?.phase != .saving else { return }
        progress?.phase = .stopping
        task?.cancel()
    }

    @discardableResult
    func start(_ scope: Scope, file: URL, data: VaultContents, log: ModelActivityLog,
               update: @escaping @MainActor (VaultContents, Bool) async throws -> Void,
               ended: @escaping @MainActor () -> Void) -> Task<Void, Never>? {
        guard task == nil, picker == nil, !log.running else { return nil }
        let pending = data.records.filter { data.needsQwen($0) }
        let records: [InteractionRecord]
        switch scope {
        case .all: records = data.records
        case .pending: records = pending
        case .one: records = Array((pending.isEmpty ? data.records : pending).prefix(1))
        }
        guard !records.isEmpty else { return nil }
        let current = generation
        failed = false
        progress = .init(completed: 0, total: records.count)
        status = "Loading Qwen from disk…"
        let job = Task {
            defer {
                if self.generation == current {
                    self.task = nil
                    self.progress = nil
                    ended()
                }
            }
            let worker = QwenWorker()
            guard current == self.generation else { return }
            var updated = data
            var completed = 0, saved = 0, rejected = 0, skipped = 0
            var currentCall: UUID?
            var failure: Error?
            var writingCheckpoint = false
            do {
                try await worker.load(file)
                for (index, record) in records.enumerated() {
                    try Task.checkCancellation()
                    if self.progress?.phase == .pausing { self.progress?.phase = .paused }
                    while self.progress?.phase == .paused {
                        self.status = "Paused · weights remain in memory."
                        try await Task.sleep(for: .milliseconds(120))
                    }
                    try Task.checkCancellation()
                    self.status = "Running · message \((index + 1).formatted()) of \(records.count.formatted())"
                    let name = [record.sourceName, record.relativePath, record.role].filter { !$0.isEmpty }.joined(separator: " · ")
                    let (events, sink) = AsyncStream<ProjectNarrative.Activity>.makeStream()
                    let reader = Task { @MainActor in
                        // Empty review envelopes never start a model pass or a log entry.
                        for await pass in events {
                            guard self.generation == current else { return }
                            if currentCall == nil {
                                currentCall = log.start(project: "Classification \(index + 1) · \(name)", classification: true)
                            }
                            if let currentCall { log.receive(pass, for: currentCall) }
                        }
                    }
                    let result: ProjectNarrative.Classification
                    do { result = try await worker.evaluate(record.text, stream: sink) }
                    catch { await reader.value; throw error }
                    await reader.value
                    try Task.checkCancellation()
                    let event = LocalInferenceEvent(recordID: record.id, inputTokens: result.inputTokens,
                        tags: result.tags, projectNames: [], engine: "qwen", outputTokens: result.outputTokens,
                        truncated: result.truncated, invalidOutput: result.invalidOutput,
                        cleaned: result.cleaned, skipped: result.skipped)
                    updated.applyQwen(event)
                    if result.invalidOutput { rejected += 1 }
                    if result.skipped { skipped += 1 }
                    if let currentCall {
                        let label = event.tags.first ?? "Unclassified"
                        log.finish(currentCall, state: result.invalidOutput ? "Rejected" : "Completed",
                                   detail: result.invalidOutput ? "Unrecognized response · prior tags unchanged" : label)
                    }
                    currentCall = nil
                    completed += 1
                    self.progress?.completed = completed
                    let checkpoint = completed - saved >= 32 && completed < records.count
                    writingCheckpoint = checkpoint
                    try await update(updated, checkpoint)
                    writingCheckpoint = false
                    if checkpoint { saved = completed }
                }
            } catch {
                if let currentCall {
                    log.finish(currentCall, state: Task.isCancelled ? "Canceled" : "Failed",
                               detail: Task.isCancelled ? nil : error.localizedDescription)
                }
                if !Task.isCancelled { failure = error }
            }
            // Save only completed evaluations. A canceled task never applies partial output.
            if completed > saved && !writingCheckpoint {
                if current == self.generation { self.progress?.phase = .saving }
                do { try await update(updated, true) }
                catch { failure = error }
            }
            guard self.generation == current else { return }
            if let failure {
                self.failed = true
                self.status = failure.localizedDescription
            } else {
                self.status = (Task.isCancelled ? "Stopped" : "Finished") + " · \(completed.formatted()) checked"
                    + (skipped > 0 ? " · \(skipped.formatted()) skipped (no message)" : "")
                    + (rejected > 0 ? " · \(rejected.formatted()) rejected" : "") + " · memory released"
            }
        }
        task = job
        return job
    }
}

struct QwenControls: View {
    @ObservedObject var session: QwenSession
    let count: Int
    let pending: Int
    let blocked: Bool
    let start: (QwenSession.Scope, URL) -> Void
    @EnvironmentObject private var installation: ModelInstallation

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            if let progress = session.progress {
                ClassificationProgressView(progress: progress, pause: session.pause, resume: session.resume, stop: session.stop)
            } else {
                if let custom = session.file {
                    HStack {
                        Text(custom.lastPathComponent).lineLimit(1).truncationMode(.middle)
                        Spacer()
                        Button(installation.url == nil ? "Remove selection" : "Use installed model", action: session.reset)
                            .buttonStyle(WorkbenchButtonStyle())
                    }
                } else {
                    InstallModelControls(chooseOnce: session.select)
                        .disabled(blocked)
                }
                if let file = session.file ?? installation.url {
                    HStack(spacing: 9) {
                        Button("Try one") { start(.one, file) }.disabled(count == 0)
                        if pending > 0 {
                            Button("Classify \(pending.formatted())") { start(.pending, file) }
                                .buttonStyle(WorkbenchButtonStyle(prominent: true))
                        }
                        if pending < count {
                            Button("Reclassify all") { start(.all, file) }
                        }
                    }
                    .buttonStyle(WorkbenchButtonStyle())
                    .disabled(blocked)
                }
            }
            if !session.status.isEmpty && (session.file ?? installation.url) != nil {
                Text(session.status)
                    .font(.callout).foregroundStyle(session.failed ? WorkbenchTheme.error : WorkbenchTheme.muted)
                    .accessibilityIdentifier("qwen-classification-status")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 14).padding(.vertical, 10)
    }
}
