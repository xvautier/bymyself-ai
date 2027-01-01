import AppKit
import BYMYSELFCore
import SwiftUI

// Keep passphrases, grants, model history and drafts out of the search task.
private struct LibraryRequest: Equatable, Sendable {
    let query: LibraryQuery
    let snapshot: VaultContents

    init(query: LibraryQuery, in data: VaultContents) {
        self.query = query
        snapshot = VaultContents(records: data.records, recordTags: data.recordTags,
                                 manualTopics: data.manualTopics, projects: data.projects,
                                 recordProjects: data.recordProjects, projectEvidenceOverrides: data.projectEvidenceOverrides)
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        let a = lhs.snapshot, b = rhs.snapshot
        // Preserve exact original code units. Swift String equality alone
        // treats canonical equivalents with different highlight offsets as equal.
        let sameRecords = a.records.withUnsafeBufferPointer { left in
            b.records.withUnsafeBufferPointer { right in
                left.count == right.count && left.baseAddress == right.baseAddress
            }
        }
        return sameRecords && lhs.query == rhs.query && a.recordTags == b.recordTags &&
            a.manualTopics == b.manualTopics && a.projects == b.projects &&
            a.recordProjects == b.recordProjects && a.projectEvidenceOverrides == b.projectEvidenceOverrides
    }
}

private extension LibraryResult {
    func sourceLabel(_ record: InteractionRecord) -> String {
        let role = record.role.capitalized + (isReviewHistory ? " · Review history" : "")
        return role + " · " + record.sourceName
    }

    func explanation(for query: LibraryQuery) -> AttributedString? {
        let name: String
        switch field {
        case .message, .filters: return nil
        case .role: name = "Role"
        case .path: name = "File"
        case .source: name = "Source"
        case .project: name = "Project"
        case .topic: name = "Topic"
        }
        guard let clue = metadataSnippet(for: query) else { return nil }
        return AttributedString(name + " · ") + clue.highlighted
    }
}

private extension LibraryResult.Snippet {
    var highlighted: AttributedString {
        let snippet = self
        var display = AttributedString(snippet.before)
        if !snippet.match.isEmpty {
            var highlight = AttributedString(snippet.match)
            highlight.foregroundColor = Color.black
            highlight.backgroundColor = Color.yellow
            display.append(highlight)
        }
        display.append(AttributedString(snippet.after))
        return display
    }
}

private struct ConversationSelection: Identifiable {
    let record: InteractionRecord
    let query: LibraryQuery
    let occurrence: Int
    var id: String { record.id }
}

/// Retained only by the owning window or sample, never by the vault.
/// Sidebar shortcuts set the visible menus instead of silently combining
/// an old menu state with a new query.
struct LibraryFilters {
    var role = LibraryQuery.Role.any
    var topic = LibraryQuery.Topic.any
    var history = LibraryQuery.History.any
    var scope = LibraryQuery.Scope.allFields
    var correctionsOnly = false
    private var position: (id: String, query: LibraryQuery, ordinal: Int)?

    init() {}

    init(shortcut: String) {
        let query = LibraryQuery(shortcut)
        role = query.typedRole
        topic = query.typedTopic
        history = query.typedHistory
    }

    mutating func remember(_ ordinal: Int, for id: String, query: LibraryQuery) {
        position = (id,query,ordinal)
    }

    func occurrence(for id: String, query: LibraryQuery) -> Int {
        guard let position, position.id == id, position.query == query else { return 0 }
        return position.ordinal
    }
}

struct LibraryBrowser: View {
    let contents: VaultContents
    var sourceID: UUID? = nil
    @Binding var selectedRecord: String?
    @Binding var search: String
    @Binding var filters: LibraryFilters
    var canEditProjects = false
    var addToProject: ((InteractionRecord, LocalProject) -> Void)? = nil
    var newProject: ((InteractionRecord) -> Void)? = nil
    var openOnHome: ((UUID) -> Void)? = nil
    var editTopics: ((InteractionRecord, [String]?) -> Void)? = nil
    var temporaryTopics = false
    @State private var editingTopics: InteractionRecord?
    @State private var showHelp = false
    @State private var showMetadata = false
    @State private var conversation: ConversationSelection?
    @State private var delivered: LibraryRequest?
    @State private var results: [LibraryResult] = []
    @State private var textMatchCount = 0
    @State private var chatCount = 0
    @State private var reviewCount = 0
    @State private var revision = UUID()
    @FocusState private var searchFocused: Bool

    private var hasCorrections: Bool { contents.manualTopics?.isEmpty == false }

    private var filtering: Bool {
        filters.role != .any || filters.topic != .any || filters.history != .any ||
            filters.scope != .allFields || filters.correctionsOnly || !search.isEmpty
    }

