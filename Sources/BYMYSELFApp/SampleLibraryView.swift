import BYMYSELFCore
import SwiftUI

struct SampleLibraryView: View {
    let exitLabel: String
    let close: () -> Void
    @State private var selectedRecord: String?
    @State private var search = ""

    var body: some View {
        VStack(spacing: 14) {
            HStack(alignment: .top, spacing: 20) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Community garden").font(WorkbenchTheme.mono(24, bold: true))
                    Text("Search these fictional conversations for “watering” to find the agreed schedule.")
                        .foregroundStyle(WorkbenchTheme.muted)
                }
                Spacer()
                Button(exitLabel, action: close)
                    .buttonStyle(WorkbenchButtonStyle())
                    .keyboardShortcut(.cancelAction)
            }
            .padding(16)
            .workbenchPanel()
            LibraryBrowser(contents: Self.example, selectedRecord: $selectedRecord, search: $search)
                .workbenchPanel()
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 20)
    }

    // These examples exist only in the read-only browser; no DatasetModel or storage is attached.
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
        return VaultContents(records: records)
    }()
}
