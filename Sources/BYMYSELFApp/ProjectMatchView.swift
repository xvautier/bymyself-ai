import BYMYSELFCore
import Foundation
import SwiftUI

/// A scan works on an immutable snapshot. A read-only owner never supplies a
/// writer. A mutable owner serializes the entire scan and save with vault jobs.
@MainActor
final class ProjectMatchSession: ObservableObject {
    typealias Writer = @MainActor (ProjectMatch.Report, Set<String>, Set<String>, UUID) async throws -> Void

    enum Phase { case idle, scanning, stopping, saving }
    enum Choice: String, CaseIterable { case later = "Later", include = "Add", exclude = "Exclude" }
    private enum Event: Sendable {
        case progress(Int, Int)
        case pass(Int, ProjectNarrative.Activity)
    }

    @Published var presented = false
    @Published private(set) var project: LocalProject?
    @Published private(set) var temporary = false
    @Published var name = ""
    @Published var description = ""
    @Published var settings = ProjectMatch.Settings()
    @Published var useModel = true
    @Published var force = false
    @Published var inspector = false
    @Published private(set) var phase = Phase.idle
    @Published private(set) var progress = ""
    @Published private(set) var scanned = 0
    @Published private(set) var total = 0
    @Published private(set) var report: ProjectMatch.Report?
    @Published private(set) var saved = false
    @Published private(set) var choices: [String: Choice] = [:]
    @Published var error: String?

