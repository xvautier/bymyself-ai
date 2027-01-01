import BYMYSELFCore
import SwiftUI

typealias ContinuityCompletion = @MainActor (UUID?, String?) -> Void
typealias ContinuityWriter = @MainActor (ContinuityEdit, Int, @escaping ContinuityCompletion) -> Void

private extension Continuity.Project {
    var updateCount: Int { reviewedAt == nil ? 0 : added + changed + removed }

    var updateLabel: String {
        guard updateCount > 0 else { return "" }
        let kind = updateCount == added ? "new" : updateCount == changed ? "edited" :
            updateCount == removed ? "removed" : "updates"
        return "\(updateCount.formatted()) \(kind)"
    }
}

private enum ProjectFilter: String {
    case all = "All projects"
    case updated = "Changed"
    case planned = "Next step"

    func includes(_ project: Continuity.Project) -> Bool {
        switch self {
        case .all: true
        case .updated: project.updateCount > 0
        case .planned: !project.nextStep.isEmpty
        }
    }
}

enum ContinuityEdit: Sendable {
    case accept(Continuity.Suggestion, Set<String>, String)
    case dismiss(Continuity.Suggestion)
    case restore
    case checkpoint(UUID, String, Continuity.Citation?)

    // A checkpoint changes only the note and comparison point. Preserve the
    // user's handoff selection until evidence or project scope changes.
    var keepsHandoff: Bool {
        if case .checkpoint = self { return true }
        return false
    }

    var confirmation: String {
        switch self {
        case .accept: "Project conversations updated."
        case .dismiss: "Suggestion dismissed."
        case .restore: "Suggestions restored."
        case .checkpoint: "Saved your place. New activity will be compared with this checkpoint."
        }
    }

    func applying(to contents: VaultContents) throws -> (VaultContents, UUID?) {
        var copy = contents
        var target: UUID?
        try Task.checkCancellation()
        switch self {
        case .accept(let suggestion, let keys, let name):
            target = try Continuity.accept(suggestion, keys: keys, name: name, in: &copy)
        case .dismiss(let suggestion):
            Continuity.dismiss(suggestion, in: &copy)
        case .restore:
            Continuity.restoreSuggestions(in: &copy)
        case .checkpoint(let id, let step, let cite):
            try Continuity.review(projectID: id, nextStep: step, passage: cite, in: &copy)
            target = id
        }
        try Task.checkCancellation()
        return (copy, target)
    }
}

/// In-memory, scoped to one vault unlock or one sample visit.
/// Generated answers and questions never enter the encrypted model.
@MainActor
final class ContinuitySession: ObservableObject {
    struct Turn: Identifiable {
        let id = UUID()
        let question: String
        let result: Continuity.Answer
    }

    @Published private(set) var revision = 0
    @Published private(set) var home: Continuity.Home?
    @Published private(set) var projectID: UUID?
    @Published private(set) var turns: [Turn] = []
    @Published private(set) var searching = false
    @Published private(set) var staged: [Continuity.Claim] = []
    @Published private(set) var error: String?
    @Published var question = ""

    private var choseScope = false
    private var search: Task<Void, Never>?
    private var request = UUID()

    var project: Continuity.Project? { home?.projects.first { $0.id == projectID } }
    var showingThread: Bool { !turns.isEmpty || searching }
    var claims: [Continuity.Claim] { turns.last?.result.claims ?? project?.claims ?? [] }

    func include(_ claim: Continuity.Claim, value: Bool) {
        staged.removeAll { $0.id == claim.id }
        if value {
            guard staged.count < 20 else {
                error = "Review up to 20 excerpts at a time."
                return
            }
            staged.append(claim)
        } else { error = nil }
    }

    func invalidate(resetSelection: Bool = false, keepHandoff: Bool = false) {
        clear()
        if resetSelection || !keepHandoff { staged = [] }
        home = nil
        if resetSelection { choseScope = false; projectID = nil }
        revision &+= 1
    }

    func select(_ project: UUID?) {
        choseScope = true
        if projectID != project {
            staged = []
            clear()
        }
        projectID = project
    }

    func clear() {
        cancel()
        turns = []
        question = ""
        error = nil
    }

    func cancel() {
        request = UUID()
        search?.cancel()
        search = nil
        searching = false
    }

