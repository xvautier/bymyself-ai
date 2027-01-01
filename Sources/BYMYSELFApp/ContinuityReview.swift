import AppKit
import BYMYSELFCore
import SwiftUI

enum ContinuityReview: Identifiable {
    case passage(ProjectSource)
    case suggestion(Continuity.Suggestion)
    case checkpoint(Continuity.Project)
    case handoff(HandoffSelection)

    var id: String {
        switch self {
        case .passage(let source): "source-\(source.id)"
        case .suggestion(let group): "group-\(group.id)"
        case .checkpoint(let project): "checkpoint-\(project.id)"
        case .handoff: "handoff"
        }
    }
}

struct ContinuityClaim: View {
    let claim: Continuity.Claim
    let claims: [Continuity.Claim]
    var staged: Binding<Bool>?
    let open: (Continuity.Citation, Int) -> Void

    private var numbers: [String: Int] {
        var result: [String: Int] = [:]
        for item in claims {
            for cite in item.sources where result[cite.id] == nil { result[cite.id] = result.count + 1 }
        }
        return result
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack {
                Text(verbatim: claim.kind).font(WorkbenchTheme.mono(13, bold: true))
                    .foregroundStyle(WorkbenchTheme.blue)
                if let first = claim.sources.first, let date = first.timestamp {
                    Text((first.isReviewHistory ? "Review date · " : "") + date.formatted(date: .abbreviated, time: .omitted))
                        .font(.caption).foregroundStyle(WorkbenchTheme.muted)
                }
                if let staged {
                    Spacer()
                    Button {
                        staged.wrappedValue.toggle()
                    } label: {
                        Label(staged.wrappedValue ? "Added" : "Add to handoff",
                              systemImage: staged.wrappedValue ? "checkmark.circle.fill" : "plus.circle")
                    }
                    .font(.caption.weight(.medium))
                    .buttonStyle(.plain)
                    .foregroundStyle(WorkbenchTheme.blue)
                    .accessibilityAddTraits(staged.wrappedValue ? .isSelected : [])
                    .accessibilityLabel(staged.wrappedValue ? "Remove from handoff" : "Add to handoff")
                    .help("Collect passages from several questions in this project, then review them together.")
                }
            }
            Text(verbatim: claim.text)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            let reference = numbers
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 176), alignment: .leading)], alignment: .leading) {
                ForEach(claim.sources) { cite in
                    if let number = reference[cite.id] {
                        let origin = cite.isReviewHistory ? "Review history" : cite.role
                        Button {
                            open(cite, number)
                        } label: {
                            HStack(spacing: 5) {
                                Text("[\(number)]").font(WorkbenchTheme.mono(12, bold: true))
                                Text(verbatim: cite.isReviewHistory ? "Review history · \(cite.sourceName)" : "\(cite.sourceName) · \(origin)")
                                    .lineLimit(1).truncationMode(.middle)
                            }
                            .font(.caption)
                            .foregroundStyle(WorkbenchTheme.blue)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 5)
                            .background(WorkbenchTheme.sky)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Source [\(number)] · \(cite.sourceName) · \(origin)")
                        .accessibilityIdentifier("continuity-source-\(number)")
                        .help(cite.isReviewHistory ? "Open the quoted passage in this review. The review date can be later than the original turn." : "Open the highlighted passage in its original conversation")
                    }
                }
            }
        }
    }
}

struct SuggestionReview: View {
    let suggestion: Continuity.Suggestion
    let contents: VaultContents
    let revision: Int
    let sample: Bool
    let busy: Bool
    let save: ContinuityWriter?

    @Environment(\.dismiss) private var dismiss
    @State private var selected: Set<String> = []
    @State private var title = ""
    @State private var record: InteractionRecord?
    @State private var issue: String?
    @State private var saving = false