    private func resetFilters() {
        search = ""
        filters = LibraryFilters()
        searchFocused = true
    }

    var body: some View {
        let query = LibraryQuery(search, sourceID: sourceID, role: filters.role, topic: filters.topic,
                                 history: filters.history, scope: filters.scope,
                                 correctionsOnly: filters.correctionsOnly && hasCorrections)
        let request = LibraryRequest(query: query, in: contents)
        GeometryReader { size in
            let compact = size.size.height < 375
            VStack(spacing: 0) {
                searchControls(query, compact: compact, narrow: size.size.width < 560)
                Divider()
                if delivered != request {
                    ProgressView("Searching on this Mac…")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if query.conflictingFilters {
                    WorkbenchEmpty(title: "Filters disagree",
                                   message: query.typedConflict.map {
                                       "Keep one \($0) filter in your search or use Reset to start again."
                                   } ?? "Match the role, topic or record type in your search to the menus, or use Reset.",
                                   symbol: "line.3.horizontal.decrease.circle")
                } else if results.isEmpty && query.effectiveHistory == .hide && reviewCount > 0 {
                    WorkbenchEmpty(title: "Only review histories matched",
                                   message: reviewSummary(query) + ". " + (query.typedHistory == .hide
                                    ? "Remove history:hide or use Reset to see these records."
                                    : "Choose All records to see these matches."),
                                   symbol: "line.3.horizontal.decrease.circle")
                } else if results.isEmpty {
                    WorkbenchEmpty(title: filtering ? "No matching messages" : "No messages in this source",
                                   message: sourceID == nil ? "Try a shorter phrase or reset the filters above."
                                    : "Reset filters or select All Interactions to search other sources.",
                                   symbol: "magnifyingglass")
                } else {
                    resultList(query, compact: compact)
                }
            }
        }
        .task(id: request) {
            if delivered == request { return }
            delivered = nil
            results = []
            if !query.term.isEmpty {
                do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
            }
            guard !Task.isCancelled else { return }
            let worker = Task.detached(priority: .userInitiated) {
                let (rows, reviews) = request.snapshot.libraryMatches(query)
                var chats = Set<String>()
                for row in rows {
                    if Task.isCancelled { break }
                    chats.insert(ProjectEvidence.conversationKey(for: request.snapshot.records[row.recordIndex]))
                }
                return (rows, rows.prefix(while: { $0.field == .message }).count, chats.count, reviews)
            }
            let (rows, textRows, conversations, reviews) = await withTaskCancellationHandler {
                await worker.value
            } onCancel: { worker.cancel() }
            guard !Task.isCancelled else { return }
            revision = UUID()
            results = rows
            textMatchCount = textRows
            chatCount = conversations
            reviewCount = reviews
            delivered = request
        }
        .onDisappear {
            delivered = nil
            results = []
            conversation = nil
            editingTopics = nil
        }
        .onChange(of: hasCorrections) { _, present in
            if !present { filters.correctionsOnly = false }
        }
        .onChange(of: request) {
            showMetadata = false
            conversation = nil
            editingTopics = nil
        }
        .sheet(item: $editingTopics) { record in
            if let editTopics {
                TopicEditor(record: record, contents: contents, temporary: temporaryTopics, save: editTopics)
            }
        }
        .sheet(item: $conversation) { choice in
            ConversationView(contents: contents, record: choice.record, highlightMatch: true,
                             query: choice.query, initialOccurrence: choice.occurrence)
        }
    }

    private func reviewSummary(_ query: LibraryQuery) -> String {
        let number = reviewCount.formatted() + (reviewCount == 1 ? " review history" : " review histories")
        return query.effectiveHistory == .hide ? number + " hidden" : number
    }

    private var resetButton: some View {
        Button("Reset", action: resetFilters)
            .disabled(!filtering)
            .help("Clear search text and filters within this source")
            .accessibilityIdentifier("search-reset")
    }

    private func searchControls(_ query: LibraryQuery, compact: Bool, narrow: Bool) -> some View {
        VStack(alignment: .leading, spacing: compact ? 5 : 8) {
            HStack(spacing: 8) {
                Button { searchFocused = true } label: {
                    Label("Find in Dataset", systemImage: "magnifyingglass").labelStyle(.iconOnly)
                }
                .buttonStyle(.plain)
                .foregroundStyle(WorkbenchTheme.muted)
                .keyboardShortcut("f", modifiers: .command)
                .help("Focus search (⌘F)")
                TextField("Search messages or metadata", text: $search)
                    .textFieldStyle(.plain)
                    .focused($searchFocused)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("library-search")
                if !search.isEmpty {
                    Button {
                        search = ""
                        searchFocused = true
                    } label: {
                        Label("Clear search", systemImage: "xmark.circle.fill").labelStyle(.iconOnly)
                    }
                    .buttonStyle(.plain)
                    .help("Clear search")
                }
                if hasCorrections {
                    Toggle("My corrections", isOn: $filters.correctionsOnly)
                        .toggleStyle(.button)
                        .fixedSize()
                        .help("Show only messages with topics you set")
                        .accessibilityIdentifier("filter-topic-corrections")
                }
                if narrow { resetButton.controlSize(.small) }
                Button { showHelp.toggle() } label: {
                    Label("Search tips", systemImage: "questionmark.circle").labelStyle(.iconOnly)
                }
                .buttonStyle(.plain)
                .help("Search examples and shortcuts")
                .popover(isPresented: $showHelp) {
                    VStack(alignment: .leading, spacing: 9) {
                        Text("Search tips").font(.headline)
                        Text("Use quotes to find a phrase in messages only. For example, “offline sync” ignores matching file names.")
                        Text(verbatim: "role:user history:hide “release date”")
                            .font(WorkbenchTheme.mono(12, bold: true))
                        Text("Role uses the recorded sender. A user record can be a Codex approval review that repeats earlier messages. Use history:hide to skip these records or history:only to inspect them.")
                        Text("Open conversation keeps the surrounding messages. Match navigation follows your filters.")
                        Text("Use one value per filter. Typed filters combine with menus. Unclassified means the result has no topic. Not evaluated means no result has been saved.")
                        Text("Use ⌘F to focus search, ⌘G for the next match and ⌥⌘G for the previous one.")
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(width: 332).padding(15)
                }
            }
            .padding(compact ? 4 : 8)
            .background(WorkbenchTheme.panel)
            .overlay { Rectangle().strokeBorder(WorkbenchTheme.edge).allowsHitTesting(false) }
            HStack(alignment: .bottom, spacing: narrow ? 5 : 7) {
                VStack(alignment: .leading, spacing: 2) {
                    if !compact { Text("Role").font(.caption) }
                    Picker("Role", selection: $filters.role) {
                        ForEach(LibraryQuery.Role.allCases, id: \.self) { item in
                            Text(item == .any ? "Any role" : item.rawValue.capitalized).tag(item)
                        }
                    }
                    .labelsHidden().accessibilityIdentifier("search-role")
                    .help("The recorded sender. User records can include Codex approval reviews.")
                }
                VStack(alignment: .leading, spacing: 2) {
                    if !compact { Text("Topic").font(.caption) }
                    Picker("Topic", selection: $filters.topic) {
                        Text("Any topic").tag(LibraryQuery.Topic.any)
                        Text("Unclassified").tag(LibraryQuery.Topic.unclassified)
                        Text("Not evaluated").tag(LibraryQuery.Topic.unevaluated)
                        Divider()
                        ForEach(LocalTagger.availableTags, id: \.self) { Text($0).tag(LibraryQuery.Topic.named($0)) }
                    }
                    .labelsHidden().accessibilityIdentifier("search-topic")
                }
                .layoutPriority(1)
                VStack(alignment: .leading, spacing: 2) {
                    if !compact { Text("Record type").font(.caption) }
                    Picker("Record type", selection: $filters.history) {
                        ForEach(LibraryQuery.History.allCases, id: \.self) { item in
                            Text(item.label).tag(item)
                        }
                    }
                    .labelsHidden().accessibilityIdentifier("search-history")
                    .help("Codex approval reviews can repeat earlier messages. Hide them in search or show just those records.")
                }
                .layoutPriority(1)
                VStack(alignment: .leading, spacing: 2) {
                    if !compact { Text("Search in").font(.caption) }
                    Picker("Search in", selection: $filters.scope) {
                        Text("All fields").tag(LibraryQuery.Scope.allFields)
                        Text("Messages").tag(LibraryQuery.Scope.messages)
                    }
                    .labelsHidden().accessibilityIdentifier("search-scope")
                }
                if !narrow { resetButton }
            }
            .controlSize(.small)
            if !query.conflictingFilters && (query.quoted || query.typedTopic != .any || query.typedRole != .any || query.typedHistory != .any) {
                let labels = [
                    query.typedRole != .any ? "Role · " + query.typedRole.rawValue.capitalized : nil,
                    query.typedTopic != .any ? "Topic · " + query.typedTopic.label : nil,
                    query.typedHistory != .any ? query.typedHistory.label : nil,
                    query.quoted ? "Quoted phrase · messages only" : nil
                ].compactMap { $0 }
                Text(labels.joined(separator: "   ")).font(.caption).foregroundStyle(WorkbenchTheme.muted)
                    .help(labels.joined(separator: "   "))
                    .lineLimit(1).accessibilityIdentifier("search-applied-filters")
            }
        }
        .padding(.horizontal, compact || narrow ? 6 : 11)
        .padding(.vertical, compact ? 6 : 11)
    }

    private func resultList(_ query: LibraryQuery, compact: Bool) -> some View {
        let current = results.first { $0.id == selectedRecord } ?? results[0]
        let selection = Binding<String?>(get: { current.id }, set: { selectedRecord = $0 })
        return HSplitView {
            VStack(alignment: .leading, spacing: 0) {
                let total = results.count.formatted() + (results.count == 1 ? " message" : " messages")
                let chats = chatCount.formatted() + (chatCount == 1 ? " chat" : " chats")
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: total + " · " + chats)
                        .font(.caption.weight(.semibold)).lineLimit(2)
                        .accessibilityIdentifier("search-summary")
                    if reviewCount > 0 {
                        Text(verbatim: reviewSummary(query))
                            .font(.caption).lineLimit(2)
                            .accessibilityIdentifier("search-review-count")
                            .help("Review histories matching this search before the record type filter. The chat keeps all messages for context.")
                    }
                    if !query.term.isEmpty && textMatchCount != results.count {
                        Text("\(textMatchCount.formatted()) in text · \((results.count - textMatchCount).formatted()) in metadata")
                            .font(.caption).lineLimit(2)
                    }
                }
                .foregroundStyle(WorkbenchTheme.muted)
                .padding(.horizontal, 9)
                .padding(.vertical, 7)
                ScrollViewReader { reader in
                    List(results, selection: selection) { result in
                        let record = contents.records[result.recordIndex]
                        VStack(alignment: .leading, spacing: 4) {
                            if let reason = result.explanation(for: query) {
                                Text(reason).font(.caption.bold()).lineLimit(1).help(result.value ?? "")
                            }
                            Text(result.snippet(in: record.text).highlighted).lineLimit(3)
                            Text(verbatim: result.sourceLabel(record))
                                .font(WorkbenchTheme.mono(11))
                                .lineLimit(1)
                                .help(result.sourceLabel(record))
                        }
                        .padding(.vertical, 4)
                        .tag(result.id)
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                    .accessibilityLabel("Search results")
                    .task(id: revision) {
                        guard current.id != results.first?.id else { return }
                        // Keep a previously selected row visible if the query
                        // places it much further down in the new results.
                        await Task.yield()
                        guard !Task.isCancelled else { return }
                        reader.scrollTo(current.id, anchor: .center)
                        // Row heights change when offscreen snippets are first
                        // measured. Center again after that layout pass.
                        await Task.yield()
                        guard !Task.isCancelled else { return }
                        reader.scrollTo(current.id, anchor: .center)
                    }
                }
            }
            .frame(minWidth: 175, idealWidth: 250, maxWidth: 330)
            recordDetail(contents.records[current.recordIndex], result: current, query: query, compact: compact)
                .id(current.id)
                .id(revision)
                .frame(minWidth: 264, maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func metadata(_ record: InteractionRecord, result: LibraryResult, query: LibraryQuery) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: result.sourceLabel(record))
                    .font(.headline).lineLimit(1).help(result.sourceLabel(record))
                Spacer(minLength: 0)
                if let date = record.timestamp {
                    Text(date.formatted(date: .abbreviated, time: .omitted))
                        .font(.caption).foregroundStyle(WorkbenchTheme.muted)
                        .help(date.formatted())
                }
            }
            if !record.relativePath.isEmpty {
                Text(verbatim: record.relativePath).font(.caption).foregroundStyle(WorkbenchTheme.muted)
                    .lineLimit(1).truncationMode(.middle)
                    .textSelection(.enabled)
                    .help(record.relativePath)
            }
            HStack {
                if let labels = contents.topics(for: record) {
                    let manual = contents.manualTopics?[record.id] != nil
                    let title = manual ? "Your topics" : "Model topics"
                    let list = labels.isEmpty ? "Unclassified" : labels.joined(separator: ", ")
                    Label(title + " · " + list, systemImage: manual ? "checkmark.seal" : "tag")
                        .font(.caption.weight(.medium)).foregroundStyle(WorkbenchTheme.blue)
                        .lineLimit(1).help(list).accessibilityIdentifier("record-topics")
                } else {
                    Label("Not evaluated", systemImage: "tag")
                        .font(.caption).foregroundStyle(WorkbenchTheme.muted)
                }
                Spacer(minLength: 0)
                if editTopics != nil {
                    Button("Edit topics…") {
                        showMetadata = false
                        editingTopics = record
                    }
                        .controlSize(.small).fixedSize()
                        .disabled(!canEditProjects)
                        .help("Correct the topics on this message or restore the model result")
                        .accessibilityIdentifier("edit-topics")
                }
            }
            if let reason = result.explanation(for: query) {
                Text(AttributedString("Matched ") + reason)
                    .font(.caption.weight(.medium)).lineLimit(2)
                    .foregroundStyle(WorkbenchTheme.blue).help(result.value ?? "")
                    .accessibilityIdentifier("search-match-reason")
            }
        }
    }