    func load(_ data: VaultContents, startWithAll: Bool = false) async {
        guard home == nil else { return }
        error = nil
        let expected = revision
        let worker = Task.detached(priority: .userInitiated) { try Continuity.home(in: data) }
        do {
            let result = try await withTaskCancellationHandler {
                try await worker.value
            } onCancel: {
                worker.cancel()
            }
            guard !Task.isCancelled, expected == revision else { return }
            if !choseScope && startWithAll {
                projectID = nil
                choseScope = true
            } else if !choseScope || (projectID != nil && !result.projects.contains(where: { $0.id == projectID })) {
                let preferred = result.projects.first { $0.updateCount > 0 && $0.messageCount > 0 }
                projectID = preferred?.id ?? result.projects.first(where: { $0.messageCount > 0 })?.id ?? result.projects.first?.id
            }
            home = result
        } catch {
            guard !Task.isCancelled, expected == revision else { return }
            self.error = "Couldn’t prepare your project overview. Your messages are still available in Dataset."
        }
    }

    func ask(_ input: String, in data: VaultContents) {
        let prompt = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !searching, !prompt.isEmpty else { return }
        guard prompt.utf16.count <= 1_200 else {
            error = "Shorten your question to 1,200 characters or fewer."
            return
        }
        let project = projectID
        let context = turns.last?.result.context ?? []
        let token = UUID()
        request = token
        searching = true
        error = nil
        let worker = Task.detached(priority: .userInitiated) {
            try Continuity.ask(prompt, projectID: project, context: context, in: data)
        }
        search = Task { [weak self] in
            let response = await withTaskCancellationHandler {
                await worker.result
            } onCancel: {
                worker.cancel()
            }
            guard let self, self.request == token, !Task.isCancelled else { return }
            self.searching = false
            self.search = nil
            switch response {
            case .success(let answer):
                self.turns.append(Turn(question: prompt, result: answer))
                if self.turns.count > 12 { self.turns.removeFirst() }
                self.question = ""
            case .failure:
                self.error = "The local search couldn’t finish. Try another question."
            }
        }
    }
}

struct ContinuityHome: View {
    @ObservedObject var session: ContinuitySession
    let contents: VaultContents
    let busy: Bool
    let status: String?
    let failed: Bool
    /// Without a writer, Home only reads the snapshot and resolves sources.
    let save: ContinuityWriter?
    let openBrief: ((UUID) -> Void)?
    let openRecords: () -> Void
    let openProjects: (() -> Void)?
    var reviewSources: (() -> Void)?
    var importFolder: (() -> Void)?
    var refresh: (() -> Void)?
    var stopImport: (() -> Void)?
    var protectHandoff: () -> Void = {}
    var sample = false

    @State private var reviewing: ContinuityReview?
    @State private var stale = false
    @State private var projectFilter = ""
    @State private var projectMode = ProjectFilter.all
    @State private var saveError: String?
    @FocusState private var focusQuestion: Bool

    private var scope: String { session.project?.name ?? "All conversations" }
    private var visibleMessage: String? { saveError ?? session.error ?? status }
    private var questionExamples: [String] {
        if let last = session.turns.last { return last.result.followUps }
        if sample, scope.contains("Orchard") {
            return ["Why did we move the release?", "What still needs testing?"]
        }
        if sample, scope == "Community garden" {
            return ["Why did the watering days change?", "What about rain?"]
        }
        return ["What did we decide?", "What changed?", "What is still open?"]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            if contents.records.isEmpty {
                empty
            } else if let home = session.home {
                HStack(alignment: .top, spacing: 14) {
                    sidebar(home)
                        .frame(minWidth: 186, idealWidth: 228, maxWidth: 248)
                        .layoutPriority(-1)
                    mainPanel
                        .frame(minWidth: 470, maxWidth: .infinity, maxHeight: .infinity)
                        .workbenchPanel()
                }
            } else if session.error != nil {
                VStack(spacing: 12) {
                    Button("Retry") { session.invalidate() }
                    Button("Open Dataset", action: openRecords)
                }
                .buttonStyle(WorkbenchButtonStyle())
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .workbenchPanel()
            } else {
                ProgressView("Finding project activity on this Mac…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .workbenchPanel()
            }
            if let text = visibleMessage {
                Text(verbatim: text)
                    .font(.callout)
                    .foregroundStyle(failed || saveError != nil || session.error != nil ? WorkbenchTheme.error : WorkbenchTheme.muted)
                    .lineLimit(2).help(text)
            }
        }
        .task(id: session.revision) {
            if !contents.records.isEmpty { await session.load(contents, startWithAll: save == nil) }
        }
        .onChange(of: session.revision) { _, _ in
            resetFilters()
            reviewing = nil
            saveError = nil
            stale = false
        }
        .onDisappear {
            session.cancel()
            reviewing = nil
        }
        .sheet(item: $reviewing) { item in
            review(item)
                .foregroundStyle(WorkbenchTheme.ink)
                .tint(WorkbenchTheme.blue)
                .background(WorkbenchTheme.paper)
                .background { WindowProtection().frame(width: 0, height: 0) }
        }
        .alert("This passage has changed or is no longer available.", isPresented: $stale) {
            Button("Refresh Home") { session.invalidate() }
        }
    }

