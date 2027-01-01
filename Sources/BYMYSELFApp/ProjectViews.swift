import BYMYSELFCore
import Combine
import SwiftUI

struct ProjectsTab: View {
    @ObservedObject var model: DatasetModel
    let contents: VaultContents
    @ObservedObject var matches: ProjectMatchSession

    @Binding var selectedProjectID: UUID?
    @Binding var requestedBrief: UUID?
    let openOnHome: (UUID) -> Void
    @State private var editor: ProjectEditor?
    @State private var conversation: InteractionRecord?
    @State private var confirmRemoval = false
    @State private var showingAll = false
    @State private var showingBrief = false
    @State private var showingDiscovery = false
    @State private var page = 0
    @State private var query = ""
    @State private var evidenceError: String?

    private var projects: [LocalProject] { contents.projects ?? [] }
    private var selectedProject: LocalProject? { projects.first { $0.id == selectedProjectID } }

    var body: some View {
        if matches.presented && (requestedBrief == nil || matches.busy) {
            ProjectMatchView(session: matches, contents: contents, log: model.activity,
                             model: model, blocked: model.busy)
        } else {
            projectList
        }
    }

    private var projectList: some View {
        VStack(spacing: 14) {
            HStack {
                Text("Projects").font(WorkbenchTheme.mono(25, bold: true)).lineLimit(1).minimumScaleFactor(0.8)
                Spacer()
                if let selectedProject {
                    Button("Find related chats") {
                        if matches.project?.id != selectedProject.id {
                            matches.configure(selectedProject, in: contents)
                        }
                        matches.presented = true
                    }
                    .buttonStyle(WorkbenchButtonStyle())
                    .disabled(model.busy)
                    .accessibilityIdentifier("project-find-related")
                    .help("Find related chats for the selected project on this Mac")
                }
                Button("Discover across projects", systemImage: "square.grid.2x2") { showingDiscovery = true }
                    .buttonStyle(WorkbenchButtonStyle())
                    .disabled(model.busy)
                Button("New Project", systemImage: "plus") { editor = ProjectEditor(revision: model.continuity.revision) }
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
                    .disabled(model.busy)
            }
            .padding(16)
            .workbenchPanel()

            if projects.isEmpty {
                WorkbenchEmpty(title: "No projects yet", message: "Choose New Project or open a message in Dataset to start with its conversation.",
                               symbol: "folder")
                    .workbenchPanel()
            } else {
                HSplitView {
                    List(projects, selection: $selectedProjectID) { project in
                        Text(project.name).lineLimit(1).tag(project.id)
                    }
                    .font(WorkbenchTheme.mono(13, bold: true))
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                    .frame(minWidth: 170, idealWidth: 205, maxWidth: 240)
                    if let selectedProject { details(for: selectedProject) }
                }
                .workbenchPanel()
            }

            if let message = evidenceError ?? model.failure ?? model.status {
                Text(message)
                    .font(.callout)
                    .foregroundStyle(evidenceError == nil && model.failure == nil ? WorkbenchTheme.muted : WorkbenchTheme.error)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .onAppear {
            if requestedBrief != nil { matches.presented = false }
            if requestedBrief != nil, requestedBrief == selectedProjectID, selectedProject != nil {
                showingBrief = true
            }
            requestedBrief = nil
        }
        .onChange(of: projects.map(\.id), initial: true) { _, ids in
            if let selectedProjectID, ids.contains(selectedProjectID) { return }
            selectedProjectID = ids.first
        }
        .onChange(of: selectedProjectID) {
            showingAll = false
            showingBrief = false
            query = ""
            page = 0
            evidenceError = nil
        }
        // Edits and locks invalidate any view of saved evidence. Cache saves do not.
        .onReceive(model.$briefRevision.dropFirst()) { _ in
            showingBrief = false
            showingDiscovery = false
        }
        .sheet(isPresented: $showingDiscovery) { ProjectDiscoveryView(contents: contents) }
        .onChange(of: query) { page = 0 }
        .onChange(of: showingAll) { page = 0 }
        .onChange(of: model.contents == nil) { _, locked in
            if locked {
                editor = nil
                conversation = nil
            }
        }
        .sheet(item: $editor) { draft in
            ProjectEditorSheet(model: model, draft: draft) { selectedProjectID = $0 }
                .background { WindowProtection().frame(width: 0, height: 0) }
        }
        .sheet(item: $conversation) { record in
            ConversationView(contents: contents, record: record)
        }
        .confirmationDialog("Remove this project?", isPresented: $confirmRemoval) {
            Button("Remove Project", role: .destructive) {
                if let selectedProjectID { model.removeProject(selectedProjectID) }
            }
        } message: {
            Text("This removes the project and its conversation links.")
        }
    }

    private func details(for project: LocalProject) -> some View {
        let snapshot = ProjectEvidence.snapshot(project: project, in: contents, page: page,
                                                showingAll: showingAll, query: query, includeMatchReasons: false)
        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text(project.name).font(WorkbenchTheme.mono(19, bold: true))
                        .lineLimit(1)
                    Spacer()
                    Button(showingBrief ? "Show Records" : "Build Brief") { showingBrief.toggle() }
                        .buttonStyle(WorkbenchButtonStyle(prominent: true))
                        .disabled(!showingBrief && (model.busy || snapshot.totalMatches == 0))
                        .help(showingBrief ? "Return to conversations" : "Find and cite passages from all conversations saved to this project")
                    Button("Edit", systemImage: "pencil") {
                        editor = ProjectEditor(revision: model.continuity.revision, project: project)
                    }
                        .disabled(model.busy)
                    Button("Remove", systemImage: "trash") { confirmRemoval = true }
                        .disabled(model.busy)
                }
                .buttonStyle(WorkbenchButtonStyle())
                HStack {
                    Text(verbatim: project.description)
                        .lineLimit(showingBrief ? 2 : nil)
                        .foregroundStyle(WorkbenchTheme.muted)
                        .textSelection(.enabled)
                    if !showingBrief && snapshot.totalMatches > 0 {
                        Spacer()
                        Button("Open on Home", systemImage: "house") { openOnHome(project.id) }
                            .buttonStyle(WorkbenchButtonStyle())
                            .fixedSize()
                            .disabled(model.busy)
                    }
                }
                if !showingBrief {
                    HStack(spacing: 8) {
                        Button("Saved (\(snapshot.totalMatches.formatted()))") { showingAll = false }
                            .buttonStyle(WorkbenchButtonStyle(prominent: !showingAll))
                        Button("All Conversations") { showingAll = true }
                            .buttonStyle(WorkbenchButtonStyle(prominent: showingAll))
                        TextField("Search conversations", text: $query)
                            .textFieldStyle(.plain)
                            .workbenchField()
                            .frame(minWidth: 110, maxWidth: 235)
                    }
                }
            }
            .padding(14)
            Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)

