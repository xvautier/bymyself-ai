import BYMYSELFCore
import SwiftUI

struct SampleLibraryView: View {
    let exitLabel: String
    let close: () -> Void
    @State private var selectedRecord: String?
    @State private var search = ""
    @State private var showingBrief = false

    var body: some View {
        VStack(spacing: 14) {
            HStack(alignment: .top, spacing: 20) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(Self.project.name).font(WorkbenchTheme.mono(24, bold: true))
                    Text(showingBrief ? "Follow a source to check the watering schedule in these fictional conversations."
                         : "Search these fictional conversations for “watering” to find the agreed schedule.")
                        .foregroundStyle(WorkbenchTheme.muted)
                }
                Spacer()
                Button(showingBrief ? "Show Records" : "Build Brief") { showingBrief.toggle() }
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
                Button(exitLabel, action: close)
                    .buttonStyle(WorkbenchButtonStyle())
                    .keyboardShortcut(.cancelAction)
            }
            .padding(16)
            .workbenchPanel()
            Group {
                if showingBrief {
                    ProjectBriefView(project: Self.project, contents: Self.example, cancel: { showingBrief = false })
                } else {
                    LibraryBrowser(contents: Self.example, selectedRecord: $selectedRecord, search: $search)
                }
            }
            .workbenchPanel()
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 20)
    }

    // These examples exist only in the read-only browser; no DatasetModel or storage is attached.
    private static let project = LocalProject(
        name: "Community garden", description: "Watering schedule, tool shed inventory and seed swap signup"
    )

    private static let example: VaultContents = {
        let sourceID = UUID()
        let conversations: [(title: String, messages: [String])] = [
            ("Tool shed inventory", [
                "What should we check before the work day?",
                "Count the spades, gloves and hand forks. Add missing items to the tool shed inventory."
            ]),
            ("Seed swap signup", [
                "What do we need on the seed swap signup sheet?",
                "Leave columns for the variety, the quantity offered and any growing notes."
            ]),
            ("Watering plan", [
                "Which mornings should the volunteers water the community garden?",
                "The watering schedule is Monday and Thursday mornings, before the garden opens.",
                "What should we do after rain?",
                "Check the soil first. If it is still damp, skip that visit and leave a note for the next volunteer."
            ])
        ]
        var records: [InteractionRecord] = []
        for conversation in conversations {
            for (position, message) in conversation.messages.enumerated() {
                let index = records.count
                records.append(InteractionRecord(
                    id: "example-\(index)", sourceID: sourceID, sourceName: "Garden notebook",
                    relativePath: conversation.title, role: position.isMultiple(of: 2) ? "user" : "assistant",
                    text: message, timestamp: Date(timeIntervalSince1970: 1_780_000_000 + Double(index) * 60)
                ))
            }
        }
        var contents = VaultContents(records: records, projects: [project])
        for record in records {
            ProjectEvidence.setDecision(true, projectID: project.id, record: record, in: &contents)
        }
        return contents
    }()
}
