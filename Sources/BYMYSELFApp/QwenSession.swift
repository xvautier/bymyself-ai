import AppKit
import BYMYSELFCore
import SwiftUI

/// Pace is local to one batch. No message text, dates or timing history are
/// saved. Count only work after the model has loaded, excluding a real pause.
struct QwenPace {
    typealias Instant = ContinuousClock.Instant
    struct Snapshot {
        let activeSeconds: Double
        let remainingSeconds: Double?
        let reducedCPU: Bool
        let manual: Int
        let skipped: Int
        let rejected: Int

        var summary: String {
            var pieces: [String] = []
            if let remainingSeconds {
                pieces.append("About \(Self.time(remainingSeconds)) left")
            } else {
                pieces.append("Estimating time…")
            }
            pieces.append("\(Self.time(activeSeconds)) active")
            if manual > 0 { pieces.append("\(manual.formatted()) \(manual == 1 ? "manual choice" : "manual choices") kept") }
            if skipped > 0 { pieces.append("\(skipped.formatted()) empty skipped") }
            if rejected > 0 { pieces.append("\(rejected.formatted()) rejected") }
            return pieces.joined(separator: " · ")
        }

        static func time(_ seconds: Double) -> String {
            let whole = max(0, Int(seconds.rounded()))
            if whole < 60 { return "\(whole)s" }
            let minutes = Int((seconds / 60).rounded())
            if minutes < 60 { return "\(minutes) min" }
            return minutes.isMultiple(of: 60) ? "\(minutes / 60) hr" : "\(minutes / 60) hr \(minutes % 60) min"
        }
    }

    private var origin: Instant
    private var last: Instant
    private var pausedAt: Instant?
    private var warm = false
    private var recent: [(seconds: Double, called: Bool)] = []
    private(set) var reducedCPU: Bool
    let manual: Int

    init(at start: Instant, reducedCPU: Bool, manual: Int) {
        origin = start
        last = start
        self.reducedCPU = reducedCPU
        self.manual = manual
    }

    private static func seconds(_ interval: Duration) -> Double {
        let parts = interval.components
        return max(0, Double(parts.seconds) + Double(parts.attoseconds) * 1e-18)
    }

    mutating func pause(at now: Instant) {
        if pausedAt == nil { pausedAt = now }
    }

    mutating func resume(at now: Instant) {
        guard let pause = pausedAt else { return }
        let duration = pause.duration(to: now)
        origin += duration
        last += duration
        pausedAt = nil
    }

    mutating func switchMode(reducedCPU: Bool, at now: Instant) {
        guard reducedCPU != self.reducedCPU else { return }
        self.reducedCPU = reducedCPU
        recent.removeAll(keepingCapacity: true)
        last = now
    }

    mutating func finishMessage(at now: Instant, skipped: Bool) {
        // The first real call evaluates the entire shared system prompt.
        // It contributes to elapsed time, but not subsequent throughput.
        if warm {
            recent.append((Self.seconds(last.duration(to: now)), !skipped))
            if recent.count > 32 { recent.removeFirst() }
        } else if !skipped {
            warm = true
        }
        last = now
    }

    func snapshot(at now: Instant, remaining: Int, skipped: Int, rejected: Int) -> Snapshot {
        let estimate: Double?
        if remaining > 0 && recent.lazy.filter(\.called).count >= 3 {
            // Include skipped rows and checkpoint work in the observed rate,
            // but never extrapolate a batch from empty messages alone.
            let seconds = recent.reduce(0.0) { $0 + $1.seconds }
            estimate = max(1, seconds / Double(recent.count) * Double(remaining))
        } else {
            estimate = nil
        }
        return Snapshot(activeSeconds: Self.seconds(origin.duration(to: pausedAt ?? now)),
                        remainingSeconds: estimate, reducedCPU: reducedCPU, manual: manual,
                        skipped: skipped, rejected: rejected)
    }
}


// JSCore and the native kernel stay on one serial executor. A run owns exactly one
// copy of the weights, even when classifying an entire vault.
private actor QwenWorker {
    private var model: ProjectNarrative.Classifier?

    func load(_ file: URL) throws {
        model = try ProjectNarrative.Classifier(file: file) { _, _, _ in }
    }

    func evaluate(_ text: String, reducedCPU: Bool, stream: AsyncStream<ProjectNarrative.Activity>.Continuation) throws
        -> ProjectNarrative.Classification {
        defer { stream.finish() }
        guard let model else { throw ProjectNarrative.Failure.runtime }
        return try model.classify(text, reducedCPU: reducedCPU) { stream.yield($0) }
    }
}