    private var isNew: Bool { suggestion.projectID == nil }
    @State private var filter = ""
    @State private var onlySelected = false
    private var visible: [Continuity.Conversation] {
        if onlySelected { return suggestion.conversations.filter { selected.contains($0.key) } }
        let term = filter.trimmingCharacters(in: .whitespacesAndNewlines)
        if term.isEmpty { return suggestion.conversations }
        return suggestion.conversations.filter {
            $0.title.localizedStandardContains(term) || $0.sourceName.localizedStandardContains(term)
        }
    }
    private var visibleKeys: Set<String> { Set(visible.map(\.key)) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(suggestion.name.isEmpty ? (save == nil ? "Unfiled conversations" : "Start a project") : isNew ? "Review suggested project" : "Review related conversations")
                .font(WorkbenchTheme.mono(20, bold: true))
            Text(verbatim: save == nil && suggestion.name.isEmpty ? "Browse recent conversations without changing project membership." : suggestion.reason)
                .foregroundStyle(WorkbenchTheme.muted).lineLimit(2)
            if isNew && save != nil {
                TextField("Project name", text: $title)
                    .textFieldStyle(.plain)
                    .workbenchField()
                    .accessibilityLabel("Project name")
            } else if !suggestion.name.isEmpty {
                Text(verbatim: suggestion.name).font(.headline)
            }
            if suggestion.conversations.count > 6 {
                HStack {
                    TextField("Filter by title or source", text: $filter)
                        .textFieldStyle(.roundedBorder).autocorrectionDisabled()
                        .accessibilityIdentifier("filter-choices")
                        .disabled(onlySelected)
                    if save != nil {
                        Button(onlySelected ? "All choices" : "Show selected") { onlySelected.toggle() }
                            .disabled(selected.isEmpty && !onlySelected)
                    }
                }
            }
            if save != nil {
                let keys = visibleKeys
                let hidden = selected.subtracting(keys).count
                HStack {
                    Text("\(selected.count) of \(suggestion.conversations.count) selected").font(.callout)
                    if hidden > 0 {
                        Text("\(hidden) outside filter").font(.caption).foregroundStyle(WorkbenchTheme.muted)
                    }
                    Spacer()
                    Button(keys.isSubset(of:selected) ? "Clear visible" :
                           (keys.count == suggestion.conversations.count ? "Select all" : "Select visible")) {
                        if keys.isSubset(of:selected) { selected.subtract(keys) } else { selected.formUnion(keys) }
                    }
                    .disabled(keys.isEmpty).buttonStyle(.plain).foregroundStyle(WorkbenchTheme.blue)
                }
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if visible.isEmpty { Text("No conversations match this filter.").padding(12) }
                    ForEach(visible) { item in
                        HStack(spacing: 12) {
                            if save == nil {
                                rowLabel(item)
                            } else {
                                Toggle(isOn: Binding(get: { selected.contains(item.key) }, set: { included in
                                    if included { selected.insert(item.key) } else { selected.remove(item.key) }
                                })) {
                                    rowLabel(item)
                                }
                                .toggleStyle(.checkbox)
                            }
                            Spacer()
                            Button("Read") {
                                record = contents.records.first { $0.id == item.recordID }
                                if record == nil { issue = "This conversation is no longer available." }
                            }
                            .buttonStyle(WorkbenchButtonStyle())
                        }
                        .padding(12)
                        Divider()
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .workbenchPanel(shadow: false)
            if save == nil {
                HStack {
                    Text(issue ?? "Read-only · no changes to your projects").font(.callout)
                    Spacer()
                    Button("Done") { dismiss() }.buttonStyle(WorkbenchButtonStyle()).keyboardShortcut(.cancelAction)
                }
            } else {
                Text(issue ?? (sample ? "Changes last for this sample only." : "Only the conversations you select will be included."))
                    .font(.callout).foregroundStyle(issue == nil ? WorkbenchTheme.muted : WorkbenchTheme.error)
                HStack {
                    if !suggestion.name.isEmpty { Button("Dismiss suggestion") { submit(.dismiss(suggestion)) } }
                    Spacer()
                    Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                    Button(isNew ? "Create project" : "Add to project") {
                        submit(.accept(suggestion, selected, title))
                    }
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
                    .disabled(selected.isEmpty || (isNew && title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                }
                .buttonStyle(WorkbenchButtonStyle())
            }
        }
        .task { title = suggestion.name }
        .disabled(busy || saving)
        .interactiveDismissDisabled(saving)
        .padding(18)
        .frame(width: 586, height: 440)
        .sheet(item: $record) { ConversationView(contents: contents, record: $0) }
    }

    private func rowLabel(_ item: Continuity.Conversation) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: item.title).lineLimit(2)
            let when = item.lastActivity.map { " · " + $0.formatted(date: .abbreviated, time: .omitted) } ?? ""
            Text("\(item.sourceName) · \(item.messageCount) \(item.messageCount == 1 ? "message" : "messages")\(when)")
                .font(.caption).foregroundStyle(WorkbenchTheme.muted)
        }
    }