    private var worker: Task<ProjectMatch.Report, Error>?
    private var token = UUID()
    private var temporaryID = UUID()
    var busy: Bool { phase != .idle }
    var automatic: Bool { settings.mode == "automatic" }
    var modelEnabled: Bool { automatic || (settings.mode == "assisted" && useModel) }
    var activeProject: LocalProject? {
        guard temporary else { return project }
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, title.utf16.count <= 55, description.utf16.count <= 500 else { return nil }
        return LocalProject(id: temporaryID, name: title, description: description.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    func configure(_ project: LocalProject?, in data: VaultContents) {
        guard !busy else { return }
        clearReport()
        temporaryID = UUID()
        temporary = project == nil
        self.project = project
        name = ""
        description = ""
        settings = project.map { ProjectMatch.settings(for: $0, in: data) } ?? .init()
        force = false
        useModel = true
        inspector = false
        presented = true
    }

    func snapshot(_ contents: VaultContents) -> VaultContents {
        guard temporary, let project = activeProject else { return contents }
        var copy = contents
        copy.projects = (contents.projects ?? []) + [project]
        return copy
    }

    func reset() {
        token = UUID()
        worker?.cancel()
        worker = nil
        phase = .idle
        clearReport()
        project = nil
        settings = .init()
        name = ""
        description = ""
        temporary = false
        presented = false
        inspector = false
        force = false
        useModel = true
    }

    func clearReport() {
        guard !busy else { return }
        report = nil
        saved = false
        choices = [:]
        progress = ""
        scanned = 0
        total = 0
        error = nil
    }

    func choose(_ value: Choice, for key: String) {
        guard !busy, !saved, !automatic else { return }
        if value == .later { choices.removeValue(forKey: key) }
        else { choices[key] = value }
    }

    func stop() {
        guard phase == .scanning else { return }
        phase = .stopping
        worker?.cancel()
    }

    // Qwen runs in the same task as screening. Streams preserve emission order
    // across calls, including the final token and cancellation.
    func scan(_ data: VaultContents, file: URL?, log: ModelActivityLog, write: Writer?) async {
        guard !busy, !log.running, log.qwen.progress == nil, let selected = activeProject,
              !modelEnabled || file != nil, !temporary || write == nil,
              !ReviewMode.enabled || write == nil else { return }
        let model = modelEnabled ? file : nil
        var selectedSettings = settings
        if model == nil { selectedSettings.broad = false }
        let options = selectedSettings, refresh = model != nil && force
        let input = snapshot(data)
        clearReport()
        let run = UUID()
        token = run
        phase = .scanning
        progress = "Checking conversations…"
        if model != nil {
            log.projectRun = run
            log.preferredDetail = true
            log.display(ActivityPage())
        }

        let (events,sink) = AsyncStream<Event>.makeStream()
        let job = Task.detached(priority: .userInitiated) {
            defer { sink.finish() }
            return try ProjectMatch.scan(project: selected, in: input, settings: options, file: model,
                force: refresh, progress: { done, count in sink.yield(.progress(done,count)) },
                activity: { index, pass in sink.yield(.pass(index,pass)) })
        }
        worker = job
        defer {
            if log.projectRun == run { log.projectRun = nil }
            if token == run { phase = .idle; worker = nil }
        }
        var call: UUID?
        var lastIndex: Int?
        do {
            try await withTaskCancellationHandler {
                for await event in events {
                    guard token == run else { throw CancellationError() }
                    switch event {
                    case .progress(let done,let count):
                        if done == 0 || done == count || lastIndex != nil || done.isMultiple(of: 16) {
                            scanned = done
                            total = count
                            progress = (lastIndex == nil ? "Checking" : "Model review") +
                                " · \(done.formatted()) of \(count.formatted())"
                        }
                    case .pass(let index,let pass):
                        if index != lastIndex {
                            if let call { log.finish(call,state:"Completed") }
                            call = log.start(project:"Project check \(index) · \(selected.name)", projectRun:run)
                            lastIndex = index
                        }
                        if let id = call {
                            log.receive(pass, for:id)
                            if pass.isComplete {
                                log.finish(id,state:"Completed",detail:pass.response)
                                call = nil
                            }
                        }
                    }
                }
            } onCancel: { job.cancel() }
            let result = try await job.value
            try Task.checkCancellation()
            guard token == run, phase == .scanning else { throw CancellationError() }
            if let call { log.finish(call,state:"Completed") }
            worker = nil
            report = result
            if automatic {
                for row in result.rows where row.strong && row.verdict == "Related" {
                    choices[row.key] = .include
                }
                if let write {
                    phase = .saving
                    try await persist(result, write:write, run:run)
                }
            }
        } catch {
            guard token == run else { return }
            let stopped = Task.isCancelled || phase == .stopping || error is CancellationError
            if let call { log.finish(call,state:stopped ? "Canceled" : "Failed") }
            self.error = stopped ? "Scan stopped. No project changes were saved." : error.localizedDescription
        }
    }

    func save(write: Writer) async {
        guard !ReviewMode.enabled, !busy, !saved, !temporary, !automatic, let report else { return }
        let run = token
        phase = .saving
        error = nil
        defer { if token == run { phase = .idle } }
        do { try await persist(report,write:write,run:run) }
        catch { if token == run { self.error = error.localizedDescription } }
    }

    private func persist(_ result: ProjectMatch.Report, write: Writer, run: UUID) async throws {
        try Task.checkCancellation()
        guard !ReviewMode.enabled, !temporary, token == run, phase == .saving else { throw CancellationError() }
        let include = Set(choices.compactMap { $0.value == .include ? $0.key : nil })
        let exclude = Set(choices.compactMap { $0.value == .exclude ? $0.key : nil })
        try await write(result,include,exclude,run)
        guard token == run else { return }
        saved = true
    }
}


/// Shared by the editable Projects tab and both read-only review snapshots.
/// The latter receives no DatasetModel, installer, or save callback.
struct ProjectMatchView: View {
    @ObservedObject var session: ProjectMatchSession
    let contents: VaultContents
    @ObservedObject var log: ModelActivityLog
    let model: DatasetModel?
    let blocked: Bool
    @EnvironmentObject private var installation: ModelInstallation
    @State private var confirmAutomatic = false
    @State private var source: ProjectSource?
    @State private var filter = ""

    private var readOnly: Bool { model == nil || ReviewMode.enabled }
    private var file: URL? {
        log.qwen.file ?? installation.url ?? (readOnly ? ModelInstallation.includedModel : nil)
    }
    private var projects: [LocalProject] { contents.projects ?? [] }
    private var existingName: Bool {
        session.temporary && projects.contains {
            $0.name.compare(session.name.trimmingCharacters(in:.whitespacesAndNewlines),
                            options:[.caseInsensitive,.diacriticInsensitive]) == .orderedSame
        }
    }
    private var canScan: Bool {
        !blocked && !session.busy && !log.running && !contents.records.isEmpty && !existingName &&
        session.activeProject != nil && (!session.modelEnabled || file != nil) &&
        session.settings.keywords.utf16.count <= 800 && session.settings.exclusions.utf16.count <= 800
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            if session.inspector {
                LanguageModelHistory(log:log,tokens:log.tokens,sample:readOnly,controls:nil)
            } else if let report = session.report {
                results(report)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        scope
                        options
                        if session.settings.mode != "manual" {
                            ProjectMatchModelPicker(session:session, qwen:log.qwen, readOnly:readOnly)
                        }
                    }
                    .padding(14).frame(maxWidth:.infinity,alignment:.leading)
                }
                .workbenchPanel()
                .disabled(blocked || session.busy)
            }
            if let error = session.error {
                Text(verbatim:error).font(.callout).foregroundStyle(WorkbenchTheme.error)
                    .fixedSize(horizontal:false,vertical:true)
            }
            actions
        }
        .onAppear {
            if !session.presented {
                session.configure(projects.first, in:contents)
            }
        }
        .onChange(of: session.report == nil) { _, empty in if empty { filter = ""; source = nil } }
        .onDisappear { source = nil }
        .alert("Add strong matches automatically?",isPresented:$confirmAutomatic) {
            Button("Cancel",role:.cancel) {}
            Button("Scan and add strong matches") { start() }
        } message: {
            Text("This run can add whole conversations to \(session.project?.name ?? "this project") after the scan completes. Only strong matches confirmed by Qwen qualify. Your previous choices stay protected. Review or remove additions in Projects.")
        }
        .sheet(item:$source) { ProjectSourceSheet(source:$0,backLabel:"Back to matches") }
    }

    private var header: some View {
        HStack(spacing:10) {
            VStack(alignment:.leading,spacing:2) {
                Text("Find related chats").font(WorkbenchTheme.mono(20,bold:true))
                    .accessibilityAddTraits(.isHeader)
                Text(verbatim: readOnly ? "Read-only preview · no changes to your vault" : session.project?.name ?? "")
                    .font(.callout).foregroundStyle(WorkbenchTheme.muted).lineLimit(1)
            }
            Spacer()
            Button(session.inspector ? "Back to matches" : "Model Activity (\(log.calls.count.formatted()))",
                   systemImage:"waveform.path.ecg") { session.inspector.toggle() }
                .accessibilityIdentifier("project-match-activity")
            if !readOnly && !session.inspector {
                Button("Back to Projects") { session.presented = false }
                    .disabled(session.busy || blocked)
            }
        }
        .buttonStyle(WorkbenchButtonStyle())
    }

    @ViewBuilder
    private var scope: some View {
        if readOnly {
            Picker("Project",selection:Binding<UUID?>(
                get:{ session.project?.id },
                set:{ id in session.configure(projects.first { $0.id == id },in:contents) }
            )) {
                ForEach(projects) { project in Text(verbatim:project.name).tag(Optional(project.id)) }
                if !projects.isEmpty { Divider() }
                Text("Temporary project…").tag(nil as UUID?)
            }
            .accessibilityIdentifier("project-match-project")
            if session.temporary {
                TextField("Temporary project name",text:$session.name)
                    .textFieldStyle(.plain).workbenchField().autocorrectionDisabled()
                    .accessibilityIdentifier("project-match-name")
                TextField("What work belongs here? (optional)",text:$session.description,axis:.vertical)
                    .textFieldStyle(.plain).workbenchField().lineLimit(1...3).autocorrectionDisabled()
                    .accessibilityIdentifier("project-match-description")
                if existingName {
                    Text("Choose the existing project above to respect its previous decisions.")
                        .font(.caption).foregroundStyle(WorkbenchTheme.error)
                } else if session.name.utf16.count > 55 || session.description.utf16.count > 500 {
                    Text("Use up to 55 characters for the name and 500 for the description.")
                        .font(.caption).foregroundStyle(WorkbenchTheme.error)
                }
            }
        }
        if let project = session.project {
            Text(verbatim:project.description).font(.callout).lineLimit(3)
                .foregroundStyle(WorkbenchTheme.muted).help(project.description)
        }
        HStack(alignment:.top,spacing:12) {
            terms("Related terms", hint:"Aliases, tools, customers", value:$session.settings.keywords)
            terms("Exclusions",hint:"Other products, unrelated terms",value:$session.settings.exclusions)
        }
        Text("Separate terms with commas. Existing includes and exclusions guide the scan. Each result represents a whole conversation.")
            .font(.callout).foregroundStyle(WorkbenchTheme.muted)
    }

    private func terms(_ label:String, hint:String, value:Binding<String>) -> some View {
        VStack(alignment:.leading,spacing:4) {
            Text(verbatim:label).font(WorkbenchTheme.mono(12,bold:true))
            TextField(hint,text:value,axis:.vertical)
                .textFieldStyle(.plain).lineLimit(1...3).workbenchField()
                .accessibilityLabel(label).autocorrectionDisabled()
            if value.wrappedValue.utf16.count > 800 {
                Text("Use up to 800 characters.").font(.caption).foregroundStyle(WorkbenchTheme.error)
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }

    private var options: some View {
        VStack(alignment:.leading,spacing:8) {
            Divider()
            Picker("Mode",selection:$session.settings.mode) {
                Text("Manual").tag("manual")
                Text("Assisted").tag("assisted")
                Text("Automatic").tag("automatic")
            }.pickerStyle(.segmented).accessibilityIdentifier("project-match-mode")
            if session.automatic {
                Text(readOnly ? "See what automatic mode would add. No changes will be saved."
                              : "On this run, automatically add only strong matches confirmed by Qwen. Review the rest separately.")
            } else if session.settings.mode == "manual" {
                Text("Look for related terms without Qwen. Choose which chats belong to the project.")
            } else {
                Text("Review local suggestions and their supporting passages. You choose which chats belong.")
            }
            if session.modelEnabled {
                Toggle("Recheck unchanged chats with Qwen",isOn:$session.force)
                    .help("Otherwise, reuse eligible saved checks. Previous choices remain protected.")
            }
        }.font(.callout)
    }

    private func start() {
        guard canScan else { return }
        let chosen = session.modelEnabled ? file : nil
        if readOnly {
            Task { await session.scan(contents, file:chosen, log:log, write:nil) }
        } else { model?.runProjectMatch(file:chosen) }
    }

    @ViewBuilder
    private var actions: some View {
        if session.busy {
            HStack(spacing:10) {
                if session.phase == .scanning,session.total > 0 {
                    ProgressView(value:Double(min(session.scanned,session.total)),total:Double(session.total))
                        .frame(maxWidth:170).accessibilityLabel("Project matching progress")
                } else { ProgressView().controlSize(.small) }
                Text(session.phase == .saving ? "Saving the review…" :
                     session.phase == .stopping ? "Stopping…" : session.progress)
                    .font(.callout).monospacedDigit().accessibilityIdentifier("project-match-progress")
                Spacer()
                if session.phase != .saving {
                    Button("Stop", action:session.stop)
                        .buttonStyle(WorkbenchButtonStyle()).disabled(session.phase == .stopping)
                }
            }
        } else if !session.inspector {
            HStack(spacing:10) {
                if session.report == nil {
                    Text(session.modelEnabled ? "Qwen runs on this Mac. Inspect exact prompts in Model Activity." :
                            "This scan makes no language model calls.")
                        .font(.callout).foregroundStyle(WorkbenchTheme.muted)
                    Spacer()
                    Button(session.automatic && !readOnly ? "Scan and add…" :
                           session.modelEnabled ? "Scan with Qwen" : "Scan chats") {
                        if session.automatic && !readOnly { confirmAutomatic = true }
                        else { start() }
                    }
                    .buttonStyle(WorkbenchButtonStyle(prominent:true))
                    .accessibilityIdentifier("project-match-scan")
                    .disabled(!canScan)
                } else {
                    Button("New scan") { session.clearReport() }.buttonStyle(WorkbenchButtonStyle())
                    let included = session.choices.values.filter { $0 == .include }.count
                    let excluded = session.choices.values.filter { $0 == .exclude }.count
                    if session.saved {
                        Text("Saved · \(included.formatted()) added · \(excluded.formatted()) excluded")
                            .font(.callout).foregroundStyle(WorkbenchTheme.navy)
                    } else if !session.automatic && !readOnly {
                        Text("\(included.formatted()) to add · \(excluded.formatted()) to exclude")
                            .font(.callout)
                        Spacer()
                        Button(session.choices.isEmpty ? "Keep scan settings" : "Save review") { model?.runProjectMatch(file:nil,saving:true) }
                            .buttonStyle(WorkbenchButtonStyle(prominent:true))
                            .accessibilityIdentifier("project-match-save")
                            .disabled(blocked)
                    } else {
                        Text(session.automatic && readOnly ? "Would add \(included.formatted()) strong matches · preview only" :
                             "Nothing was saved.").font(.callout).foregroundStyle(WorkbenchTheme.muted)
                    }
                }
            }
        }
    }

    private func results(_ report: ProjectMatch.Report) -> some View {
        let needle = filter.trimmingCharacters(in:.whitespacesAndNewlines)
        let rows = report.rows.enumerated().filter { _,row in
            needle.isEmpty || row.name.localizedStandardContains(needle) || row.quote.localizedStandardContains(needle)
        }
        return VStack(alignment:.leading,spacing:8) {
            Text(verbatim:session.activeProject?.name ?? "").font(WorkbenchTheme.mono(16,bold:true)).lineLimit(1)
            Text("\(ActivityCount.label(report.messages,"message")) · \(ActivityCount.label(report.conversations,"chat")) · \(report.skipped.formatted()) protected · \(report.reused.formatted()) reused · \(ActivityCount.label(report.modelCalls,"Qwen call"))")
                .font(.callout).foregroundStyle(WorkbenchTheme.muted).accessibilityIdentifier("project-match-coverage")
            HStack {
                Text("\(report.rows.count.formatted()) candidates · \(report.rows.filter(\.strong).count.formatted()) strong")
                    .font(WorkbenchTheme.mono(12,bold:true)).accessibilityIdentifier("project-match-counts")
                if !report.rows.isEmpty {
                    Spacer()
                    TextField("Filter titles and evidence",text:$filter)
                        .textFieldStyle(.roundedBorder).frame(maxWidth:260).autocorrectionDisabled()
                }
            }
            if report.rows.isEmpty {
                let noCalls = session.modelEnabled && !session.settings.broad && report.modelCalls == 0 && report.reused == 0
                WorkbenchEmpty(title:noCalls ? "No text candidates reached Qwen" : "No related chats found",
                               message:noCalls ? "Choose New scan to add an older name or turn on Check chats without a keyword match too." :
                               "Try a distinctive project name or a related term. Already assigned or excluded conversations stay protected.",symbol:"tray")
                    .workbenchPanel()
            } else if rows.isEmpty {
                WorkbenchEmpty(title:"No matches for this filter",message:"Clear the filter to see all candidates.",symbol:"magnifyingglass")
                    .workbenchPanel()
            } else {
                ScrollView {
                    LazyVStack(alignment:.leading,spacing:0) {
                        ForEach(rows,id:\.element.key) { index,row in
                            rowView(row,number:index + 1)
                            Divider()
                        }
                    }
                }.workbenchPanel()
            }
            Text((!report.rows.isEmpty && report.rows.allSatisfy { $0.score == 0 } ? "Model-only guesses. Check the source before including any chat." : "Evidence points rank text matches. A higher score alone cannot add a chat.") +
                 (!readOnly && !session.automatic && !session.saved ?
                    " Save review stores the rules, checks and your choices. Later leaves a chat unchanged." : ""))
                .font(.caption).foregroundStyle(WorkbenchTheme.muted)
        }
    }

    private func rowView(_ row:ProjectMatch.Row,number:Int) -> some View {
        VStack(alignment:.leading,spacing:6) {
            HStack {
                if let record = contents.records.first(where: { $0.id == row.recordID }) {
                    let date = record.timestamp?.formatted(date:.abbreviated,time:.shortened) ?? "Undated"
                    let kind = LibraryQuery.isReviewHistory(record.text) ? "Review history" : record.role.capitalized
                    Text(verbatim:"\(record.sourceName) · \(kind) · \(date)")
                        .font(.headline).lineLimit(1).help(row.name)
                } else {
                    Text(verbatim:row.name).font(.headline).lineLimit(1)
                }
                Spacer()
                Button("Source [\(number)]") {
                    source = ProjectSource(row,number:number,in:session.snapshot(contents))
                    if source == nil { session.error = "This evidence changed. Start a new scan." }
                }
                .buttonStyle(WorkbenchButtonStyle())
                .accessibilityIdentifier("project-match-source-\(number)")
            }
            Text(verbatim:row.quote).lineLimit(3).textSelection(.enabled)
            Text(verbatim:row.reason).font(.callout).foregroundStyle(WorkbenchTheme.muted)
            HStack {
                Text(verbatim:[row.strong ? "Strong" : "Review", "\(row.score) pts",
                               row.verdict.isEmpty ? nil : "Qwen · " + row.verdict,
                               ActivityCount.label(row.messageCount,"message")].compactMap { $0 }.joined(separator:" · "))
                    .foregroundStyle(WorkbenchTheme.blue).font(.caption.weight(.semibold))
                Spacer()
                if !readOnly && !session.automatic && !session.saved {
                    Picker("Review chat",selection:Binding(
                        get:{ session.choices[row.key] ?? .later },
                        set:{ session.choose($0,for:row.key) })) {
                        ForEach(ProjectMatchSession.Choice.allCases,id:\.self) { Text($0.rawValue).tag($0) }
                    }
                    .labelsHidden().pickerStyle(.segmented).fixedSize()
                } else if let choice = session.choices[row.key] {
                    Text(readOnly ? "Would add" : session.saved ? (choice == .include ? "Added" : "Excluded") : "Unsaved")
                        .font(WorkbenchTheme.mono(12,bold:true))
                }
            }
        }
        .padding(12)
    }
}

private struct ProjectMatchModelPicker: View {
    @EnvironmentObject private var installation: ModelInstallation
    @ObservedObject var session: ProjectMatchSession
    @ObservedObject var qwen: QwenSession
    let readOnly: Bool

    var body: some View {
        VStack(alignment:.leading,spacing:7) {
            if !session.automatic {
                Toggle("Check candidates with local Qwen",isOn:$session.useModel)
                    .accessibilityIdentifier("project-match-qwen")
            }
            if session.modelEnabled {
                if let url = qwen.file {
                    HStack {
                        Text(verbatim:url.lastPathComponent).lineLimit(1).truncationMode(.middle)
                        Spacer()
                        Button("Clear file",action:qwen.reset).buttonStyle(WorkbenchButtonStyle())
                    }
                } else if readOnly {
                    HStack {
                        if installation.url != nil || ModelInstallation.includedModel != nil {
                            Label("Qwen2.5 1.5B Instruct · on this Mac",systemImage:"checkmark.circle")
                        } else {
                            Text(session.automatic ? "Choose a local Qwen2.5 1.5B Q4_K_M file." :
                                 "Choose a local Qwen file or turn off Qwen for a text scan.")
                        }
                        Spacer()
                        Button("Choose file…",action:qwen.select).buttonStyle(WorkbenchButtonStyle())
                    }
                } else if installation.url == nil {
                    InstallModelControls(chooseOnce:qwen.select)
                } else {
                    Label("Qwen2.5 1.5B Instruct · installed",systemImage:"checkmark.circle")
                }
                Toggle("Check chats without a keyword match too",isOn:$session.settings.broad)
                    .accessibilityIdentifier("project-match-broad")
                if session.settings.broad {
                    Text("Checking every eligible chat can take much longer. Model-only matches always require review.")
                        .font(.caption).foregroundStyle(WorkbenchTheme.muted)
                }
            }
        }
        .font(.callout)
    }
}