@MainActor
final class QwenSession: ObservableObject {
    enum Scope { case one, pending, all }
    @Published private(set) var file: URL?
    @Published private(set) var status = ""
    @Published private(set) var progress: LocalInferenceProgress?
    @Published private(set) var failed = false
    @Published var reducedCPU = false
    private var picker: NSOpenPanel?
    private var task: Task<Void, Never>?
    private var generation = UUID()
    private var waiting: CheckedContinuation<Void, Never>?

    private func wake() {
        let continuation = waiting
        waiting = nil
        continuation?.resume()
    }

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
        wake()
        task = nil
        file = nil
        reducedCPU = false
        progress = nil
        failed = false
        status = ""
    }

    func pause() { if progress?.phase == .tagging { progress?.phase = .pausing } }
    func resume() {
        guard progress?.phase == .paused || progress?.phase == .pausing else { return }
        progress?.phase = .tagging
        wake()
    }
    func stop() {
        guard progress != nil, progress?.phase != .saving else { return }
        progress?.phase = .stopping
        task?.cancel()
        wake()
    }

    @discardableResult
    func start(_ scope: Scope, file: URL, data: VaultContents, log: ModelActivityLog,
               liveLedger: EvaluationLedger? = nil,
               update: @escaping @MainActor (VaultContents, Bool) async throws -> Void,
               ended: @escaping @MainActor () -> Void) -> Task<Void, Never>? {
        guard task == nil, picker == nil, !log.running else { return nil }
        let records: [InteractionRecord]
        switch scope {
        case .all: records = data.classificationRecords(qwen: true, recheck: true)
        case .pending: records = data.classificationRecords(qwen: true)
        case .one:
            let selected = data.records.first(where: data.needsQwen)
                ?? data.records.first(where: { data.manualTopics?[$0.id] == nil })
            records = selected.map { [$0] } ?? []
        }
        guard !records.isEmpty else { return nil }
        let manual = data.manualTopics == nil ? 0 : data.records.lazy.filter { data.manualTopics?[$0.id] != nil }.count
        generation = UUID()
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
            let clock = ContinuousClock()
            var pace: QwenPace?
            var nextRefresh = clock.now
            var recent: [LocalInferenceEvent] = []
            @MainActor func refresh() {
                guard self.generation == current else { return }
                liveLedger?.append(contentsOf: recent)
                recent.removeAll(keepingCapacity: true)
                if var snapshot = self.progress {
                    snapshot.completed = completed
                    snapshot.timing = pace?.snapshot(at: clock.now, remaining: records.count - completed,
                                                     skipped: skipped, rejected: rejected)
                    self.progress = snapshot
                }
                nextRefresh = clock.now + .milliseconds(80)
            }
            do {
                try await worker.load(file)
                try Task.checkCancellation()
                pace = QwenPace(at: clock.now, reducedCPU: self.reducedCPU, manual: manual)
                refresh()
                for (index, record) in records.enumerated() {
                    try Task.checkCancellation()
                    if self.progress?.phase == .pausing { self.progress?.phase = .paused }
                    if self.progress?.phase == .paused {
                        pace?.pause(at: clock.now)
                        refresh()
                        self.status = "Paused · weights remain in memory."
                        await withTaskCancellationHandler {
                            await withCheckedContinuation { self.waiting = $0 }
                        } onCancel: {
                            Task { @MainActor in
                                if self.generation == current { self.wake() }
                            }
                        }
                        pace?.resume(at: clock.now)
                    }
                    try Task.checkCancellation()
                    // Snapshot the preference once. Only the serial worker
                    // applies it, never the main actor during a kernel pass.
                    let reduced = self.reducedCPU
                    if pace?.reducedCPU != reduced {
                        pace?.switchMode(reducedCPU: reduced, at: clock.now)
                        refresh()
                    }
                    if clock.now >= nextRefresh || completed == self.progress?.completed {
                        self.status = "Running · message \((index + 1).formatted()) of \(records.count.formatted())"
                    }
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
                    do { result = try await worker.evaluate(record.text, reducedCPU: reduced, stream: sink) }
                    catch { await reader.value; throw error }
                    await reader.value
                    try Task.checkCancellation()
                    let event = LocalInferenceEvent(recordID: record.id, inputTokens: result.inputTokens,
                        tags: result.tags, projectNames: [], engine: "qwen", outputTokens: result.outputTokens,
                        truncated: result.truncated, invalidOutput: result.invalidOutput,
                        cleaned: result.cleaned, skipped: result.skipped)
                    updated.applyQwen(event)
                    if liveLedger != nil { recent.append(event) }
                    if result.invalidOutput { rejected += 1 }
                    if result.skipped { skipped += 1 }
                    if let currentCall {
                        let label = event.tags.first ?? "Unclassified"
                        log.finish(currentCall, state: result.invalidOutput ? "Rejected" : "Completed",
                                   detail: result.invalidOutput ? "Unrecognized response · prior tags unchanged" : label)
                    }
                    currentCall = nil
                    completed += 1
                    pace?.finishMessage(at: clock.now, skipped: result.skipped)
                    let checkpoint = completed - saved >= 32 && completed < records.count
                    // Empty/metadata-only records can complete in rapid bursts.
                    // Only the summary is coalesced. The prompt stream above
                    // never drops a response or waits for this interval.
                    if clock.now >= nextRefresh || checkpoint || completed == records.count ||
                        self.progress?.phase == .pausing || liveLedger == nil { refresh() }
                    writingCheckpoint = checkpoint
                    // The small sample retains its original live callback. The
                    // vault publishes its full snapshot only at durable saves.
                    if checkpoint || liveLedger == nil { try await update(updated, checkpoint) }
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
            if !recent.isEmpty { refresh() }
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
                let active = pace?.snapshot(at: clock.now, remaining: 0, skipped: skipped, rejected: rejected).activeSeconds
                self.status = (Task.isCancelled ? "Stopped" : "Finished") + " · \(completed.formatted()) checked"
                    + (active.map { " · \(QwenPace.Snapshot.time($0)) active" } ?? "")
                    + (skipped > 0 ? " · \(skipped.formatted()) skipped (no message)" : "")
                    + (rejected > 0 ? " · \(rejected.formatted()) rejected" : "") + " · memory released"
            }
        }
        task = job
        return job
    }
}