            if showingBrief {
                ProjectBriefView(project: project, contents: contents, model: model, activity: model.activity, cancel: { showingBrief = false })
                    .id(project.id)
            } else if snapshot.rows.isEmpty {
                WorkbenchEmpty(
                    title: query.isEmpty && !showingAll ? "No saved conversations" : "No conversations found",
                    message: query.isEmpty && !showingAll ? "Choose Find related chats for local suggestions or All Conversations to add chats yourself." : nil,
                    symbol: "text.bubble"
                )
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(snapshot.rows, id: \.recordIndex) { row in
                            evidenceRow(row, project: project)
                            Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
                        }
                    }
                }
                if snapshot.totalPages > 1 {
                    HStack {
                        Button("Previous") { page = snapshot.page - 1 }.disabled(snapshot.page == 0)
                        Text("\(snapshot.page + 1) of \(snapshot.totalPages)")
                            .font(WorkbenchTheme.mono(12))
                        Button("Next") { page = snapshot.page + 1 }.disabled(snapshot.page + 1 >= snapshot.totalPages)
                        Spacer()
                    }
                    .buttonStyle(WorkbenchButtonStyle())
                    .padding(10)
                }
            }
        }
        .frame(minWidth: 450, maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func evidenceRow(_ row: ProjectEvidence.Row, project: LocalProject) -> some View {
        let record = contents.records[row.recordIndex]
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                Text(row.title).font(WorkbenchTheme.mono(12, bold: true)).lineLimit(1)
                Text("\(row.source) · \(row.messageCount.formatted()) \(row.messageCount == 1 ? "message" : "messages")")
                    .font(WorkbenchTheme.mono(11))
                    .foregroundStyle(WorkbenchTheme.muted)
                    .lineLimit(1)
                Text(row.preview).font(.callout).lineLimit(2)
            }
            Spacer(minLength: 0)
            Button("Read") { conversation = record }
            Button(row.matched ? "Remove" : "Add") {
                evidenceError = nil
                model.setProjectEvidence(!row.matched, projectID: project.id, recordIndex: row.recordIndex, record: record) {
                    evidenceError = $0
                }
            }
            .disabled(model.busy)
        }
        .buttonStyle(WorkbenchButtonStyle())
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

}

