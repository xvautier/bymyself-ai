import BYMYSELFCore
import SwiftUI

struct ProjectDiscoveryView: View {
    let contents: VaultContents
    @Environment(\.dismiss) private var dismiss
    @State private var scope: Scope?
    @State private var chosen = Set<UUID>()
    @State private var request: UUID?
    @State private var result: ProjectDiscovery.Result?
    @State private var failed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Discover across projects").font(WorkbenchTheme.mono(19, bold: true))
                Spacer()
                if result != nil {
                    Button("Change projects") { result = nil }
                }
                Button("Close") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            .buttonStyle(WorkbenchButtonStyle())
            if let result {
                DiscoveryResults(contents: contents, result: result)
            } else if failed {
                VStack(spacing: 12) {
                    Text("Couldn’t analyze the selected projects.")
                    Button("Review projects") { failed = false }
                        .buttonStyle(WorkbenchButtonStyle())
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if request != nil {
                VStack(spacing: 12) {
                    ProgressView("Comparing saved conversations on this device…")
                    Button("Cancel") { request = nil }.buttonStyle(WorkbenchButtonStyle())
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let scope {
                review(scope)
            } else {
                ProgressView("Counting saved conversations…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .padding(18)
        .frame(minWidth: 620, idealWidth: 760, minHeight: 380, idealHeight: 480)
        .foregroundStyle(WorkbenchTheme.ink)
        .background(WorkbenchTheme.paper)
        .background { WindowProtection().frame(width: 0, height: 0) }
        .task(id: request) {
            do {
                if let request {
                    let report = try await perform { [contents, chosen] in
                        try ProjectDiscovery.build(in: contents, projectIDs: chosen)
                    }
                    guard self.request == request else { return }
                    result = report
                    self.request = nil
                } else if scope == nil {
                    let review = try await perform { [contents] in try Scope(contents) }
                    chosen = review.eligible
                    scope = review
                }
            } catch {
                if !Task.isCancelled {
                    failed = true
                    request = nil
                }
            }
        }
        .onDisappear {
            request = nil
            result = nil
            scope = nil
            chosen = []
        }
    }

    private func perform<T: Sendable>(_ operation: @escaping @Sendable () throws -> T) async throws -> T {
        let task = Task.detached(priority: .userInitiated, operation: operation)
        let value = try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            task.cancel()
        }
        try Task.checkCancellation()
        return value
    }

    // Count each conversation once, including a thread that belongs to several projects.
    private struct Scope: Sendable {
        var counts = [UUID: Int]()
        var memberships = [[UUID]: Int]()
        var eligible: Set<UUID> { Set(counts.keys) }

        init(_ contents: VaultContents) throws {
            let assignments = ProjectEvidence.effectiveProjectAssignments(in: contents)
            var seen = Set<String>()
            for record in contents.records {
                try Task.checkCancellation()
                guard let ids = assignments[record.id],
                      seen.insert(ProjectEvidence.conversationKey(for: record)).inserted else { continue }
                for id in ids { counts[id, default: 0] += 1 }
                memberships[ids, default: 0] += 1
            }
        }

        func count(for selected: Set<UUID>) -> Int {
            memberships.reduce(0) { sum, item in
                sum + (selected.isDisjoint(with: item.key) ? 0 : item.value)
            }
        }
    }

    private func review(_ scope: Scope) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(scope.eligible.count < 2
                 ? "Save conversations to at least two projects before comparing them."
                 : "Choose at least two projects. Only their saved conversations will be analyzed, on this device.")
                .foregroundStyle(WorkbenchTheme.muted)
            if (contents.projects ?? []).isEmpty {
                ContentUnavailableView("No projects yet", systemImage: "folder",
                                       description: Text("Close this window and create your first project."))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List(contents.projects ?? []) { project in
                    let count = scope.counts[project.id, default: 0]
                    Toggle(isOn: selected(project.id)) {
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(project.name).font(WorkbenchTheme.mono(13, bold: true))
                                Text(project.description).lineLimit(2).font(.callout)
                                    .foregroundStyle(WorkbenchTheme.muted)
                            }
                            Spacer()
                            Text(conversationCount(count)).font(WorkbenchTheme.mono(11))
                        }
                    }
                    .toggleStyle(.checkbox)
                    .padding(.vertical, 5)
                    .disabled(count == 0)
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
                .workbenchPanel(shadow: false)
            }
            HStack {
                Button("Select all") { chosen = scope.eligible }.disabled(chosen == scope.eligible)
                Button("Clear") { chosen.removeAll() }.disabled(chosen.isEmpty)
                Spacer()
                Text(summary(chosen.count, scope.count(for: chosen))).font(WorkbenchTheme.mono(11))
                Button("Analyze") { request = UUID() }
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
                    .disabled(chosen.count < 2)
            }
            .buttonStyle(WorkbenchButtonStyle())
        }
    }

    private func selected(_ id: UUID) -> Binding<Bool> {
        Binding(get: { chosen.contains(id) }, set: { included in
            if included { chosen.insert(id) } else { chosen.remove(id) }
        })
    }
}

private struct DiscoveryResults: View {
    let contents: VaultContents
    let result: ProjectDiscovery.Result
    @State private var expertise = false
    @State private var selection: Int? = 0
    @State private var source: ProjectSource?
    @State private var unavailable = false

