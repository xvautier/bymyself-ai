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

    func generate(_ brief: ProjectBrief.Result, numbers: [String: Int]) {
        guard let file, worker == nil, picker == nil else { return }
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
        let task = Task.detached(priority: .userInitiated) {
            try ProjectNarrative.generate(file: file, brief: brief, progress: update)
        }
        worker = task
        Task { [weak self] in
            let result = await task.result
            guard let self, self.generation == request else { return }
            self.worker = nil
            self.progress = nil
            self.stopping = false
            guard !task.isCancelled else { return }
            switch result {
            case .success(let draft):
                guard !draft.isEmpty, draft.allSatisfy({ paragraph in
                    !paragraph.sources.isEmpty && paragraph.sources.allSatisfy { numbers[$0.id] != nil }
                }) else {
                    self.failure = "The model returned an incomplete draft. Try again or review Highlights."
                    return
                }
                self.paragraphs = draft
            case .failure(let error):
                self.failure = (error as? LocalizedError)?.errorDescription
                    ?? "Couldn’t generate a draft. Check the local model file and try again."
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
    let numbers: [String: Int]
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
        } else if let file = session.file {
            Text(file.lastPathComponent)
                .lineLimit(1)
                .truncationMode(.middle)
                .foregroundStyle(WorkbenchTheme.muted)
            HStack {
                Button(session.paragraphs.isEmpty ? "Generate draft" : "Regenerate") {
                    session.generate(brief, numbers: numbers)
                }
                .buttonStyle(WorkbenchButtonStyle(prominent: true))
                Button("Change file…") { session.chooseFile() }
                    .buttonStyle(WorkbenchButtonStyle())
                Button("Unload") { session.unload() }
                    .buttonStyle(WorkbenchButtonStyle())
                    .help("Clear the selected model and the draft")
            }
        } else {
            Text("Turn cited passages into a short draft on this Mac. Choose a local Qwen2.5 1.5B Instruct Q4_K_M file in GGUF format (about 940 MiB). Files without an extension also work.")
                .fixedSize(horizontal: false, vertical: true)
            Button("Choose local model…") { session.chooseFile() }
                .buttonStyle(WorkbenchButtonStyle(prominent: true))
        }
        if session.progress == nil && session.paragraphs.isEmpty {
            Text("Generation runs offline. Closing the brief clears the draft and file selection.")
                .font(.callout)
                .foregroundStyle(WorkbenchTheme.muted)
        }
    }
}