    private func submit(_ edit: ContinuityEdit) {
        guard let save else { return }
        saving = true
        save(edit, revision) { _, problem in
            saving = false
            issue = problem
            if problem == nil { dismiss() }
        }
    }
}

struct CheckpointReview: View {
    let project: Continuity.Project
    let revision: Int
    let sample: Bool
    let busy: Bool
    let save: ContinuityWriter

    @Environment(\.dismiss) private var dismiss
    let sources: [Continuity.Claim]
    @State private var bookmarkID = ""
    private var links: [Continuity.Citation] {
        var seen = Set<String>()
        return ([project.resume].compactMap { $0 } + sources).compactMap { $0.sources.first }
            .filter { seen.insert($0.id).inserted }
    }
    private var selectedLink: Continuity.Citation? { links.first { $0.id == bookmarkID } }
    @State private var step = ""
    @State private var issue: String?
    @State private var saving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            Text("Save your place").font(WorkbenchTheme.mono(20, bold: true))
            Text(verbatim: project.name).font(.headline).lineLimit(2)
            Text(sample ? "This checkpoint lasts until you exit the fictional sample." :
                    "Home will compare future activity with these \(project.messageCount.formatted()) messages. Your note replaces the previous next step in your encrypted vault.")
                .font(.callout)
                .foregroundStyle(WorkbenchTheme.muted)
            Text("What should you do next? (optional)").font(.body.weight(.medium))
            TextEditor(text: $step)
                .font(.body)
                .scrollContentBackground(.hidden)
                .autocorrectionDisabled()
                .workbenchField()
                .frame(height: 104)
                .accessibilityLabel("Next step")
            if !links.isEmpty {
                Picker("Return to a passage", selection: $bookmarkID) {
                    Text("No saved passage").tag("")
                    ForEach(links) { source in
                        Text(verbatim: String(source.quote.prefix(65))).tag(source.id)
                    }
                }.accessibilityIdentifier("checkpoint-passage")
                if let selectedLink {
                    Text(verbatim: selectedLink.sourceName + " · " + selectedLink.quote)
                        .font(.callout).lineLimit(4).help(selectedLink.quote)
                }
            }
            HStack {
                if let issue { Text(issue).font(.callout).foregroundStyle(WorkbenchTheme.error) }
                else {
                    Text("\(step.utf16.count) / 1,200").font(.caption)
                        .foregroundStyle(step.utf16.count > 1200 ? WorkbenchTheme.error : WorkbenchTheme.muted)
                }
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Save checkpoint") {
                    saving = true
                    save(.checkpoint(project.id, step, selectedLink), revision) { _, problem in
                        saving = false
                        issue = problem
                        if problem == nil { dismiss() }
                    }
                }
                .disabled(step.utf16.count > 1200)
                .buttonStyle(WorkbenchButtonStyle(prominent: true))
            }
            .buttonStyle(WorkbenchButtonStyle())
        }
        .onAppear {
            step = project.nextStep
            bookmarkID = project.resume?.sources.first?.id ?? ""
        }
        .disabled(busy || saving)
        .interactiveDismissDisabled(saving)
        .padding(20)
        .frame(width: 510)
    }
}

/// Freeze the precise scope when opening the review. A later refresh must not
/// silently substitute a different conversation or move this draft to another project.
struct HandoffSelection {
    let title: String
    let claims: [Continuity.Claim]
    let chosen: Set<String>
    let step: String
    let projectID: UUID?
    let revision: Int
}

/// Approval is consumed once, tied to the actual bytes shown to the user.
/// Editing back to the same text never restores a prior authorization.
struct HandoffApproval {
    private(set) var text = ""
    private(set) var masked = ""
    private var approved: String?
    var privateTerms: [String] = []

