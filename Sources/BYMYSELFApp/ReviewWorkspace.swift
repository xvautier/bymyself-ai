import BYMYSELFCore
import Foundation
import SwiftUI

/// The signed review build exposes a separate in-memory workspace. The
/// normal app does not run checks or write reports on startup.
enum ReviewMode {
    static let enabled = Bundle.main.object(forInfoDictionaryKey: "BYMYSELFReadOnly") as? Bool == true
    static let localRunner = enabled && CommandLine.arguments.dropFirst() == ["--review-counts"]
}

/// Covering the screen destroys the private view hierarchy. Keep navigation
/// and numeric checks with this unlock, so uncovering doesn't repeat the scan.
@MainActor
final class ReviewNavigation: ObservableObject {
    enum Section: String, CaseIterable {
        case overview = "Overview"
        case dataset = "Dataset"
        case home = "Ask & verify"
    }
    @Published var section = Section.overview
    @Published var report: WorkspaceCheck.Report?
    @Published var reported = false
    @Published var issue = false
    @Published var selectedRecord: String?
    @Published var query = ""
    @Published var attempt = UUID()

    func reset() {
        attempt = UUID()
        selectedRecord = nil
        query = ""
        section = .overview
        report = nil
        reported = false
        issue = false
    }

    func browse(_ text: String) {
        selectedRecord = nil
        query = text
        section = .dataset
    }

    func check(_ snapshot: VaultContents) async {
        guard report == nil, !issue else { return }
        let id = attempt
        let worker = Task.detached(priority: .userInitiated) { try WorkspaceCheck.run(snapshot) }
        do {
            let measured = try await withTaskCancellationHandler {
                try await worker.value
            } onCancel: {
                worker.cancel()
            }
            guard id == attempt, !Task.isCancelled else { return }
            report = measured
        } catch {
            if id == attempt && !Task.isCancelled { issue = true }
        }
    }
}

struct ReviewWorkspace: View {
    let contents: VaultContents
    @ObservedObject var nav: ReviewNavigation
    let session: ContinuitySession
    @State private var details = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Picker("Review view", selection: $nav.section) {
                    ForEach(ReviewNavigation.Section.allCases, id: \.self) { section in
                        Text(section.rawValue).tag(section)
                    }
                }
                .pickerStyle(.segmented).labelsHidden().fixedSize()
                Spacer()
                Text("\(ActivityCount.label(contents.records.count, "message")) · snapshot")
                    .font(.callout).foregroundStyle(WorkbenchTheme.muted)
            }
            switch nav.section {
            case .dataset:
                LibraryBrowser(contents: contents, selectedRecord: $nav.selectedRecord, search: $nav.query)
                    .workbenchPanel()
            case .home:
                ContinuityHome(session: session, contents: contents, busy: false, status: nil, failed: false,
                               save: nil, openBrief: nil, openRecords: { nav.section = .dataset }, openProjects: nil)
            case .overview:
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Review your snapshot").font(WorkbenchTheme.mono(22, bold: true))
                        Text("Search the original messages or ask about a project. Nothing is imported, saved or sent to a model.")
                            .foregroundStyle(WorkbenchTheme.muted)
                        if let report = nav.report {
                            summary(report)
                        } else if nav.issue {
                            Text("The checks couldn’t finish. You can still browse your messages.").foregroundStyle(WorkbenchTheme.error)
                            Button("Retry checks") { nav.issue = false; nav.attempt = UUID() }
                        } else {
                            ProgressView("Checking sources and citations…").padding(.vertical, 10)
                            Text("You can browse while the checks run.").font(.callout)
                        }
                    }
                    .buttonStyle(WorkbenchButtonStyle())
                    .padding(18).frame(maxWidth: .infinity, alignment: .leading)
                }.workbenchPanel()
            }
        }
        .padding(.horizontal, 18).padding(.vertical, 12)
        .task(id: nav.attempt) { await nav.check(contents) }
    }

    @ViewBuilder
    private func summary(_ r: WorkspaceCheck.Report) -> some View {
        Divider()
        Text("Find your messages").font(WorkbenchTheme.mono(15, bold: true))
        if r.userHistories > 0 {
            Text("Of \(r.senderMatches.formatted()) user records, \(r.userHistories.formatted()) contain review histories that can repeat earlier turns.")
                .fixedSize(horizontal: false, vertical: true)
        } else {
            Text("\(ActivityCount.label(r.senderMatches, "user message")) in this snapshot.")
        }
        HStack(spacing: 9) {
            Button(r.userHistories > 0 ? "User · hide histories (\(r.otherUserMessages.formatted()))" : "User messages") { nav.browse("role:user history:hide") }
                .disabled(r.otherUserMessages == 0)
            if r.wrappers > 0 {
                Button("Review histories (\(r.wrappers.formatted()))") { nav.browse("history:only") }
            }
            Button("Browse all") { nav.browse("") }
        }
        Divider()
        Text("Verify project decisions").font(WorkbenchTheme.mono(15, bold: true))
        Text("\(ActivityCount.label(r.conversations, "conversation")) · \(r.assigned.formatted()) linked to projects · \(r.unfiled.formatted()) available for review")
        if r.citations > 0 {
            Text("\((r.citations-r.invalidCitations).formatted()) of \(r.citations.formatted()) checked citations match the original text. Read the surrounding conversation to verify what was decided.")
                .fixedSize(horizontal: false, vertical: true).foregroundStyle(WorkbenchTheme.muted).font(.callout)
        }
        if r.invalidCitations > 0 {
            Text("A passage could not be verified. Check the original before relying on it.").foregroundStyle(WorkbenchTheme.error)
        }
        Button("Ask & verify", systemImage: "text.magnifyingglass") { nav.section = .home }
            .buttonStyle(WorkbenchButtonStyle(prominent: true)).disabled(r.messages == 0)
        Divider()
        Text("Classification history").font(WorkbenchTheme.mono(15, bold: true))
        Text("\(ActivityCount.label(r.builtInEvents+r.qwenEvents, "saved evaluation")) · \(r.qwenEvents.formatted()) from Qwen · \(r.pendingQwen.formatted()) still eligible")
        Text("A message can be checked several times. This snapshot shows existing topics only.")
            .font(.callout).foregroundStyle(WorkbenchTheme.muted)
        HStack {
            CurrentTopicsButton(contents: contents, browse: nav.browse)
            Button("Unclassified (\(r.unclassifiedMatches.formatted()))") { nav.browse("topic:Unclassified") }
                .disabled(r.unclassifiedMatches == 0)
            Button("Not evaluated (\(r.unevaluated.formatted()))") { nav.browse("topic:unevaluated") }
                .disabled(r.unevaluated == 0)
        }
        Divider()
        DisclosureGroup("All checks and timings", isExpanded: $details) {
            Text(verbatim: r.text).font(WorkbenchTheme.mono(12, bold: false)).lineSpacing(5)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8)
        }
        if ReviewMode.localRunner {
            Text("The local test can receive the counts and timings above. No messages, source names or prompts are included.").font(.callout)
            Button(nav.reported ? "Counts returned" : "Return counts to local test") {
                guard !nav.reported, let bytes = try? JSONEncoder().encode(r) else { return }
                FileHandle.standardOutput.write(bytes + Data([10]))
                nav.reported = true
            }.disabled(nav.reported)
        }
    }
}
