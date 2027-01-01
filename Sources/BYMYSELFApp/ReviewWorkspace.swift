import BYMYSELFCore
import Foundation
import SwiftUI

/// The signed review build exposes a separate in-memory workspace. The
/// normal app does not run checks or write reports on startup.
enum ReviewMode {
    static let enabled = Bundle.main.object(forInfoDictionaryKey: "BYMYSELFReadOnly") as? Bool == true
    static let localRunner = enabled && CommandLine.arguments.dropFirst() == ["--review-counts"]
}

struct ReviewWorkspace: View {
    let contents: VaultContents
    @State private var report: WorkspaceCheck.Report?
    @State private var issue = false
    @State private var reported = false
    @State private var showingRecords = false
    @State private var selectedRecord: String?
    @State private var query = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Vault check").font(WorkbenchTheme.mono(22, bold: true))
                Spacer()
                Button(showingRecords ? "Back to checks" : "Browse interactions") {
                    showingRecords.toggle()
                }.buttonStyle(WorkbenchButtonStyle())
            }
            if showingRecords {
                LibraryBrowser(contents: contents, selectedRecord: $selectedRecord, search: $query)
                    .workbenchPanel()
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        Text("Your original vault stays closed for writing. Checks use temporary copies of project choices. No messages, filenames, project names, or prompts appear in the report.")
                        if let report {
                            if report.unfiled > 0 {
                                Text("Start in Dataset").font(WorkbenchTheme.mono(16, bold: true))
                                Text("Search for a phrase you remember. Try role:user to see only your own messages, or topic:Unclassified to review messages with no assigned topic. The regular app lets you start a project from the matches.")
                            }
                            Text(verbatim: report.text).font(WorkbenchTheme.mono(13, bold: false))
                                .lineSpacing(8).textSelection(.enabled)
                            if report.invalidCitations > 0 {
                                Text("A source could not be verified. Check your original messages before relying on a summary.")
                                    .foregroundStyle(WorkbenchTheme.error)
                            }
                            if ReviewMode.localRunner {
                                Text("The local test can receive these numbers. Your text and passphrase stay in the app.")
                                    .font(.callout)
                                Button(reported ? "Counts returned" : "Return counts to local test") {
                                    guard !reported, let bytes = try? JSONEncoder().encode(report) else { return }
                                    FileHandle.standardOutput.write(bytes + Data([10]))
                                    reported = true
                                }.buttonStyle(WorkbenchButtonStyle(prominent: true)).disabled(reported)
                            }
                        } else if issue {
                            Text("The checks could not finish. No changes were made.").foregroundStyle(WorkbenchTheme.error)
                        } else {
                            ProgressView("Checking this snapshot locally…")
                        }
                    }.padding(20).frame(maxWidth: .infinity, alignment: .leading)
                }.workbenchPanel()
            }
        }.padding(20)
        .task {
            let snapshot = contents
            let worker = Task.detached(priority: .userInitiated) { try WorkspaceCheck.run(snapshot) }
            do {
                let measured = try await withTaskCancellationHandler {
                    try await worker.value
                } onCancel: { worker.cancel() }
                try Task.checkCancellation()
                report = measured
            } catch {
                if !Task.isCancelled { issue = true }
            }
        }
    }
}