    var body: some View {
        let topics = expertise ? result.expertise : result.knowledge
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Picker("Discoveries", selection: $expertise) {
                    Text("Shared knowledge").tag(false)
                    Text("Expertise signals").tag(true)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
                Spacer()
                Text(summary(result.projectCount, result.conversationCount)).font(WorkbenchTheme.mono(11))
            }
            Text(expertise
                 ? "These first-person accounts suggest hands-on experience. Check the sources to understand the work."
                 : "These topics recur across projects. Open a source to read the surrounding conversation.")
                .font(.callout)
                .foregroundStyle(WorkbenchTheme.muted)
            if topics.isEmpty {
                ContentUnavailableView(
                    expertise ? "No recurring work found" : "No shared topics found",
                    systemImage: expertise ? "person.text.rectangle" : "square.grid.2x2",
                    description: Text(expertise
                        ? "Try projects with more first-person descriptions of work you did."
                        : "Choose other projects or add independent conversations about the same subject.")
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                HSplitView {
                    List(topics.indices, id: \.self, selection: $selection) { index in
                        let topic = topics[index]
                        VStack(alignment: .leading, spacing: 5) {
                            Text(topic.label).font(WorkbenchTheme.mono(13, bold: true))
                            Text(summary(topic.projectCount, topic.conversationCount)).font(WorkbenchTheme.mono(11))
                        }
                        .padding(.vertical, 6)
                        .tag(index)
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                    .frame(minWidth: 180, idealWidth: 215, maxWidth: 265)
                    let index = selection.flatMap { topics.indices.contains($0) ? $0 : nil } ?? 0
                    details(topics[index]).id(index)
                }
                .id(expertise)
                .workbenchPanel(shadow: false)
            }
        }
        .onChange(of: expertise) { selection = 0 }
        .sheet(item: $source) { source in
            ProjectSourceSheet(source: source, backLabel: "Back to discovery")
        }
        .onDisappear { source = nil }
        .alert("This passage is no longer available.", isPresented: $unavailable) {
            Button("Close", role: .cancel) {}
        }
    }

    private func details(_ topic: ProjectDiscovery.Topic) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(topic.label).font(WorkbenchTheme.mono(19, bold: true))
                ForEach(topic.sources.indices, id: \.self) { index in
                    let citation = topic.sources[index]
                    Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(citation.project.name).font(WorkbenchTheme.mono(13, bold: true))
                            Text(evidence(citation.kind)).foregroundStyle(WorkbenchTheme.blue)
                        }
                        Spacer()
                        Button("Source [\(index + 1)]") {
                            source = ProjectSource(citation, number: index + 1, in: contents)
                            unavailable = source == nil
                        }
                        .buttonStyle(WorkbenchButtonStyle())
                        .fixedSize()
                    }
                    Text(verbatim: citation.quote)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    let date = citation.timestamp?.formatted(date: .abbreviated, time: .shortened) ?? "Undated"
                    Text("\(citation.isReviewHistory ? "Review history" : citation.role.capitalized) · \(citation.sourceName) · \(date)")
                        .font(WorkbenchTheme.mono(11))
                        .foregroundStyle(WorkbenchTheme.muted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
        }
        .frame(minWidth: 310, maxWidth: .infinity)
    }

    private func evidence(_ kind: String) -> String {
        switch kind {
        case "practice": "Self-reported work"
        case "team": "Team activity"
        case "decision": "Decision"
        case "question": "Question"
        case "proposal": "Proposal"
        case "report": "Reported outcome"
        default: "Context"
        }
    }
}

private func conversationCount(_ count: Int) -> String {
    "\(count.formatted()) \(count == 1 ? "conversation" : "conversations")"
}

private func summary(_ projects: Int, _ conversations: Int) -> String {
    "\(projects.formatted()) \(projects == 1 ? "project" : "projects") · \(conversationCount(conversations))"
}