    private func recordDetail(_ record: InteractionRecord, result: LibraryResult, query: LibraryQuery,
                              compact: Bool) -> some View {
        VStack(alignment: .leading, spacing: compact ? 4 : 7) {
            if compact {
                HStack {
                    let label = result.explanation(for: query) ?? AttributedString(result.sourceLabel(record))
                    Text(label).font(.caption.weight(.semibold))
                        .lineLimit(1).help(result.value ?? result.sourceLabel(record))
                    Spacer(minLength: 0)
                    Button("Details", systemImage: "info.circle") { showMetadata.toggle() }
                        .controlSize(.small).fixedSize()
                        .help("See the original source, date and topics")
                        .popover(isPresented: $showMetadata) {
                            metadata(record, result: result, query: query).padding(12).frame(width: 340)
                                .background { WindowProtection().frame(width: 0, height: 0) }
                        }
                }
            } else {
                metadata(record, result: result, query: query)
            }
            SearchReader(messages: [record], start: 0, query: query, contents: contents,
                         initialOccurrence: filters.occurrence(for: record.id, query: query),
                         inConversation: false, remember: { index in
                             filters.remember(index, for: record.id, query: query)
                         }) { ordinal in
                conversation = ConversationSelection(record: record, query: query, occurrence: ordinal)
            }
            if let newProject {
                HStack {
                    Button("New project from chat…", systemImage: "folder.badge.plus") { newProject(record) }
                        .controlSize(.small).fixedSize()
                        .accessibilityIdentifier("new-record-project")
                        .help("Create a project with this whole conversation")
                    if let addToProject, let projects = contents.projects, !projects.isEmpty {
                        let saved = ProjectEvidence.effectiveProjectIDs(for: record, in: contents)
                        Menu {
                            if let openOnHome, !saved.isEmpty {
                                Section("Open on Home") {
                                    ForEach(projects.filter { saved.contains($0.id) }) { project in
                                        Button(project.name) { openOnHome(project.id) }
                                    }
                                }
                            }
                            Section("Add to project") {
                                ForEach(projects) { project in
                                    if saved.contains(project.id) {
                                        Label("\(project.name) (already added)", systemImage: "checkmark")
                                    } else {
                                        Button(project.name) { addToProject(record, project) }
                                    }
                                }
                            }
                        } label: {
                            ViewThatFits(in: .horizontal) {
                                Text("Add to project…").fixedSize()
                                Text("Add…").fixedSize()
                            }
                        }
                        .controlSize(.small)
                        .accessibilityLabel("Add to project")
                        .help("Add this conversation to an existing project or open a linked project on Home")
                    }
                }
                .disabled(!canEditProjects)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(compact ? 6 : 10)
    }
}

private struct TopicEditor: View {
    let record: InteractionRecord
    let modelResult: [String]?
    let corrected: Bool
    let temporary: Bool
    let save: (InteractionRecord, [String]?) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var choices: Set<String>
    @State private var unclassified: Bool

    init(record: InteractionRecord, contents: VaultContents, temporary: Bool,
         save: @escaping (InteractionRecord, [String]?) -> Void) {
        self.record = record
        self.temporary = temporary
        self.save = save
        modelResult = contents.recordTags?[record.id]
        corrected = contents.manualTopics?[record.id] != nil
        let topics = contents.topics(for: record)
        let selected = (topics ?? []).filter(LocalTagger.availableTags.contains)
        _choices = State(initialValue: Set(selected.prefix(3)))
        _unclassified = State(initialValue: topics?.isEmpty == true)
    }

    private var result: String {
        guard let modelResult else { return "No model result yet" }
        return modelResult.isEmpty ? "Unclassified" : modelResult.joined(separator: ", ")
    }

    private func submit(_ topics: [String]?) {
        save(record, topics)
        dismiss()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Edit topics").font(WorkbenchTheme.mono(19, bold: true))
            Text(verbatim: record.text).lineLimit(3)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(10).background(WorkbenchTheme.sky)
            Text("Model · " + result).font(.callout).foregroundStyle(WorkbenchTheme.muted)
            Text("Choose up to three topics for this message.").font(.headline)
            LazyVGrid(columns: [.init(.flexible()), .init(.flexible())], alignment: .leading, spacing: 8) {
                ForEach(LocalTagger.availableTags, id: \.self) { topic in
                    Toggle(topic, isOn: Binding(get: { choices.contains(topic) }, set: { state in
                        if state {
                            choices.insert(topic)
                            unclassified = false
                        } else { choices.remove(topic) }
                    }))
                    .disabled(choices.count >= 3 && !choices.contains(topic))
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            Toggle("Unclassified", isOn: Binding(get: { unclassified }, set: { state in
                if state { choices.removeAll() }
                unclassified = state
            }))
            Divider()
            Text(temporary ? "This correction clears when you exit the sample."
                 : "Both classifiers skip corrected messages. Your choice stays in this encrypted vault. Model history and projects stay unchanged.")
                .font(.callout).foregroundStyle(WorkbenchTheme.muted)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                if corrected {
                    Button(modelResult == nil ? "Remove correction" : "Use model result") { submit(nil) }
                        .accessibilityIdentifier("revert-topics")
                }
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Save topics") {
                    submit(unclassified ? [] : LocalTagger.availableTags.filter(choices.contains))
                }
                .buttonStyle(WorkbenchButtonStyle(prominent: true))
                .disabled(choices.isEmpty && !unclassified)
                .accessibilityIdentifier("save-topics")
            }
            .buttonStyle(WorkbenchButtonStyle())
        }
        .toggleStyle(.checkbox)
        .padding(18)
        .frame(width: 484)
        .background(WorkbenchTheme.paper)
        .background { WindowProtection().frame(width: 0, height: 0) }
    }
}

struct ConversationView: View {
    let contents: VaultContents
    let record: InteractionRecord
    var highlightMatch = false
    var query: LibraryQuery?
    var initialOccurrence = 0
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let thread = contents.conversation(containing: record)
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 5) {
                    Text(record.sourceName).font(WorkbenchTheme.mono(18, bold: true))
                    if !record.relativePath.isEmpty {
                        Text(record.relativePath).font(.callout).foregroundStyle(WorkbenchTheme.muted)
                            .lineLimit(2).truncationMode(.middle)
                    }
                    Text("\(thread.count.formatted()) saved \(thread.count == 1 ? "message" : "messages")")
                        .font(WorkbenchTheme.mono(12)).foregroundStyle(WorkbenchTheme.muted)
                }
                Spacer()
                Button("Close") { dismiss() }
                    .buttonStyle(WorkbenchButtonStyle())
                    .keyboardShortcut(.cancelAction)
            }
            if let query, !query.term.isEmpty, let position = thread.firstIndex(where: { $0.id == record.id }) {
                SearchReader(messages: thread, start: position, query: query, contents: contents,
                             initialOccurrence: initialOccurrence, inConversation: true)
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            ForEach(thread) { message in
                                let isMatch = highlightMatch && message.id == record.id
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack {
                                        Text(message.role.capitalized).font(WorkbenchTheme.mono(13, bold: true))
                                        if LibraryQuery.isReviewHistory(message.text) {
                                            Text("Review history").font(.caption).foregroundStyle(WorkbenchTheme.muted)
                                        }
                                        if isMatch {
                                            Text("Selected message").font(.callout).foregroundStyle(WorkbenchTheme.blue)
                                        }
                                    }
                                    Text(message.text).textSelection(.enabled)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(12)
                                .background(isMatch ? WorkbenchTheme.sky : Color.clear)
                                .id(message.id)
                                Divider()
                            }
                        }
                    }
                    .onAppear {
                        if highlightMatch { proxy.scrollTo(record.id, anchor: .center) }
                    }
                }
                .workbenchPanel(shadow: false)
            }
        }
        .padding(18)
        .frame(minWidth: 540, idealWidth: 620, minHeight: 350, idealHeight: 470)
        .background(WorkbenchTheme.paper)
        .background { WindowProtection().frame(width: 0, height: 0) }
    }
}

