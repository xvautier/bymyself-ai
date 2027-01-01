import AppKit
import BYMYSELFCore
import SwiftUI

/// One open brief owns this session. Neither the file selection nor the draft enters the vault.
@MainActor
final class ProjectNarrativeSession: ObservableObject {
    struct Progress {
        let stage: String
        let completed: Int
        let total: Int

        var fraction: Double? {
            total > 0 ? min(1, max(0, Double(completed) / Double(total))) : nil
        }

        var label: String {
            switch stage {
            case "reading": "Reading passages · \(completed.formatted()) tokens"
            case "writing": "Writing draft · \(completed.formatted()) tokens"
            default: total > 0 ? "Loading model · \(completed / 1_048_576) of \(total / 1_048_576) MiB" : "Loading local model…"
            }
        }
    }

    @Published private(set) var file: URL?
    @Published private(set) var paragraphs: [ProjectNarrative.Paragraph] = []
    @Published private(set) var progress: Progress?
    @Published private(set) var stopping = false
    @Published private(set) var failure: String?
    private var picker: NSOpenPanel?
    private var worker: Task<[ProjectNarrative.Paragraph], Error>?
    private var generation = 0

    func chooseFile() {
        guard picker == nil, worker == nil else { return }
        let panel = NSOpenPanel()
        panel.title = "Choose local model"
        panel.message = "Choose Qwen2.5 1.5B Instruct Q4_K_M in GGUF format. The file must already be on this Mac."
        panel.prompt = "Choose Model"
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.canDownloadUbiquitousContents = false
        panel.canResolveUbiquitousConflicts = false
        panel.resolvesAliases = false
        // GGUF weights can have extensionless filenames in local model caches.
        panel.showsHiddenFiles = true
        picker = panel
        panel.begin { [weak self, weak panel] response in
            guard let self, let panel, self.picker === panel else { return }
            self.picker = nil
            guard response == .OK, let url = panel.url, url.isFileURL else { return }
            self.paragraphs = []
            self.failure = nil
            self.file = url
        }
    }

    func generate(_ brief: ProjectBrief.Result, file: URL, numbers: [String: Int],
                  activity: ModelActivityLog, projectName: String) {
        guard worker == nil, picker == nil else { return }
        guard activity.qwen.progress == nil, activity.projectRun == nil else {
            failure = "Finish or stop classification in Model Activity before generating a draft."
            return
        }
        generation += 1
        let request = generation
        failure = nil
        progress = Progress(stage: "loading", completed: 0, total: 0)
        let update: @Sendable (String, Int, Int) -> Void = { [weak self] stage, completed, total in
            Task { @MainActor [weak self] in
                guard let self, self.generation == request, self.worker != nil, !self.stopping else { return }
                self.progress = Progress(stage: stage, completed: completed, total: total)
            }
        }
        let callID = activity.start(project: projectName)
        // Consume snapshots in order, including the last token of a pass before its terminal state.
        let (events, continuation) = AsyncStream<ProjectNarrative.Activity>.makeStream()
        let task = Task.detached(priority: .userInitiated) {
            defer { continuation.finish() }
            return try ProjectNarrative.generate(file: file, brief: brief, activity: { pass in
                continuation.yield(pass)
            }, progress: update)
        }
        worker = task
        Task { [weak self, weak activity] in
            for await pass in events {
                guard self?.generation == request else { return }
                activity?.receive(pass, for: callID)
            }
            let result = await task.result
            guard let self, self.generation == request else { return }
            self.worker = nil
            self.progress = nil
            self.stopping = false
            guard !task.isCancelled else {
                activity?.finish(callID, state: "Canceled")
                return
            }
            switch result {
            case .success(let draft):
                guard !draft.isEmpty, draft.allSatisfy({ paragraph in
                    !paragraph.sources.isEmpty && paragraph.sources.allSatisfy { numbers[$0.id] != nil }
                }) else {
                    self.failure = "The model returned an incomplete draft. Try again or review Highlights."
                    activity?.finish(callID, state: "Failed", detail: self.failure)
                    return
                }
                activity?.finish(callID, state: "Completed", detail: draft.count == 1 ? "Draft ready · 1 cited paragraph" : "Draft ready · \(draft.count) cited paragraphs")
                self.paragraphs = draft
            case .failure(let error):
                self.failure = (error as? LocalizedError)?.errorDescription
                    ?? "Couldn’t generate a draft. Check the local model file and try again."
                activity?.finish(callID, state: "Failed", detail: self.failure)
            }
        }
    }