    var needsMasking: Bool { !masked.utf8.elementsEqual(text.utf8) }
    var canReview: Bool {
        !needsMasking && !text.trimmingCharacters(in: .whitespacesAndNewlines.union(.controlCharacters)).isEmpty
    }
    var canCopy: Bool { canReview && approved?.utf8.elementsEqual(text.utf8) == true }

    mutating func edit(_ value: String) {
        approved = nil
        text = value
        var safe = Self.mask(value)
        for term in privateTerms {
            let word = term.trimmingCharacters(in: .whitespacesAndNewlines)
            if !word.isEmpty {
                safe = safe.components(separatedBy: "[term removed]").map {
                    $0.replacingOccurrences(of: word, with: "[term removed]", options: [.literal, .caseInsensitive])
                }.joined(separator: "[term removed]")
            }
        }
        masked = safe
    }

    mutating func review(_ checked: Bool) {
        approved = checked && canReview ? text : nil
    }

    mutating func consume() -> String? {
        defer { approved = nil }
        return canCopy ? text : nil
    }

    static func mask(_ text: String) -> String {
        // Also mask nonstandard absolute and relative file paths in the user's edits.
        ShareDraft.redact(text)
            .replacingOccurrences(of: #"(?<![\w/])(?:\.{0,2}/|~[^/\s]*/|[\w.-]+/[\w./-]*\.)[^\s<>"'”]+"#,
                                  with: "[path removed]", options: .regularExpression)
            .replacingOccurrences(of: #"[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\x{202A}-\x{202E}\x{2066}-\x{2069}]"#,
                                  with: "", options: .regularExpression)
    }
}

struct HandoffReview: View {
    let selection: HandoffSelection
    let data: VaultContents
    @ObservedObject var session: ContinuitySession

    @Environment(\.dismiss) private var dismiss
    @State private var selected: Set<String>
    @State private var includeStep = false
    @State private var draft = HandoffApproval()
    @State private var previewing = false
    @State private var originalDraft = ""
    @State private var confirmBack = false
    @State private var issue: String?
    @State private var copied = false
    @State private var source: ProjectSource?
    @State private var privateTerms = ""
    @State private var request = ""

    init(selection: HandoffSelection, data: VaultContents, session: ContinuitySession) {
        self.selection = selection
        self.data = data
        self.session = session
        _selected = State(initialValue: selection.chosen)
    }