/// Browse exact text in-place. The conversation can include surrounding
/// messages for context; only messages matching the chosen filters are hits.
private struct SearchReader: View {
    let messages: [InteractionRecord]
    let start: Int
    let query: LibraryQuery
    let contents: VaultContents
    let initialOccurrence: Int
    let inConversation: Bool
    var remember: ((Int) -> Void)?
    var open: ((Int) -> Void)?

    @State private var hits: LibraryOccurrences?
    @State private var ordinal: Int?
    @State private var browse: Int?
    @State private var jump = 0

    private var active: LibraryOccurrences.Hit? {
        guard let ordinal else { return nil }
        return hits?.hit(at: ordinal)
    }

    var body: some View {
        let hit = active
        let position = browse ?? hit?.messageIndex ?? start
        let page = max(0, position - 2)..<min(messages.count, position + 3)
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                if let hits, hits.count > 0 {
                    Button { move(-1, count: hits.count) } label: {
                        Label("Previous match", systemImage: "chevron.up").labelStyle(.iconOnly)
                    }
                    .help("Previous match (⌥⌘G)")
                    .keyboardShortcut("g", modifiers: [.option, .command])
                    .accessibilityIdentifier("search-previous")
                    Button {
                        if ordinal == nil { ordinal = 0 }
                        browse = nil
                        jump &+= 1
                    } label: {
                        Text(ordinal.map { "\(($0 + 1).formatted()) / \(hits.count.formatted())" } ??
                             "\(hits.count.formatted()) hits")
                            .font(WorkbenchTheme.mono(11, bold: true)).monospacedDigit().lineLimit(1)
                    }
                    .buttonStyle(.link)
                    .help("Jump to the highlighted match")
                    .accessibilityLabel(ordinal.map { "Jump to match \($0 + 1) of \(hits.count)" } ?? "\(hits.count) matches")
                    .accessibilityIdentifier("search-hit-count")
                    Button { move(1, count: hits.count) } label: {
                        Label("Next match", systemImage: "chevron.down").labelStyle(.iconOnly)
                    }
                    .help("Next match (⌘G)")
                    .keyboardShortcut("g", modifiers: .command)
                    .accessibilityIdentifier("search-next")
                } else if hits == nil && !query.term.isEmpty {
                    ProgressView().controlSize(.small)
                }
                Spacer(minLength: 2)
                if inConversation && !messages.isEmpty {
                    Text("Message \(position + 1) of \(messages.count)")
                        .font(.caption).foregroundStyle(WorkbenchTheme.muted)
                }
                if let open {
                    Button { open(hit?.localIndex ?? 0) } label: {
                        ViewThatFits(in: .horizontal) {
                            Text("Open conversation").fixedSize()
                            Text("Open chat").fixedSize()
                            Image(systemName: "text.bubble")
                        }
                    }
                    .accessibilityLabel("Open conversation")
                    .accessibilityIdentifier("open-conversation")
                    .help("Open this match in the original conversation")
                }
            }
            .controlSize(.small)

