import BYMYSELFCore
import SwiftUI

struct LibraryBrowser: View {
    let contents: VaultContents
    var sourceID: UUID? = nil
    @Binding var selectedRecord: String?
    @Binding var search: String
    var canEditProjects = false
    var addToProject: ((InteractionRecord, LocalProject) -> Void)? = nil
    var newProject: ((InteractionRecord) -> Void)? = nil
    var openOnHome: ((UUID) -> Void)? = nil
    var editTopics: ((InteractionRecord, [String]?) -> Void)? = nil
    var temporaryTopics = false
    @State private var editingTopics: InteractionRecord?
    @State private var correctionsOnly = false
    @State private var conversation: InteractionRecord?
    @FocusState private var searchFocused: Bool

    var body: some View {
        let hasCorrections = contents.manualTopics?.isEmpty == false
        let records = contents.searchRecords(search, sourceID: sourceID)
        let matches = correctionsOnly && hasCorrections
            ? records.filter { contents.manualTopics?[$0.id] != nil } : records
        let current = matches.first { $0.id == selectedRecord } ?? matches.first
        // Keep the highlighted row and detail in sync as a search narrows.
        let selection = Binding<String?>(get: { current?.id }, set: { selectedRecord = $0 })
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(WorkbenchTheme.muted)
                    .accessibilityHidden(true)
                TextField("Search messages, sources or tags", text: $search)
                    .textFieldStyle(.plain)
                    .focused($searchFocused)
                    .accessibilityIdentifier("library-search")
                if hasCorrections {
                    Toggle("My corrections", isOn: $correctionsOnly)
                        .toggleStyle(.button)
                        .fixedSize()
                        .help("Show only messages with topics you set")
                        .accessibilityIdentifier("filter-topic-corrections")
                }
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
            }
            .workbenchField()
            .padding(12)
            Divider()
            if matches.isEmpty {
                WorkbenchEmpty(title: search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                ? "No messages in this source" : "No matching messages",
                               message: sourceID == nil ? "Try another word or clear your search."
                                    : "Try another word or select All Interactions to search every source.",
                               symbol: "magnifyingglass")
            } else {
                HSplitView {
                    VStack(alignment: .leading, spacing: 0) {
                        Text("\(matches.count.formatted()) \(matches.count == 1 ? "message" : "messages")")
                            .font(WorkbenchTheme.mono(12, bold: true))
                            .foregroundStyle(WorkbenchTheme.muted)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                        List(matches, selection: selection) { record in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(record.text).lineLimit(2)
                                Text("\(record.role.capitalized) · \(record.sourceName)")
                                    .font(WorkbenchTheme.mono(11))
                                    .lineLimit(1)
                            }
                            .padding(.vertical, 4)
                            .tag(record.id)
                        }
                        .listStyle(.plain)
                        .scrollContentBackground(.hidden)
                        .accessibilityLabel("Search results")
                    }
                    .frame(minWidth: 185, idealWidth: 250, maxWidth: 330)
                    if let current {
                        recordDetail(current)
                            .id(current.id)
                            .frame(minWidth: 260, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
        .onChange(of: hasCorrections) { _, present in
            if !present { correctionsOnly = false }
        }
        .sheet(item: $editingTopics) { record in
            if let editTopics {
                TopicEditor(record: record, contents: contents, temporary: temporaryTopics, save: editTopics)
            }
        }
        .sheet(item: $conversation) { record in
            ConversationView(contents: contents, record: record, highlightMatch: true)
        }
    }

    private func recordDetail(_ record: InteractionRecord) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(record.role.capitalized).font(WorkbenchTheme.mono(19, bold: true))
                Text(record.sourceName).font(.headline)
                if !record.relativePath.isEmpty {
                    Text(record.relativePath).font(.callout).foregroundStyle(WorkbenchTheme.muted)
                        .textSelection(.enabled)
                }
                if let date = record.timestamp {
                    Text(date.formatted()).font(.callout).foregroundStyle(WorkbenchTheme.muted)
                }
                if let labels = contents.topics(for: record) {
                    let manual = contents.manualTopics?[record.id] != nil
                    let title = manual ? "Your topics" : "Model topics"
                    let list = labels.isEmpty ? "Unclassified" : labels.joined(separator: ", ")
                    Label(title + " · " + list, systemImage: manual ? "checkmark.seal" : "tag")
                        .font(.callout.weight(.medium))
                        .foregroundStyle(WorkbenchTheme.blue)
                        .textSelection(.enabled)
                        .accessibilityIdentifier("record-topics")
                }
                if editTopics != nil {
                    Button("Edit topics…", systemImage: "tag") { editingTopics = record }
                        .buttonStyle(WorkbenchButtonStyle())
                        .disabled(!canEditProjects)
                        .help("Correct the topics on this one message or restore the model result")
                        .accessibilityIdentifier("edit-topics")
                }
                Button("Open conversation", systemImage: "text.bubble") { conversation = record }
                    .buttonStyle(WorkbenchButtonStyle())
                if let newProject {
                    Button("New project from chat…", systemImage: "folder.badge.plus") { newProject(record) }
                        .buttonStyle(WorkbenchButtonStyle())
                        .disabled(!canEditProjects)
                        .accessibilityIdentifier("new-record-project")
                        .help("Create a project with this whole conversation")
                }
                if let addToProject, let projects = contents.projects, !projects.isEmpty {
                    let saved = ProjectEvidence.effectiveProjectIDs(for: record, in: contents)
                    if let openOnHome, !saved.isEmpty {
                        let members = projects.filter { saved.contains($0.id) }
                        if members.count == 1, let member = members.first {
                            Button {
                                openOnHome(member.id)
                            } label: {
                                Label("Open \(member.name) on Home", systemImage: "house")
                                    .lineLimit(2)
                                    .multilineTextAlignment(.leading)
                            }
                            .buttonStyle(.plain).foregroundStyle(WorkbenchTheme.blue)
                            .disabled(!canEditProjects)
                        } else {
                            Menu("Open on Home") {
                                ForEach(members) { project in
                                    Button(project.name) { openOnHome(project.id) }
                                }
                            }
                            .disabled(!canEditProjects)
                        }
                    }
                    Menu("Add to project…") {
                        ForEach(projects) { project in
                            if saved.contains(project.id) {
                                Label("\(project.name) (already added)", systemImage: "checkmark")
                            } else {
                                Button(project.name) { addToProject(record, project) }
                            }
                        }
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                    .disabled(!canEditProjects)
                    .help("Add this whole conversation to an existing project")
                }
                Divider()
                Text(record.text).textSelection(.enabled)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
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
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(thread) { message in
                            let isMatch = highlightMatch && message.id == record.id
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(message.role.capitalized).font(WorkbenchTheme.mono(13, bold: true))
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
        .padding(18)
        .frame(minWidth: 540, idealWidth: 620, minHeight: 350, idealHeight: 470)
        .background(WorkbenchTheme.paper)
        .background { WindowProtection().frame(width: 0, height: 0) }
    }
}
