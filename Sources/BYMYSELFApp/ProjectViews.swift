import BYMYSELFCore
import SwiftUI

struct ProjectsTab: View {
    @ObservedObject var model: DatasetModel
    let contents: VaultContents
    let matchRecords: () -> Void

    @State private var selectedProjectID: UUID?
    @State private var selectedRecordID: String?
    @State private var editor: ProjectEditor?
    @State private var confirmRemoval = false

    private var projects: [LocalProject] { contents.projects ?? [] }
    private var selectedProject: LocalProject? { projects.first { $0.id == selectedProjectID } }

    var body: some View {
        let assignments = ProjectEvidence.effectiveProjectAssignments(
            in: contents, inferredAssignments: model.localInferenceWorkingProjects
        )
        let projectCounts = counts(for: assignments)
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Projects").font(.title2.weight(.semibold))
                    Text("Match saved interactions to a short project description.")
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if !projects.isEmpty {
                    Button(contents.localInferenceEnabled == true ? "Match Records" : "Enable Local Inference",
                           systemImage: "tag", action: matchRecords)
                        .disabled(model.busy || contents.records.isEmpty || !model.hasPendingLocalInference(in: contents))
                }
                Button("New Project", systemImage: "plus") { editor = ProjectEditor() }
                    .buttonStyle(.borderedProminent)
                    .disabled(model.busy)
            }
            .padding(18)
            Divider()