    func cancel() {
        let panel = picker
        picker = nil
        panel?.cancel(nil)
        if let worker {
            stopping = true
            worker.cancel()
        }
    }

    func unload() {
        generation += 1
        cancel()
        worker = nil
        file = nil
        paragraphs = []
        progress = nil
        failure = nil
        stopping = false
    }
}

struct ProjectNarrativeView<SourceLink: View>: View {
    let brief: ProjectBrief.Result
    @ObservedObject var session: ProjectNarrativeSession
    @EnvironmentObject private var installation: ModelInstallation
    let numbers: [String: Int]
    let activity: ModelActivityLog
    let projectName: String
    let sourceLink: (ProjectBrief.Citation, Int) -> SourceLink

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Label("AI draft", systemImage: "text.alignleft")
                    .font(WorkbenchTheme.mono(15, bold: true))
                if numbers.isEmpty {
                    Text("Add conversations with relevant passages to this project before generating a draft.")
                } else {
                    controls
                    if let failure = session.failure {
                        Text(verbatim: failure).foregroundStyle(WorkbenchTheme.error)
                    }
                    if !session.paragraphs.isEmpty {
                        Text("AI can misinterpret a passage. Check the numbered sources before relying on this draft.")
                            .font(.callout)
                            .foregroundStyle(WorkbenchTheme.muted)
                        ForEach(session.paragraphs.indices, id: \.self) { index in
                            let paragraph = session.paragraphs[index]
                            Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
                            Text(verbatim: paragraph.text)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                            ForEach(paragraph.sources) { citation in
                                if let number = numbers[citation.id] {
                                    sourceLink(citation, number)
                                }
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14)
            .padding(.bottom, 14)
        }
        .onDisappear { session.cancel() }
    }

    @ViewBuilder
    private var controls: some View {
        if let progress = session.progress {
            ProgressView(value: progress.fraction)
            HStack {
                Text(session.stopping ? "Stopping…" : progress.label)
                    .font(.callout.monospacedDigit())
                Spacer()
                Button("Cancel", role: .cancel) { session.cancel() }
                    .buttonStyle(WorkbenchButtonStyle())
                    .disabled(session.stopping)
            }
        } else {
            if let custom = session.file {
                HStack {
                    Text(custom.lastPathComponent).lineLimit(1).truncationMode(.middle)
                    Spacer()
                    Button(installation.url == nil ? "Remove selection" : "Use installed model") {
                        session.unload()
                        activity.closeBrief()
                    }
                    .buttonStyle(WorkbenchButtonStyle())
                }
            } else {
                InstallModelControls(chooseOnce: session.chooseFile)
                    .disabled(activity.qwen.progress != nil)
            }
            HStack {
                if let file = session.file ?? installation.url {
                    Button(session.paragraphs.isEmpty ? "Generate draft" : "Regenerate") {
                        session.generate(brief, file: file, numbers: numbers, activity: activity, projectName: projectName)
                    }
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
                }
                if !session.paragraphs.isEmpty {
                    Button("Clear draft") {
                        session.unload()
                        activity.closeBrief()
                    }
                    .buttonStyle(WorkbenchButtonStyle())
                }
            }
        }
        if session.progress == nil && session.paragraphs.isEmpty {
            Text("One installation serves classification and narrative drafts. Inspect prompts and responses in Model Activity → Local LLM.")
                .font(.callout)
                .foregroundStyle(WorkbenchTheme.muted)
        }
    }
}