    private var picks: [Continuity.Claim] { selection.claims.filter { selected.contains($0.id) } }
    private var excerptCount: String { "\(selected.count) \(selected.count == 1 ? "excerpt" : "excerpts")" }
    private var current: Bool {
        session.revision == selection.revision && session.projectID == selection.projectID
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack {
                Text(previewing ? "Review AI handoff" : "Choose what to include")
                    .font(WorkbenchTheme.mono(20, bold: true))
                Spacer()
                Button("Close") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .buttonStyle(WorkbenchButtonStyle())
            }
            Text(verbatim: selection.title).font(.headline).lineLimit(1)
            if previewing { edit }
            else { choose }
        }
        .padding(18)
        .frame(width: 632, height: 448)
        .interactiveDismissDisabled()
        .sheet(item: $source) { ProjectSourceSheet(source: $0, backLabel: "Back to handoff") }
        .alert("Discard your edits?", isPresented: $confirmBack) {
            Button("Keep editing", role: .cancel) {}
            Button("Discard edits", role: .destructive, action: returnToSelection)
        } message: {
            Text("Changing the selected evidence will build a new handoff.")
        }
        .onDisappear { draft = HandoffApproval(); originalDraft = ""; privateTerms = ""; request = "" }
    }

    private var choose: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(selection.projectID == nil
                 ? "Across projects. Review each source before combining details. Nothing is sent."
                 : "Select individual excerpts. Conversations and source links stay here. Nothing is sent.")
                .font(.callout).foregroundStyle(WorkbenchTheme.muted)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if !selection.step.isEmpty {
                        Toggle("Include your next step", isOn: $includeStep).toggleStyle(.checkbox)
                        Text(verbatim: selection.step).font(.callout).padding(.leading, 20)
                        Divider()
                    }
                    ForEach(selection.claims) { claim in
                        HStack(alignment: .top, spacing: 9) {
                            Toggle("Include \(claim.kind)", isOn: Binding(get: {
                                selected.contains(claim.id)
                            }, set: { state in
                                if state { selected.insert(claim.id) } else { selected.remove(claim.id) }
                            }))
                            .labelsHidden()
                            .toggleStyle(.checkbox)
                            .accessibilityLabel("Include \(claim.kind)")
                            ContinuityClaim(claim: claim, claims: selection.claims) { cite, number in
                                source = ProjectSource(cite, number: number, projectID: selection.projectID, in: data)
                                if source == nil { issue = "Source unavailable. Close this window and review Home again." }
                            }
                        }
                        Divider()
                    }
                }
                .padding(12)
            }
            .workbenchPanel(shadow: false)
            HStack(spacing: 10) {
                TextField("Request for the next chat (optional)", text: $request)
                    .textFieldStyle(.plain)
                    .autocorrectionDisabled()
                    .workbenchField()
                    .accessibilityLabel("Request for the next chat")
                    .accessibilityIdentifier("handoff-request")
                Menu("Examples") {
                    Button("Plan next steps") {
                        request = "Propose the next three steps and flag anything I need to confirm first."
                    }
                    Button("Check a decision") {
                        request = "Compare the decisions in the excerpts. Explain what changed and where the evidence is incomplete."
                    }
                    Button("Find risks") {
                        request = "Identify the main risks and suggest a check for each one."
                    }
                }
                .fixedSize()
                .help("Fill the request with an example. You can edit it before copying.")
            }
            TextField("Names or terms to mask, separated by commas (optional)", text: $privateTerms)
                .textFieldStyle(.plain)
                .autocorrectionDisabled()
                .workbenchField()
                .accessibilityLabel("Private terms to mask")
            HStack {
                Text(issue ?? (request.utf16.count > 1200 ? "Shorten the request to 1,200 characters." : "\(excerptCount) selected"))
                    .font(.callout)
                    .foregroundStyle(issue == nil && request.utf16.count <= 1200 ? WorkbenchTheme.muted : WorkbenchTheme.error)
                Spacer()
                Button("Preview handoff", action: preview)
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
                    .disabled(selected.isEmpty || !current || request.utf16.count > 1200)
                    .accessibilityIdentifier("handoff-preview")
            }
        }
    }

    private func preview() {
        guard verifyEvidence() else { return }
        var prepared = ShareDraft()
        let task = request.trimmingCharacters(in: .whitespacesAndNewlines)
        let history = Continuity.handoff(projectName: selection.title, claims: picks,
                                         nextStep: includeStep ? selection.step : "")
        prepared.preview = task.isEmpty ? history : "Request — \(task)\n\n\(history)"
        let words = privateTerms.split(separator: ",").map(String.init)
        let (reviewed, _) = prepared.prepareReview(useAliases: false, terms: words)
        draft.privateTerms = words
        draft.edit(HandoffApproval.mask(reviewed.preview))
        issue = nil
        copied = false
        originalDraft = draft.text
        previewing = true
    }

    private func returnToSelection() {
        draft = HandoffApproval()
        originalDraft = ""
        copied = false
        issue = nil
        previewing = false
    }

    private func verifyEvidence() -> Bool {
        guard current, !picks.isEmpty, picks.allSatisfy({ item in
            !item.sources.isEmpty && item.sources.allSatisfy {
                Continuity.resolve($0, projectID: selection.projectID, in: data) != nil
            }
        }) else {
            draft.review(false)
            issue = "The evidence has changed. Close this window and try again."
            return false
        }
        return true
    }

    @ViewBuilder
    private var edit: some View {
        Text("Check names, secrets and instructions. Editing the text resets approval.")
            .font(.callout).foregroundStyle(WorkbenchTheme.muted)
        HStack {
            Text("Editable handoff").font(.body.weight(.medium))
            Spacer()
            Text("\(excerptCount) · \(draft.text.split(whereSeparator: \.isWhitespace).count.formatted()) words")
                .font(.caption).foregroundStyle(WorkbenchTheme.muted)
        }
        HandoffEditor(text: Binding(get: { draft.text }, set: { value in
            issue = nil
            copied = false
            draft.edit(value)
        }))
        .workbenchField()
        Toggle("I reviewed this exact text and approve copying it.", isOn: Binding(get: {
            draft.canCopy
        }, set: { state in
            draft.review(state)
            copied = false
        }))
        .toggleStyle(.checkbox)
        .disabled(!draft.canReview)
        .accessibilityIdentifier("handoff-approval")
        HStack {
            Button("Back") {
                draft.review(false)
                if originalDraft.utf8.elementsEqual(draft.text.utf8) { returnToSelection() }
                else { confirmBack = true }
            }
            if draft.needsMasking {
                Button("Mask sensitive text") { draft.edit(draft.masked) }
            }
            Spacer()
            if let issue { Text(issue).font(.caption).foregroundStyle(WorkbenchTheme.error) }
            else if copied { Text("Copied on this Mac.").font(.callout) }
            else if draft.needsMasking { Text("Review edits for sensitive text.").font(.callout) }
            Button("Copy handoff", systemImage: "doc.on.doc", action: copy)
                .buttonStyle(WorkbenchButtonStyle(prominent: true))
                .disabled(!current || !draft.canCopy)
                .accessibilityIdentifier("handoff-copy")
        }
        .buttonStyle(WorkbenchButtonStyle())
    }

    private func copy() {
        guard verifyEvidence(), let text = draft.consume() else { return }
        let clipboard = NSPasteboard.general
        clipboard.prepareForNewContents(with: .currentHostOnly)
        copied = clipboard.setString(text, forType: .string)
        if !copied { issue = "Couldn’t copy. Try again." }
    }
}