    private var header: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(save == nil ? "Ask your snapshot" : "Pick up where you left off")
                    .font(WorkbenchTheme.mono(23, bold: true))
                    .accessibilityAddTraits(.isHeader)
                Text(save == nil ? "Choose a scope on the left. Open a numbered source to check the original words." : sample ? "Fictional sample · changes last until you exit." :
                    "\(contents.records.count.formatted()) interactions · on this Mac")
                    .font(.callout)
                    .foregroundStyle(WorkbenchTheme.muted)
            }
            Spacer(minLength: 0)
            if busy { ProgressView().controlSize(.small) }
            if let stopImport {
                Button("Stop Import", systemImage: "stop.fill", action: stopImport)
            } else if !contents.records.isEmpty {
                if let refresh {
                    Button("Refresh sources", systemImage: "arrow.clockwise", action: refresh)
                        .disabled(busy)
                        .help("Scan only your already connected sources for new and updated messages")
                }
                if let reviewSources {
                    Button("Add sources", systemImage: "plus", action: reviewSources).disabled(busy)
                }
            }
        }
        .buttonStyle(WorkbenchButtonStyle())
    }

    private var empty: some View {
        VStack(spacing: 14) {
            Image(systemName: "tray.and.arrow.down").font(.system(size: 27)).foregroundStyle(WorkbenchTheme.blue)
            Text("Start with a conversation").font(WorkbenchTheme.mono(21, bold: true))
            Text("Choose a few chats or notes. Ask a question and check the exact source. Review suggested projects and save a next step for when you return.")
                .multilineTextAlignment(.center)
                .frame(maxWidth: 430)
                .foregroundStyle(WorkbenchTheme.muted)
            HStack(spacing: 10) {
                if let reviewSources {
                    Button("Review Local Sources", action: reviewSources)
                        .buttonStyle(WorkbenchButtonStyle(prominent: true))
                }
                if let importFolder { Button("Full Import…", action: importFolder) }
                if let refresh { Button("Refresh sources", action: refresh) }
            }
            .buttonStyle(WorkbenchButtonStyle())
            .disabled(busy)
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .workbenchPanel()
    }

    private func resetFilters() {
        projectFilter = ""
        projectMode = .all
    }

    private func sidebar(_ home: Continuity.Home) -> some View {
        let query = projectFilter.trimmingCharacters(in: .whitespacesAndNewlines)
        let projects = home.projects.filter { project in
            projectMode.includes(project) && (query.isEmpty ||
                project.name.localizedCaseInsensitiveContains(query) ||
                project.nextStep.localizedCaseInsensitiveContains(query))
        }
        return ScrollViewReader { reader in
            VStack(alignment: .leading, spacing: 0) {
                let total = home.conversationCount ?? 0
                let unfiled = home.unfiledCount ?? 0
                scopeButton("All conversations", subtitle: "\(total.formatted()) \(total == 1 ? "chat" : "chats") · \(unfiled.formatted()) unfiled",
                            symbol: "tray.full", id: nil)
                if !home.projects.isEmpty {
                    sidebarHeading("Projects", count: projects.count)
                    projectControls(home, reader: reader)
                }
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        if projects.isEmpty && !home.projects.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("No projects match.").font(.callout)
                                Button("Reset filters", action: resetFilters)
                                    .buttonStyle(.plain).foregroundStyle(WorkbenchTheme.blue)
                            }
                            .padding(12)
                        }
                        ForEach(projects) { project in
                            projectRow(project).id(project.id)
                        }
                        projectActions(home)
                    }
                }
                .onChange(of: session.projectID, initial: true) { _, id in
                    if let id { reader.scrollTo(id, anchor: .top) }
                }
            }
        }
        .frame(maxHeight: .infinity)
        .workbenchPanel()
    }

    @ViewBuilder
    private func projectControls(_ home: Continuity.Home, reader: ScrollViewProxy) -> some View {
        let changed = home.projects.filter { $0.updateCount > 0 }.count
        let planned = home.projects.filter { !$0.nextStep.isEmpty }.count
        if home.projects.count > 6 {
            HStack(spacing: 4) {
                TextField("Project or next step", text: $projectFilter)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    .accessibilityLabel("Find a project or next step")
                if !projectFilter.isEmpty {
                    Button("Clear search", systemImage: "xmark.circle.fill") { projectFilter = "" }
                        .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(WorkbenchTheme.muted)
                }
            }.padding(.horizontal, 10).padding(.bottom, 6)
        }
        if home.projects.count > 1 && (changed > 0 || planned > 0) {
            Picker("Show projects", selection: $projectMode) {
                Text("All projects (\(home.projects.count))").tag(ProjectFilter.all)
                if changed > 0 { Text("Changed (\(changed))").tag(ProjectFilter.updated) }
                if planned > 0 { Text("Next step (\(planned))").tag(ProjectFilter.planned) }
            }
            .labelsHidden()
            .accessibilityIdentifier("continuity-project-filter")
            .help("Find changes since your last review or projects with saved next steps.")
            .padding(.horizontal, 10).padding(.bottom, 6)
        }
        if home.projects.count > 6 && (!home.suggestions.isEmpty || (save != nil && Continuity.hasDismissed(in: contents))) {
            Button("Suggestions", systemImage: "arrow.down") { reader.scrollTo("suggestions", anchor: .top) }
                .font(.callout.weight(.medium)).buttonStyle(.plain)
                .foregroundStyle(WorkbenchTheme.blue).padding(.horizontal, 12).padding(.bottom, 8)
        }
        Divider()
    }

    private func projectRow(_ project: Continuity.Project) -> some View {
        let chats = project.conversationCount
        let count = "\(chats) \(chats == 1 ? "conversation" : "conversations")"
        let detail = project.updateCount > 0 ? " · " + project.updateLabel : ""
        return scopeButton(project.name, subtitle: count + detail,
                           symbol: project.updateCount > 0 ? "folder.badge.plus" : "folder",
                           id: project.id, step: project.nextStep)
    }

    @ViewBuilder
    private func projectActions(_ home: Continuity.Home) -> some View {
        if let unfiled = home.unfiled, let available = home.unfiledCount, !home.projects.isEmpty {
            Button("Review unfiled (\(available.formatted()))", systemImage: "tray.full") {
                reviewing = .suggestion(unfiled)
            }
            .buttonStyle(.plain).foregroundStyle(WorkbenchTheme.blue)
            .font(WorkbenchTheme.mono(12, bold: true))
            .padding(.horizontal, 13).padding(.top, 9)
        }
        if !sample, let openProjects {
            Button("Manage projects", systemImage: "folder.badge.gearshape", action: openProjects)
                .buttonStyle(.plain).foregroundStyle(WorkbenchTheme.blue)
                .font(WorkbenchTheme.mono(12, bold: true))
                .padding(13)
        }
        if !home.suggestions.isEmpty || (save != nil && Continuity.hasDismissed(in: contents)) {
            Divider()
            sidebarHeading("Suggestions", count: home.suggestions.count).id("suggestions")
            ForEach(home.suggestions) { suggestion in
                Button {
                    reviewing = .suggestion(suggestion)
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: suggestion.name).font(.body.weight(.semibold)).lineLimit(2)
                        Text(verbatim: suggestion.reason).font(.caption).lineLimit(2)
                            .foregroundStyle(WorkbenchTheme.muted)
                        Label("Review \(suggestion.conversations.count.formatted())", systemImage: "arrow.right")
                            .font(WorkbenchTheme.mono(12, bold: true))
                            .foregroundStyle(WorkbenchTheme.blue)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 13).padding(.vertical, 10)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("continuity-suggestion")
                Divider()
            }
            if let save, Continuity.hasDismissed(in: contents) {
                Button("Restore dismissed") {
                    save(.restore, session.revision) { _, problem in saveError = problem }
                }
                .buttonStyle(.plain)
                .font(WorkbenchTheme.mono(11, bold: true))
                .foregroundStyle(WorkbenchTheme.blue)
                .disabled(busy)
                .padding(13)
            }
        }
    }

    private func sidebarHeading(_ text: String, count: Int) -> some View {
        HStack {
            Text(verbatim: text)
            Spacer()
            Text(count.formatted())
        }
        .font(WorkbenchTheme.mono(13, bold: true))
        .foregroundStyle(WorkbenchTheme.muted)
        .padding(.horizontal, 13).padding(.top, 12).padding(.bottom, 7)
    }

    private func scopeButton(_ title: String, subtitle: String, symbol: String, id: UUID?, step: String = "") -> some View {
        let selected = session.projectID == id
        return Button {
            session.select(id)
        } label: {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: symbol).frame(width: 17)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: title).font(.body.weight(.semibold)).lineLimit(2)
                    Text(verbatim: subtitle).font(.caption)
                        .foregroundStyle(selected ? WorkbenchTheme.panel : WorkbenchTheme.muted)
                    if !step.isEmpty {
                        Text(verbatim: "Next · " + step)
                            .font(.caption).lineLimit(1)
                            .foregroundStyle(selected ? WorkbenchTheme.panel : WorkbenchTheme.muted)
                    }
                }
            }
            .padding(.horizontal, 13).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .background(selected ? WorkbenchTheme.navy : Color.clear)
            .foregroundStyle(selected ? Color.white : WorkbenchTheme.ink)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .help("Ask questions in " + title)
    }


    private var mainPanel: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: scope).font(WorkbenchTheme.mono(18, bold: true))
                        .lineLimit(1).help(scope)
                        .accessibilityAddTraits(.isHeader)
                    if let project = session.project {
                        let chats = project.conversationCount
                        let suffix = project.updatedAt.map { " · " + $0.formatted(date: .abbreviated, time: .omitted) } ?? ""
                        Text("\(chats) \(chats == 1 ? "conversation" : "conversations")\(suffix)")
                            .lineLimit(1)
                    } else {
                        Text("Search across all projects and eligible unfiled chats.")
                    }
                }
                .foregroundStyle(WorkbenchTheme.ink)
                .font(.callout)
                Spacer()
                if session.showingThread {
                    Button("New question", systemImage: "plus") { session.clear(); focusQuestion = true }
                } else if let openBrief, let project = session.project, project.messageCount > 0 {
                    Button("Build Brief", systemImage: "doc.text") { openBrief(project.id) }
                        .disabled(busy)
                } else {
                    Button("Browse records", action: openRecords)
                }
            }
            .buttonStyle(WorkbenchButtonStyle())
            .padding(.horizontal, 14).padding(.top, 12)
            questionBar
            Divider()
            ScrollViewReader { reader in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 14) {
                        if session.showingThread {
                            if session.searching {
                                HStack {
                                    ProgressView().controlSize(.small)
                                    Text("Looking for supporting passages…").foregroundStyle(WorkbenchTheme.muted)
                                }
                                .id("pending")
                            }
                            ForEach(session.turns.reversed()) { turn in
                                answer(turn)
                                    .id(turn.id)
                            }
                        } else if let project = session.project {
                            resume(project)
                                .id(project.id)
                        } else {
                            unscoped
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(14)
                }
                .onChange(of: session.searching) { _, searching in
                    if searching { reader.scrollTo("pending", anchor: .top) }
                }
                .onChange(of: session.turns.last?.id) { _, id in
                    if let id {
                        reader.scrollTo(id, anchor: .top)
                        focusQuestion = true
                    }
                }
                .id(session.projectID)
            }
            if save != nil && (session.showingThread || session.project != nil || !session.staged.isEmpty) {
                Divider()
                HStack {
                    if let project = session.project {
                        Button("Save place…", systemImage: "bookmark") { reviewing = .checkpoint(project) }
                            .help("Save the next step and compare future messages against today")
                            .disabled(project.messageCount == 0 && project.updateCount == 0)
                    }
                    Spacer()
                    let action = session.staged.isEmpty ? "Review handoff…" : "Review handoff (\(session.staged.count))…"
                    Button(action, systemImage: "doc.on.doc") { prepare(session.claims) }
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
                    .accessibilityIdentifier("continuity-handoff")
                    .disabled(session.claims.isEmpty && session.staged.isEmpty)
                }
                .buttonStyle(WorkbenchButtonStyle())
                .disabled(session.searching || busy)
                .padding(.horizontal, 14).padding(.vertical, 10)
            }
        }
    }

    private var questionBar: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(WorkbenchTheme.muted)
                    TextField(session.turns.isEmpty ? "Ask about this work…" : "Ask a follow-up…", text: $session.question)
                        .textFieldStyle(.plain)
                        .focused($focusQuestion)
                        .autocorrectionDisabled()
                        .onSubmit { session.ask(session.question, in: contents) }
                        .accessibilityIdentifier("continuity-query")
                        .disabled(session.searching)
                }
                .workbenchField()
                if session.searching {
                    Button("Cancel", action: session.cancel)
                        .buttonStyle(WorkbenchButtonStyle())
                } else {
                    Button("Ask", systemImage: "arrow.up") { session.ask(session.question, in: contents) }
                        .buttonStyle(WorkbenchButtonStyle(prominent: true))
                        .disabled(session.question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("continuity-ask")
                }
            }
            if !session.searching && !questionExamples.isEmpty {
                HStack(spacing: 14) {
                    ForEach(questionExamples, id: \.self) { question in
                        Button(question) { session.ask(question, in: contents) }
                            .buttonStyle(.plain)
                            .font(.callout.weight(.medium))
                            .foregroundStyle(WorkbenchTheme.blue)
                            .multilineTextAlignment(.leading)
                    }
                }
            }
        }
        .padding(12)
    }

    @ViewBuilder
    private func resume(_ project: Continuity.Project) -> some View {
        if let reviewed = project.reviewedAt {
            VStack(alignment: .leading, spacing: 6) {
                let total = project.added + project.changed + project.removed
                HStack {
                    Text("Since \(reviewed.formatted(date: .abbreviated, time: .shortened))")
                        .font(WorkbenchTheme.mono(12, bold: true))
                    Spacer()
                    if total > 0 {
                        Button("Show changes", systemImage: "arrow.right") {
                            session.ask("What changed since my last review?", in: contents)
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(WorkbenchTheme.blue)
                        .font(.callout.weight(.semibold))
                        .accessibilityIdentifier("continuity-changes")
                    }
                }
                if total == 0 {
                    Text("No message changes since your checkpoint.").font(.callout)
                } else {
                    let counts = [
                        project.added > 0 ? "\(project.added.formatted()) new" : nil,
                        project.changed > 0 ? "\(project.changed.formatted()) edited" : nil,
                        project.removed > 0 ? "\(project.removed.formatted()) removed" : nil
                    ].compactMap { $0 }.joined(separator: " · ")
                    Text(verbatim: counts)
                        .font(.callout)
                }
                if let saved = project.resume, let cite = saved.sources.first {
                    Divider()
                    Text("Saved passage").font(WorkbenchTheme.mono(12, bold: true))
                    Text(verbatim: cite.quote).fixedSize(horizontal: false, vertical: true)
                    Button("Open highlighted source", systemImage: "bookmark.fill") { showSource(cite, number: 1) }
                        .buttonStyle(.plain).foregroundStyle(WorkbenchTheme.blue)
                        .accessibilityIdentifier("home-bookmark")
                } else if project.bookmarkMissing == true {
                    Text("The saved passage changed or is no longer in this project.").font(.caption)
                }
                if !project.nextStep.isEmpty {
                    Divider()
                    Text("Your next step").font(WorkbenchTheme.mono(12, bold: true))
                    Text(verbatim: project.nextStep)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(WorkbenchTheme.sky)
        }
        if project.claims.isEmpty {
            if project.messageCount == 0 {
                Text("No conversations in this project yet.").font(.headline)
                Text(save == nil ? "Choose another project or browse all conversations." : "Use Add to project in Dataset to choose which conversations belong here.")
                    .foregroundStyle(WorkbenchTheme.muted)
                Button("Browse records", action: openRecords).buttonStyle(WorkbenchButtonStyle())
            } else {
                Text("No highlights to show yet. Ask about a phrase you remember.")
                    .foregroundStyle(WorkbenchTheme.muted)
            }
        } else {
            ForEach(project.claims) { claim in
                claimRow(claim, in: project.claims)
            }
        }
    }

    private var unscoped: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Find a decision across tools").font(WorkbenchTheme.mono(17, bold: true))
            Text("Ask a question using a project, topic or phrase. Open any numbered source to check the exact words.")
                .fixedSize(horizontal: false, vertical: true)
            if let first = session.home?.suggestions.first {
                Divider()
                Text("Suggested project").font(WorkbenchTheme.mono(12, bold: true))
                Text(verbatim: first.name).font(.headline)
                Text(verbatim: first.reason)
                    .foregroundStyle(WorkbenchTheme.muted)
                Button("Review conversations…") { reviewing = .suggestion(first) }
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
            }
            if let recent = session.home?.unfiled, let total = session.home?.unfiledCount {
                Divider()
                Text(save == nil ? "Unfiled conversations" : "Start with your own selection").font(WorkbenchTheme.mono(14, bold: true))
                Text("\(total.formatted()) \(total == 1 ? "conversation is" : "conversations are") outside your projects. Review recent ones together or find a specific message in Dataset.")
                    .foregroundStyle(WorkbenchTheme.muted).fixedSize(horizontal: false, vertical: true)
                HStack {
                    Button(save == nil ? "View unfiled…" : "Choose conversations…") { reviewing = .suggestion(recent) }
                        .buttonStyle(WorkbenchButtonStyle(prominent: session.home?.suggestions.isEmpty == true))
                        .accessibilityIdentifier("home-choose-unfiled")
                    Button("Browse Dataset", action: openRecords).buttonStyle(WorkbenchButtonStyle())
                }
            } else if !sample, let openProjects {
                Button("Open Projects", action: openProjects).buttonStyle(WorkbenchButtonStyle())
            }
        }
    }

    private func answer(_ turn: ContinuitySession.Turn) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: turn.question)
                .font(.body.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(WorkbenchTheme.sky)
            Text(verbatim: turn.result.answer)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            ForEach(turn.result.claims) { claim in
                claimRow(claim, in: turn.result.claims)
            }
            if let sources = turn.result.selection, save != nil {
                Button("Start project from results…", systemImage: "folder.badge.plus") {
                    reviewing = .suggestion(sources)
                }
                .buttonStyle(WorkbenchButtonStyle())
                .accessibilityIdentifier("project-from-answers")
                .disabled(busy || session.searching)
            }
            if save != nil && !turn.result.claims.isEmpty && turn.id != session.turns.last?.id {
                Button("Review this answer for handoff…") {
                    prepare(turn.result.claims)
                }
                .buttonStyle(.plain)
                .foregroundStyle(WorkbenchTheme.blue)
                .disabled(busy || session.searching)
            }
        }
    }

    private func claimRow(_ claim: Continuity.Claim, in group: [Continuity.Claim]) -> some View {
        let staged = Binding<Bool>(
            get: { session.staged.contains { $0.id == claim.id } },
            set: { value in session.include(claim, value: value) })
        return ContinuityClaim(claim: claim, claims: group, staged: save == nil ? nil : staged, open: showSource)
    }

    private func prepare(_ claims: [Continuity.Claim]) {
        let chosen = Set(session.staged.map(\.id))
        let all = session.staged + claims.filter { !chosen.contains($0.id) }
        guard !all.isEmpty else { return }
        protectHandoff()
        reviewing = .handoff(HandoffSelection(title: scope, claims: all, chosen: chosen,
                                             step: session.project?.nextStep ?? "", projectID: session.projectID,
                                             revision: session.revision))
    }

    private func showSource(_ citation: Continuity.Citation, number: Int) {
        guard let passage = ProjectSource(citation, number: number, projectID: session.projectID, in: contents) else {
            stale = true
            return
        }
        reviewing = .passage(passage)
    }

    @ViewBuilder
    private func review(_ item: ContinuityReview) -> some View {
        switch item {
        case .passage(let passage):
            ProjectSourceSheet(source: passage, backLabel: save == nil ? "Back to answer" : "Back to Home")
        case .checkpoint(let project):
            if let save {
                CheckpointReview(project: project, revision: session.revision, sample: sample, busy: busy,
                                 save: save, sources: session.staged + session.claims)
            }
        case .suggestion(let suggestion):
            SuggestionReview(suggestion: suggestion, contents: contents, revision: session.revision,
                             sample: sample, busy: busy, save: save)
        case .handoff(let selection):
            if save != nil { HandoffReview(selection: selection, data: contents, session: session) }
        }
    }
}
