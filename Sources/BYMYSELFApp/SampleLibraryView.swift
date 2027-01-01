import BYMYSELFCore
import SwiftUI

struct SampleLibraryView: View {
    let exitLabel: String
    let close: () -> Void
    @State private var selectedRecord: String?
    @State private var search = ""
    private enum Screen { case home, records, brief }
    @StateObject private var continuity = ContinuitySession()
    private static let completeSample = Continuity.sample(addingTo: example)
    @State private var homeData = Self.completeSample
    @State private var homeStatus: String?
    @State private var screen = Screen.home
    @State private var briefID: UUID?
    @State private var showingDiscovery = false
    @StateObject private var activity = ModelActivityLog()
    @State private var showingActivity = false
    @State private var sampleEvents: [LocalInferenceEvent] = []
    @State private var selectedEvent: UUID?
    @State private var sampleData = Self.completeSample
    @State private var datasetFilterSession = UUID()
    @State private var filters = LibraryFilters()

    private var briefProject: LocalProject {
        homeData.projects?.first { $0.id == briefID } ?? Self.project
    }

    var body: some View {
        VStack(spacing: 12) {
            HStack(spacing: 8) {
                Button("Home") { screen = .home; showingActivity = false }
                    .buttonStyle(WorkbenchButtonStyle(prominent: !showingActivity && screen == .home))
                Button("Dataset") { screen = .records; showingActivity = false }
                    .buttonStyle(WorkbenchButtonStyle(prominent: !showingActivity && screen == .records))
                if screen != .home && !showingActivity {
                    Menu("Build Brief") {
                        ForEach(homeData.projects ?? []) { project in
                            Button(project.name) { openBrief(project.id) }
                        }
                    }.fixedSize()
                    Button("Discover") { showingDiscovery = true }
                        .buttonStyle(WorkbenchButtonStyle())
                        .help("Discover across projects")
                }
                Spacer(minLength: 0)
                ModelActivityButton(log: activity, classifying: false, showing: $showingActivity)
                Button(exitLabel, action: close)
                    .buttonStyle(WorkbenchButtonStyle())
                    .keyboardShortcut(.cancelAction)
            }
            Group {
                switch screen {
                case .home:
                    ContinuityHome(session: continuity, contents: homeData, busy: false, status: homeStatus,
                                   failed: false, save: saveHome, openBrief: openBrief,
                                   openRecords: { screen = .records }, openProjects: { screen = .records },
                                   sample: true)
                case .records:
                    LibraryBrowser(contents: homeData, selectedRecord: $selectedRecord, search: $search, filters: $filters,
                                   canEditProjects: activity.qwen.progress == nil,
                                   editTopics: setTopics, temporaryTopics: true)
                        .id(datasetFilterSession)
                        .workbenchPanel()
                case .brief:
                    VStack(spacing: 0) {
                        HStack {
                            Text(briefProject.name).font(WorkbenchTheme.mono(17, bold: true))
                            Spacer()
                            Button("Show Records") { screen = .records }
                                .buttonStyle(WorkbenchButtonStyle())
                        }.padding(14)
                        Divider()
                        ProjectBriefView(project: briefProject, contents: homeData, model: nil, activity: activity,
                                         cancel: { screen = .home })
                            .id(briefProject.id)
                    }
                    .workbenchPanel()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .opacity(showingActivity ? 0 : 1)
            .disabled(showingActivity)
            .accessibilityHidden(showingActivity)
            .overlay {
                if showingActivity {
                    ModelActivityView(log: activity, sampleCounts: EvaluationCounts(sampleEvents), sample: true,
                                      preferLLM: screen == .brief || !activity.calls.isEmpty,
                                      controls: QwenControls(session: activity.qwen, count: sampleData.records.count,
                                          pending: sampleData.records.filter { sampleData.needsQwen($0) }.count,
                                          corrected: sampleData.manualTopics?.count ?? 0,
                                          blocked: activity.running, start: startQwen),
                                      close: { showingActivity = false }) { showQwen in
                        HStack {
                            Text("Classification uses all fictional conversations and skips your corrections.")
                                .font(.callout).foregroundStyle(WorkbenchTheme.muted)
                            Spacer()
                            Button("Use Qwen", action: showQwen).buttonStyle(WorkbenchButtonStyle())
                            Button(sampleEvents.isEmpty ? "Classify sample" : "Run again") {
                                let tagger = LocalTagger()
                                let available = sampleData.classificationRecords(qwen: false, recheck: true)
                                var tags = sampleData.recordTags ?? [:]
                                for record in available {
                                    let event = tagger.event(for: record)
                                    sampleEvents.append(event)
                                    tags[record.id] = event.tags
                                    sampleData.recordTagEngines?.removeValue(forKey: record.id)
                                }
                                sampleData.recordTags = tags
                                homeData.recordTags = tags
                                sampleData.inferenceEvents = sampleEvents
                                selectedEvent = nil
                            }
                            .buttonStyle(WorkbenchButtonStyle(prominent: true))
                            .disabled(!LocalTagger.isAvailable || activity.qwen.progress != nil ||
                                      sampleData.manualTopics?.count == sampleData.records.count)
                        }
                        ClassifierHistory(contents: sampleData, events: sampleEvents, active: activity.qwen.progress != nil,
                                          selectedEventID: $selectedEvent) { query in
                            selectedRecord = nil
                            search = ""
                            filters = LibraryFilters(shortcut: query)
                            datasetFilterSession = UUID()
                            screen = .records
                            showingActivity = false
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 20)
        .onDisappear { activity.reset() }
        .sheet(isPresented: $showingDiscovery) {
            ProjectDiscoveryView(contents: ProjectDiscovery.sample())
        }
    }

    private func openBrief(_ id: UUID) {
        briefID = id
        screen = .brief
    }

    private func saveHome(_ edit: ContinuityEdit, revision: Int, completion: @escaping ContinuityCompletion) {
        guard revision == continuity.revision else { completion(nil, "Review this suggestion again."); return }
        do {
            let (updated, target) = try edit.applying(to: homeData)
            homeData = updated
            continuity.invalidate(keepHandoff: edit.keepsHandoff)
            if let target { continuity.select(target) }
            homeStatus = edit.confirmation
            completion(target, nil)
        } catch {
            completion(nil, error.localizedDescription)
        }
    }

    private func setTopics(_ record: InteractionRecord, _ labels: [String]?) {
        guard activity.qwen.progress == nil else { return }
        homeData.setManualTopics(labels, for: record)
        sampleData.setManualTopics(labels, for: record)
    }

    private func startQwen(_ scope: QwenSession.Scope, file: URL) {
        selectedEvent = nil
        activity.qwen.start(scope, file: file, data: sampleData, log: activity) { data, _ in
            sampleData = data
            homeData.recordTags = data.recordTags
            sampleEvents = data.inferenceEvents ?? []
        } ended: {}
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
                        Date(timeIntervalSince1970: 1_770_000_000 + Double($0 * 86_400 + position * 60))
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