/// Keep Cmd-C, Cmd-X, drag-out and pasteboard services from bypassing the
/// dedicated, explicitly approved handoff action. Only editable plain text enters.
private struct HandoffEditor: NSViewRepresentable {
    @Binding var text: String

    final class Editor: NSTextView {
        override var writablePasteboardTypes: [NSPasteboard.PasteboardType] { [] }
        override var readablePasteboardTypes: [NSPasteboard.PasteboardType] { [.string] }
        override func copy(_ sender: Any?) { NSSound.beep() }
        override func cut(_ sender: Any?) { NSSound.beep() }
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var binding: Binding<String>
        init(_ binding: Binding<String>) { self.binding = binding }

        func textDidChange(_ notification: Notification) {
            guard let editor = notification.object as? Editor else { return }
            binding.wrappedValue = editor.string
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator($text) }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        let editor = Editor(frame: .zero)
        editor.isRichText = false
        editor.importsGraphics = false
        editor.isEditable = true
        editor.isSelectable = true
        editor.isVerticallyResizable = true
        editor.isHorizontallyResizable = false
        editor.autoresizingMask = [.width]
        editor.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        editor.textContainer?.widthTracksTextView = true
        editor.textContainer?.containerSize = NSSize(width: scroll.contentSize.width, height: CGFloat.greatestFiniteMagnitude)
        editor.drawsBackground = false
        editor.textColor = NSColor(WorkbenchTheme.ink)
        editor.font = .systemFont(ofSize: 14)
        editor.isAutomaticTextCompletionEnabled = false
        editor.isAutomaticSpellingCorrectionEnabled = false
        editor.isContinuousSpellCheckingEnabled = false
        editor.isAutomaticTextReplacementEnabled = false
        editor.isAutomaticQuoteSubstitutionEnabled = false
        editor.isAutomaticDashSubstitutionEnabled = false
        editor.isAutomaticLinkDetectionEnabled = false
        if #available(macOS 15.0, *) { editor.writingToolsBehavior = .none }
        editor.string = text
        editor.delegate = context.coordinator
        editor.setAccessibilityLabel("Handoff text")
        editor.setAccessibilityIdentifier("continuity-handoff-text")
        scroll.documentView = editor
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.binding = $text
        guard let editor = scroll.documentView as? Editor,
              !editor.string.utf8.elementsEqual(text.utf8) else { return }
        editor.string = text
    }
}