            if projects.isEmpty {
                ContentUnavailableView(
                    "No projects yet", systemImage: "folder",
                    description: Text("Add a name and a few details about the work it covers.")
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                HSplitView {
                    List(projects, selection: $selectedProjectID) { project in
                        HStack {
                            Text(project.name).lineLimit(1)
                            Spacer()
                            Text(projectCounts[project.id, default: 0].formatted())
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                        .tag(project.id)
                    }
                    .listStyle(.sidebar)
                    .frame(minWidth: 180, idealWidth: 225)

                    if let selectedProject {
                        details(for: selectedProject, assignments: assignments)
                            .frame(minWidth: 390, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }

            if let message = model.failure ?? model.status {
                Divider()
                Text(message)
                    .font(.callout)
                    .foregroundStyle(model.failure == nil ? Color.secondary : Color.red)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
            }
        }
        .onChange(of: projects.map { $0.id }, initial: true) { _, ids in
            if let selectedProjectID, ids.contains(selectedProjectID) { return }
            selectedProjectID = ids.first
        }
        .onChange(of: selectedProjectID) { selectedRecordID = nil }
        .sheet(item: $editor) { draft in
            ProjectEditorSheet(model: model, draft: draft)
                .background { WindowProtection().frame(width: 0, height: 0) }
        }
        .confirmationDialog("Remove this project?", isPresented: $confirmRemoval) {
            Button("Remove Project", role: .destructive) {
                if let selectedProjectID { model.removeProject(selectedProjectID) }
            }
        } message: {
            Text("This removes the project and its record assignments.")
        }
    }

    private func counts(for assignments: [String: [UUID]]) -> [UUID: Int] {
        var conversations: [UUID: Set<String>] = [:]
        for record in contents.records {
            for project in assignments[record.id] ?? [] {
                conversations[project, default: []].insert(ProjectEvidence.conversationKey(for: record))
            }
        }
        return conversations.mapValues(\.count)
    }

    private func details(for project: LocalProject, assignments: [String: [UUID]]) -> some View {
        let records = contents.records.filter { assignments[$0.id]?.contains(project.id) == true }
        let conversations = Set(records.map { ProjectEvidence.conversationKey(for: $0) }).count
        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(project.name).font(.title2.weight(.semibold))
                    Spacer()
                    Button("Edit", systemImage: "pencil") { editor = ProjectEditor(project: project) }
                        .disabled(model.busy)
                    Button("Remove", systemImage: "trash") { confirmRemoval = true }
                        .disabled(model.busy)
                }
                Text(project.description)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                Text("\(conversations.formatted()) matched conversations · \(records.count.formatted()) records")
                    .font(.callout.weight(.semibold))
                    .padding(.top, 4)
            }
            .padding(18)
            Divider()

            if records.isEmpty {
                let pending = model.hasPendingLocalInference(in: contents)
                ContentUnavailableView(
                    "No matches yet", systemImage: "tag",
                    description: Text(pending ? "Use Match Records to apply this description." : "Try adding more specific terms to the project description.")
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                VSplitView {
                    List(records, selection: $selectedRecordID) { record in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(record.text).lineLimit(2)
                            Text(record.relativePath)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        .tag(record.id)
                    }
                    .frame(minHeight: 90)
                    if let record = records.first(where: { $0.id == selectedRecordID }) {
                        ScrollView {
                            Text(record.text)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .textSelection(.enabled)
                                .padding(18)
                        }
                        .frame(minHeight: 90)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

private struct ProjectEditor: Identifiable {
    let id = UUID()
    let projectID: UUID?
    var name: String
    var description: String

    init(project: LocalProject? = nil) {
        projectID = project?.id
        name = project?.name ?? ""
        description = project?.description ?? ""
    }
}

private struct ProjectEditorSheet: View {
    @ObservedObject var model: DatasetModel
    @State var draft: ProjectEditor
    @State private var error: String?
    @Environment(\.dismiss) private var dismiss
    @FocusState private var nameFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(draft.projectID == nil ? "New Project" : "Edit Project")
                .font(.title2.weight(.semibold))
            TextField("Project name", text: $draft.name)
                .textFieldStyle(.roundedBorder)
                .focused($nameFocused)
            Text("Short description").font(.callout.weight(.semibold))
            TextEditor(text: $draft.description)
                .font(.body)
                .frame(minHeight: 100)
                .border(Color(nsColor: .separatorColor))
                .accessibilityLabel("Short description")
            Text("Include the work, people, or terms you expect to find in matching records.")
                .font(.callout)
                .foregroundStyle(.secondary)
            if let error {
                Text(error).font(.callout).foregroundStyle(.red)
            }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }
                Button("Save Project") {
                    do {
                        try model.saveProject(id: draft.projectID, name: draft.name, description: draft.description)
                        dismiss()
                    } catch {
                        self.error = error.localizedDescription
                    }
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.defaultAction)
                .disabled(model.busy)
            }
        }
        .padding(22)
        .frame(width: 430)
        .onAppear { nameFocused = true }
    }
}

struct InferenceHistoryTab: View {
    @ObservedObject var model: DatasetModel
    let contents: VaultContents
    @State private var selectedEventID: UUID?

    private var events: [LocalInferenceEvent] {
        model.localInferenceWorkingHistory ?? contents.inferenceEvents ?? []
    }

    private var totalTokens: Int {
        events.reduce(0) { total, event in
            let (count, overflow) = total.addingReportingOverflow(max(event.inputTokens, 0))
            return overflow ? Int.max : count
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 5) {
                Text("Inference Log").font(.title2.weight(.semibold))
                Text("(events.count.formatted()) evaluations · (totalTokens.formatted()) input tokens")
                    .font(.headline.monospacedDigit())
                Text("Each entry records an evaluation by the built-in classifier. Input tokens count the terms it processed on this device.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            .padding(18)
            Divider()

            if events.isEmpty {
                ContentUnavailableView(
                    "No evaluations yet", systemImage: "list.bullet.rectangle",
                    description: Text("Run Local Inference to start the log.")
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                HSplitView {
                    List(events.reversed(), selection: $selectedEventID) { event in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(event.timestamp.formatted(date: .abbreviated, time: .standard))
                                .font(.callout.weight(.semibold))
                            Text("(event.inputTokens.formatted()) input tokens · (outcome(for: event))")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                        .tag(event.id)
                    }
                    .frame(minWidth: 240, idealWidth: 310)
                    if let event = events.first(where: { $0.id == selectedEventID }) {
                        details(for: event)
                            .frame(minWidth: 325, maxWidth: .infinity, maxHeight: .infinity)
                    } else {
                        ContentUnavailableView("Select an evaluation", systemImage: "text.alignleft")
                            .frame(minWidth: 325, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
    }

    private func outcome(for event: LocalInferenceEvent) -> String {
        let labels = event.tags + event.projectNames.map { "Project: " + $0 }
        return labels.isEmpty ? "Unclassified" : labels.joined(separator: " · ")
    }

    private func details(for event: LocalInferenceEvent) -> some View {
        let record = contents.records.first { $0.id == event.recordID }
        return ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("Evaluation details").font(.title3.weight(.semibold))
                LabeledContent("Time", value: event.timestamp.formatted(date: .abbreviated, time: .standard))
                LabeledContent("Input tokens", value: event.inputTokens.formatted())
                LabeledContent("Tags", value: event.tags.isEmpty ? "None" : event.tags.joined(separator: ", "))
                LabeledContent("Projects", value: event.projectNames.isEmpty ? "None" : event.projectNames.joined(separator: ", "))
                Divider()
                if let record {
                    Text(record.relativePath).font(.headline)
                    Text(record.text)
                } else {
                    Text("Evidence ID").font(.headline)
                    Text(event.recordID).foregroundStyle(.secondary)
                }
            }
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(18)
        }
    }
}