            SearchPassageText(page: messages[page], inConversation: inConversation,
                              focus: position, match: browse == nil ? hit?.range : nil, jump: jump)
                .id(page)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .workbenchPanel(shadow: false)
            if inConversation, messages.count > 1 {
                HStack {
                    Button("Earlier") { browse = max(0, page.lowerBound - 3) }
                        .disabled(page.lowerBound == 0)
                    Spacer()
                    Button(hit == nil ? "Back to selected message" : "Jump to match") {
                        browse = nil
                        jump &+= 1
                    }
                    Spacer()
                    Button("Later") { browse = min(messages.count - 1, page.upperBound + 2) }
                        .disabled(page.upperBound == messages.count)
                }
                .buttonStyle(WorkbenchButtonStyle())
            }
        }
        .task(id: query) {
            hits = nil
            ordinal = nil
            browse = nil
            guard !query.term.isEmpty else { return }
            let labels = VaultContents(recordTags: contents.recordTags, manualTopics: contents.manualTopics)
            let input = messages, terms = query
            let task = Task.detached(priority: .userInitiated) {
                LibraryOccurrences(messages: input, query: terms, in: labels)
            }
            let result = await withTaskCancellationHandler {
                await task.value
            } onCancel: { task.cancel() }
            guard !Task.isCancelled else { return }
            hits = result
            ordinal = result.position(in: start, localIndex: initialOccurrence) ?? result.position(in: start)
        }
        .onDisappear { hits = nil }
    }

    private func move(_ delta: Int, count: Int) {
        if let ordinal { self.ordinal = (ordinal + delta + count) % count }
        else { ordinal = delta > 0 ? 0 : count - 1 }
        if let ordinal { remember?(ordinal) }
        browse = nil
        jump &+= 1
    }
}

