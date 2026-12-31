import BYMYSELFCore
import SwiftUI

struct SampleLibraryView: View {
    let exitLabel: String
    let close: () -> Void
    @State private var selectedRecord: String?
    @State private var search = ""
    @State private var showingBrief = false
    @State private var showingDiscovery = false

    var body: some View {
        VStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text(Self.project.name).font(WorkbenchTheme.mono(24, bold: true))
                    Spacer()
                    Button(exitLabel, action: close)
                        .buttonStyle(WorkbenchButtonStyle())
                        .keyboardShortcut(.cancelAction)
                }
                HStack(spacing: 12) {
                    Text(showingBrief ? "Open the decision timeline to see why the garden volunteers changed watering days."
                         : "Search these fictional conversations for “watering” or build a brief to find the latest schedule.")
                        .foregroundStyle(WorkbenchTheme.muted)
                    Spacer()
                    Button("Discover across projects") { showingDiscovery = true }
                        .buttonStyle(WorkbenchButtonStyle())
                        .fixedSize()
                    Button(showingBrief ? "Show Records" : "Build Brief") { showingBrief.toggle() }
                        .buttonStyle(WorkbenchButtonStyle(prominent: true))
                        .fixedSize()
                }
            }
            .padding(16)
            .workbenchPanel()
            Group {
                if showingBrief {
                    ProjectBriefView(project: Self.project, contents: Self.example, model: nil, cancel: { showingBrief = false })
                } else {
                    LibraryBrowser(contents: Self.example, selectedRecord: $selectedRecord, search: $search)
                }
            }
            .workbenchPanel()
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 20)
        .sheet(isPresented: $showingDiscovery) {
            ProjectDiscoveryView(contents: ProjectDiscovery.sample())
        }
    }

    // These examples exist only in the read-only browser; no DatasetModel or storage is attached.
    private static let project = LocalProject(
        name: "Community garden", description: "Watering schedule, tool shed inventory and seed swap signup"
    )

    private static let example: VaultContents = {
        let sourceID = UUID()
        let conversations: [(title: String, day: Int?, messages: [String])] = [
            ("Tool shed inventory", nil, [
                "Please check the tool shed inventory before the work day.",
                "Count the spades, gloves and hand forks. Add missing items to the tool shed inventory."
            ]),
            ("Seed swap signup", 0, [
                "What do we need on the seed swap signup sheet?",
                "Leave columns for the variety, the quantity offered and any growing notes."
            ]),
            ("Watering plan", 1, [
                "Which mornings should the volunteers water the community garden?",
                "I suggest Tuesday and Friday mornings, before the garden opens.",
                "We decided to water the garden on Tuesday and Friday mornings."
            ]),
            ("Volunteer rota", 3, [
                "We decided to water the garden on Tuesday and Friday mornings.",
                "We should check when the gate opens before printing the rota."
            ]),
            ("Watering plan", 7, [
                "We switched the watering schedule to Monday and Thursday mornings because the gate is locked on Tuesdays.",
                "Set watering shifts for Monday and Thursday mornings. Check the soil first and skip the shift after heavy rain.",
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
                    text: message, timestamp: conversation.day.map {
                        Date(timeIntervalSince1970: 1_780_000_000 + Double($0 * 86_400 + position * 60))
                    }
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