struct QwenPowerControl: View {
    @ObservedObject var session: QwenSession

    private var caption: String {
        if let progress = session.progress, let timing = progress.timing,
           timing.reducedCPU != session.reducedCPU {
            if progress.phase == .paused { return "Changes when you resume." }
            return "Changes at the next message."
        }
        return session.reducedCPU ? "Up to two workers. Classification may take longer." :
            "Turn on to leave more CPU for other apps."
    }

    var body: some View {
        HStack(spacing: 9) {
            Toggle("Use less CPU", isOn: $session.reducedCPU)
                .toggleStyle(.checkbox)
                .fixedSize()
                .accessibilityIdentifier("qwen-reduce-cpu")
            Text(caption).font(.caption).foregroundStyle(WorkbenchTheme.muted)
        }
        .disabled(session.progress?.phase == .saving || session.progress?.phase == .stopping)
        .help("Limits local Qwen classification to two matrix workers per message. Does not change the model or labels.")
    }
}

struct QwenControls: View {
    @ObservedObject var session: QwenSession
    let count: Int
    let pending: Int
    var corrected: Int = 0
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
                        Button("Try one") { start(.one, file) }.disabled(count <= corrected)
                        if pending > 0 {
                            Button("Classify \(pending.formatted())") { start(.pending, file) }
                                .buttonStyle(WorkbenchButtonStyle(prominent: true))
                        }
                        if pending < count - corrected {
                            Button(corrected > 0 ? "Reclassify uncorrected" : "Reclassify all") { start(.all, file) }
                        }
                    }
                    .buttonStyle(WorkbenchButtonStyle())
                    .disabled(blocked)
                }
            }
            if session.progress != nil || (session.file ?? installation.url) != nil {
                QwenPowerControl(session: session)
            }
            if corrected > 0 && (session.progress?.timing == nil || session.progress?.total == 1) {
                Text("Qwen skips \(corrected.formatted()) manually reviewed \(corrected == 1 ? "message" : "messages").")
                    .font(.callout).foregroundStyle(WorkbenchTheme.muted)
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