/// Use the original UTF-16 offsets, without routing private searches through
/// macOS Find or modifying its shared pasteboard. Only one page is laid out.
struct SearchPassageText: NSViewRepresentable {
    let page: ArraySlice<InteractionRecord>
    let inConversation: Bool
    let focus: Int
    let match: NSRange?
    let jump: Int
    var identifier = "search-message-body"

    final class Coordinator {
        var offsets: [Int: NSRange] = [:]
        var highlighted: NSRange?
        var target: NSRange?
        var lastJump = -1
        var version = 0
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.drawsBackground = false
        // Use one layout system from the start. TextKit's estimated positions
        // can otherwise land several lines above a deep match after wrapping.
        let view = NSTextView(usingTextLayoutManager: false)
        view.frame = NSRect(origin: .zero, size: scroll.contentSize)
        view.isVerticallyResizable = true
        view.isHorizontallyResizable = false
        view.minSize = .zero
        view.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        view.autoresizingMask = .width
        view.textContainer?.containerSize = NSSize(width: scroll.contentSize.width, height: CGFloat.greatestFiniteMagnitude)
        view.textContainer?.widthTracksTextView = true
        scroll.documentView = view
        view.isEditable = false
        view.isSelectable = true
        view.allowsUndo = false
        view.isAutomaticDataDetectionEnabled = false
        view.isAutomaticLinkDetectionEnabled = false
        view.isContinuousSpellCheckingEnabled = false
        view.usesFindBar = false
        view.backgroundColor = NSColor(WorkbenchTheme.panel)
        view.textContainerInset = NSSize(width: 9, height: 9)
        view.setAccessibilityIdentifier(identifier)
        let text = NSMutableAttributedString()
        let heading: [NSAttributedString.Key: Any] = [
            .font: NSFont.boldSystemFont(ofSize: NSFont.smallSystemFontSize),
            .foregroundColor: NSColor(WorkbenchTheme.muted)
        ]
        let body: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: NSFont.systemFontSize),
            .foregroundColor: NSColor(WorkbenchTheme.ink)
        ]
        for index in page.indices {
            let record = page[index]
            if inConversation {
                let date = record.timestamp?.formatted(date: .abbreviated, time: .shortened) ?? "Undated"
                let review = LibraryQuery.isReviewHistory(record.text) ? " · Review history" : ""
                let title = "\(index+1) · \(record.role.capitalized)\(review) · \(date)\n"
                text.append(NSAttributedString(string: title, attributes: heading))
            }
            context.coordinator.offsets[index] = NSRange(location: text.length, length: record.text.utf16.count)
            text.append(NSAttributedString(string: record.text, attributes: body))
            if index + 1 < page.endIndex { text.append(NSAttributedString(string: "\n\n", attributes: body)) }
        }
        view.textStorage?.setAttributedString(text)
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        let coordinator = context.coordinator
        guard let view = scroll.documentView as? NSTextView, let storage = view.textStorage,
              let offset = coordinator.offsets[focus] else { return }
        let highlight = match.flatMap { range -> NSRange? in
            guard range.location >= 0, range.length > 0, NSMaxRange(range) <= offset.length else { return nil }
            return NSRange(location: offset.location + range.location, length: range.length)
        }
        let target = highlight ?? NSRange(location: offset.location, length: 0)
        guard target != coordinator.target || jump != coordinator.lastJump else { return }
        coordinator.target = target
        coordinator.lastJump = jump
        if let prior = coordinator.highlighted {
            storage.removeAttribute(.backgroundColor, range: prior)
        }
        if let highlight {
            storage.addAttribute(.backgroundColor, value: NSColor.systemYellow.withAlphaComponent(0.55), range: highlight)
        }
        coordinator.highlighted = highlight
        coordinator.version &+= 1
        let revision = coordinator.version
        DispatchQueue.main.async { [weak view, weak coordinator] in
            guard coordinator?.version == revision, let view, let scroll = view.enclosingScrollView else { return }
            scroll.layoutSubtreeIfNeeded()
            guard let layout = view.layoutManager, let container = view.textContainer else { return }
            let span = NSRange(location: 0, length: NSMaxRange(target))
            layout.ensureLayout(forCharacterRange: span)
            if target.length == 0 { view.scrollRangeToVisible(target); return }
            let glyphs = layout.glyphRange(forCharacterRange: target, actualCharacterRange: nil)
            let rect = layout.boundingRect(forGlyphRange: glyphs, in: container)
            let height = scroll.contentView.bounds.height
            let y = view.textContainerOrigin.y + (rect.height > height ? rect.minY : rect.midY - height / 2)
            scroll.contentView.scroll(to: NSPoint(x: 0, y: max(0, min(y, view.bounds.height - height))))
            scroll.reflectScrolledClipView(scroll.contentView)
        }
    }

    static func dismantleNSView(_ scroll: NSScrollView, coordinator: Coordinator) {
        coordinator.version &+= 1
        coordinator.offsets.removeAll()
        (scroll.documentView as? NSTextView)?.textStorage?.setAttributedString(NSAttributedString(string: ""))
    }
}
