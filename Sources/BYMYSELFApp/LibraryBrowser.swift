import BYMYSELFCore
import SwiftUI

struct LibraryBrowser: View {
    let contents: VaultContents
    var sourceID: UUID? = nil
    @Binding var selectedRecord: String?
    @Binding var search: String
    var canEditProjects = false
    var addToProject: ((InteractionRecord, LocalProject) -> Void)? = nil
    @State private var conversation: InteractionRecord?
    @FocusState private var searchFocused: Bool

    var body: some View {
        let matches = contents.searchRecords(search, sourceID: sourceID)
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
                if let labels = contents.recordTags?[record.id], !labels.isEmpty {
                    Label(labels.joined(separator: ", "), systemImage: "tag")
                        .font(.callout.weight(.medium))
                        .foregroundStyle(WorkbenchTheme.blue)
                        .textSelection(.enabled)
                        .accessibilityLabel("Tags: " + labels.joined(separator: ", "))
                }
                Button("Open conversation", systemImage: "text.bubble") { conversation = record }
                    .buttonStyle(WorkbenchButtonStyle())
                if let addToProject, let projects = contents.projects, !projects.isEmpty {
                    let saved = ProjectEvidence.effectiveProjectIDs(for: record, in: contents)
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