struct ProjectEditor: Identifiable {
    let id = UUID()
    let projectID: UUID?
    let revision: Int
    let record: InteractionRecord?
    let messageCount: Int
    var name: String
    var description: String

    init(revision: Int, project: LocalProject? = nil, record: InteractionRecord? = nil, messageCount: Int = 0) {
        self.revision = revision
        self.record = record
        self.messageCount = messageCount
        projectID = project?.id
        name = project?.name ?? ""
        description = project?.description ?? ""
    }
}

struct ProjectEditorSheet: View {
    @ObservedObject var model: DatasetModel
    @State var draft: ProjectEditor
    let onSaved: (UUID) -> Void
    @State private var error: String?
    @State private var saving = false
    @Environment(\.dismiss) private var dismiss
    @FocusState private var nameFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(draft.record != nil ? "New project from this chat" : draft.projectID == nil ? "New Project" : "Edit Project")
                .font(WorkbenchTheme.mono(20, bold: true))
            if let record = draft.record {
                Text(verbatim: [record.sourceName, record.relativePath].filter { !$0.isEmpty }.joined(separator: " · "))
                    .lineLimit(2)
                    .truncationMode(.middle)
                Text("Include the whole conversation (\(draft.messageCount.formatted()) \(draft.messageCount == 1 ? "message" : "messages")). You can remove it later in Projects.")
                    .font(.callout)
                    .foregroundStyle(WorkbenchTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            TextField("Project name", text: $draft.name)
                .textFieldStyle(.plain)
                .focused($nameFocused)
                .autocorrectionDisabled()
                .accessibilityIdentifier("project-editor-name")
                .workbenchField()
            Text("Short description (optional)").font(WorkbenchTheme.mono(12, bold: true))
            TextEditor(text: $draft.description)
                .font(.body)
                .frame(height: 80)
                .scrollContentBackground(.hidden)
                .autocorrectionDisabled()
                .workbenchField()
                .accessibilityLabel("Short description (optional)")
            if let error {
                Text(error).font(.callout).foregroundStyle(WorkbenchTheme.error)
            }
            HStack {
                if saving { ProgressView("Saving…").controlSize(.small) }
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }
                    .buttonStyle(WorkbenchButtonStyle())
                Button(draft.record == nil ? "Save Project" : "Create and open project") {
                    do {
                        self.error = nil
                        saving = true
                        try model.saveProject(id: draft.projectID, name: draft.name, description: draft.description,
                                              including: draft.record, revision: draft.revision) { id, issue in
                            saving = false
                            if let id {
                                dismiss()
                                onSaved(id)
                            } else {
                                self.error = issue
                            }
                        }
                    } catch {
                        saving = false
                        self.error = error.localizedDescription
                    }
                }
                .buttonStyle(WorkbenchButtonStyle(prominent: true))
                .keyboardShortcut(.defaultAction)
                .disabled(draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("project-editor-save")
            }
        }
        .padding(20)
        .frame(width: 430)
        .background(WorkbenchTheme.paper)
        .onAppear { nameFocused = true }
        .interactiveDismissDisabled(saving)
        .disabled(model.busy || saving)
    }
}
