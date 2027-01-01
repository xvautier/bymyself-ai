import BYMYSELFCore
import SwiftUI

struct ClassificationView: View {
    @ObservedObject var model: DatasetModel
    @EnvironmentObject private var installation: ModelInstallation
    let contents: VaultContents

    @ObservedObject var ledger: EvaluationLedger
    let browseTopic: (String) -> Void
    let showQwen: () -> Void
    @State private var showMap = false

    private var enabled: Bool { contents.localInferenceEnabled == true }
    private var progress: LocalInferenceProgress? { model.localInferenceProgress }
    var body: some View {
        VStack(spacing: 14) {
            controls
            ClassifierHistory(contents: contents, events: ledger.visible,
                              active: progress != nil || model.activity.qwen.progress != nil,
                              selectedEventID: $ledger.selection, showMap: model.hasAppliedTags ? { showMap = true } : nil,
                              counts: ledger.counts, retainedPage: $ledger.page, browseTopic: browseTopic)
            if let message = model.failure ?? model.status {
                Text(message)
                    .font(.callout)
                    .foregroundStyle(model.failure == nil ? WorkbenchTheme.muted : WorkbenchTheme.error)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .onChange(of: model.contents == nil) { _, locked in
            if locked { showMap = false }
        }
        .sheet(isPresented: $showMap) { map }
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 10) {
                Text("Classification").font(WorkbenchTheme.mono(21, bold: true))
                Spacer(minLength: 0)
                if progress == nil && model.activity.qwen.progress == nil {
                    if enabled {
                        Button("Turn off", action: model.disableLocalInference)
                            .help("Turn off local classification")
                    }
                    if ledger.counts.total > 0 || contents.recordTags?.isEmpty == false {
                        Button(model.correctedCount > 0 ? "Reclassify uncorrected" : "Reclassify All") {
                            model.startLocalInference(reclassifyAll: true)
                        }
                        .help("Check every message without a correction and append the results to history")
                        .disabled(model.correctedCount >= contents.records.count)
                    }
                    let pending = model.hasPendingTags
                    if pending || contents.records.isEmpty {
                        Button(enabled ? "Classify new records" : "Start classification") {
                            model.startLocalInference()
                        }
                        .buttonStyle(WorkbenchButtonStyle(prominent: true))
                        .disabled(!pending)
                    }
                }
            }
            .buttonStyle(WorkbenchButtonStyle())
            .disabled(model.busy)
            if let progress {
                ClassificationProgressView(progress: progress, pause: model.pauseLocalInference,
                                           resume: model.resumeLocalInference, stop: model.stopLocalInference)
            } else if model.activity.qwen.progress != nil {
                ActiveQwenProgress(session: model.activity.qwen, showQwen: showQwen)
            } else {
                HStack(spacing: 12) {
                    Text(enabled ? "Classification enabled" : "Classification off")
                        .font(WorkbenchTheme.mono(12, bold: true))
                        .accessibilityIdentifier("classification-state")
                    Text(model.correctedCount > 0
                         ? "\(model.correctedCount.formatted()) manually corrected · skipped by both classifiers"
                         : "Built-in tagging uses a statistical classifier.")
                        .font(.callout)
                    Spacer()
                    if case .available = installation.phase, model.activity.qwen.file == nil {
                        Button("Install model", systemImage: "arrow.down.to.line") {
                            showQwen()
                            installation.install()
                        }
                        .buttonStyle(WorkbenchButtonStyle(prominent: true))
                        .help("Install Qwen2.5 1.5B for offline classification and narratives")
                        .disabled(model.busy)
                    } else {
                        Button("Classify with Qwen…", action: showQwen)
                            .buttonStyle(WorkbenchButtonStyle(prominent: true))
                    }
                }
                .foregroundStyle(WorkbenchTheme.muted)
            }
        }
        .padding(12)
        .workbenchPanel()
    }

    private var map: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Data Map").font(WorkbenchTheme.mono(16, bold: true))
                Spacer()
                Button("Close") { showMap = false }
                    .buttonStyle(WorkbenchButtonStyle())
                    .keyboardShortcut(.cancelAction)
            }
            .padding(12)
            .background(WorkbenchTheme.paper)
            InferenceMapView(model: model, records: contents.records, tags: contents.effectiveTopicMap, projects: [])
        }
        .frame(minWidth: 720, idealWidth: 900, minHeight: 450, idealHeight: 570)
        .background(WorkbenchTheme.paper)
        .background { WindowProtection().frame(width: 0, height: 0) }
    }
}

/// Keep the worker controls available while the user inspects evaluations.
/// Only this small toolbar observes model progress.
private struct ActiveQwenProgress: View {
    @ObservedObject var session: QwenSession
    let showQwen: () -> Void

    var body: some View {
        if let progress = session.progress {
            HStack {
                QwenPowerControl(session: session)
                Spacer()
                Button("Show prompts", action: showQwen).buttonStyle(WorkbenchButtonStyle()).fixedSize()
            }
            ClassificationProgressView(progress: progress, pause: session.pause, resume: session.resume, stop: session.stop)
        }
    }
}

/// The same classifier log is available in the vault and in the isolated sample.
struct ClassifierHistory: View {
    let contents: VaultContents
    let events: [LocalInferenceEvent]
    let active: Bool
    @Binding var selectedEventID: UUID?
    var showMap: (() -> Void)? = nil

    // The sample supplies its own small list. Vault views receive one page
    // plus the ledger's incremental counts and session-scoped position.
    var counts: EvaluationCounts?
    var retainedPage: Binding<ActivityPage>?
    let browseTopic: (String) -> Void
    // Keep positions only while this panel is mounted. Never hold original
    // message bodies in a second long-lived lookup table.
    @State private var positions: [String: Int] = [:]
    @State private var localPage = ActivityPage()
    private var page: Binding<ActivityPage> { retainedPage ?? $localPage }
    private var total: Int { counts?.total ?? events.count }

    private var visibleEvents: ReversedCollection<ArraySlice<LocalInferenceEvent>> {
        let range = retainedPage == nil ? page.wrappedValue.range(total) : events.indices
        return events[range].reversed()
    }

    private var currentEvent: LocalInferenceEvent? {
        if let selectedEventID, let event = visibleEvents.first(where: { $0.id == selectedEventID }) {
            return event
        }
        return visibleEvents.first
    }

    private func index(_ records: [InteractionRecord]) {
        var next = [String: Int](minimumCapacity: records.count)
        for i in records.indices where next[records[i].id] == nil { next[records[i].id] = i }
        positions = next
    }

    private func record(for event: LocalInferenceEvent) -> InteractionRecord? {
        guard let i = positions[event.recordID], contents.records.indices.contains(i),
              contents.records[i].id == event.recordID else { return nil }
        return contents.records[i]
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text("Classification history").font(WorkbenchTheme.mono(16, bold: true))
                    .accessibilityAddTraits(.isHeader)
                let totals = (counts ?? EvaluationCounts(events)).summary
                Text(totals)
                    .font(WorkbenchTheme.mono(11)).foregroundStyle(WorkbenchTheme.muted)
                    .accessibilityLabel("\(ActivityCount.label(total, "evaluation")), \(totals)")
                Spacer(minLength: 0)
                CurrentTopicsButton(contents: contents, browse: browseTopic).disabled(active)
                if let showMap {
                    Button("Data Map", action: showMap)
                        .buttonStyle(WorkbenchButtonStyle())
                }
            }
            .padding(.horizontal, 15)
            .padding(.vertical, 9)
            Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
            if events.isEmpty {
                WorkbenchEmpty(
                    title: active ? "Waiting for the first evaluation" : "No evaluations yet",
                    message: active ? nil : contents.records.isEmpty
                        ? "Import interactions before starting classification."
                        : "Run classification to see each input and result here.",
                    symbol: "tag"
                )
            } else {
                HSplitView {
                    eventList
                        .frame(minWidth: 270, idealWidth: 370, maxWidth: 470)
                    if let event = currentEvent {
                        EvaluationDetails(event: event, record: record(for: event),
                                          correction: contents.manualTopics?[event.recordID]).equatable().id(event.id)
                            .frame(minWidth: 310, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .workbenchPanel()
        .onAppear { index(contents.records) }
        .onChange(of: contents.records) { _, records in index(records) }
        .onDisappear { positions.removeAll() }
    }

    private var eventList: some View {
        ScrollViewReader { reader in
            VStack(spacing: 0) {
                let selection = Binding<UUID?>(
                    get: { selectedEventID },
                    set: { id in
                        guard let id, visibleEvents.contains(where: { $0.id == id }) else { return }
                        page.wrappedValue.hold(total)
                        selectedEventID = id
                    }
                )
                List(selection: selection) {
                    ForEach(visibleEvents) { event in
                        eventRow(event).tag(event.id)
                    }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
                .onAppear {
                    if let selectedEventID { reader.scrollTo(selectedEventID, anchor: .center) }
                }
                .onChange(of: visibleEvents.first?.id) { _, newest in
                    if selectedEventID == nil, let newest { reader.scrollTo(newest, anchor: .top) }
                }
                ActivityPager(page: page.wrappedValue, count: total) { next in
                    page.wrappedValue = next
                    selectedEventID = nil
                    if next.following, let id = visibleEvents.first?.id { reader.scrollTo(id, anchor: .top) }
                }
            }
        }
    }

    private func eventRow(_ event: LocalInferenceEvent) -> some View {
        let record = record(for: event)
        return VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text(record?.sourceName ?? "Removed interaction")
                    .font(WorkbenchTheme.mono(12, bold: true))
                    .lineLimit(1)
                Spacer(minLength: 8)
                Text(event.isQwen ? "Qwen · \(event.inputTokens) in / \(event.outputTokens ?? 0) out" : (event.inputTokens == 1 ? "1 term" : "\(event.inputTokens.formatted()) terms"))
                    .font(WorkbenchTheme.mono(11))
                    .lineLimit(1)
            }
            HStack {
                Text(event.timestamp, style: .time)
                if let record {
                    Text([record.relativePath, record.role].filter { !$0.isEmpty }.joined(separator: " · "))
                        .lineLimit(1).truncationMode(.middle)
                }
            }
            .font(.callout)
            Text(outcome(event))
                .font(WorkbenchTheme.mono(11, bold: !event.tags.isEmpty))
                .lineLimit(1)
        }
        .padding(.vertical, 5)
        .accessibilityElement(children: .combine)
    }

}

private func outcome(_ event: LocalInferenceEvent) -> String {
    if event.skipped == true { return "Skipped · no message" }
    if event.invalidOutput == true { return "Rejected · prior tags unchanged" }
    return event.tags.isEmpty ? "Unclassified" : event.tags.joined(separator: " · ")
}

/// A pinned event should not re-tokenize its input when unrelated rows arrive.
private struct EvaluationDetails: View, Equatable {
    let event: LocalInferenceEvent
    let record: InteractionRecord?
    let correction: [String]?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                Text(event.isQwen ? "Qwen · local LLM" : "Local topic classifier")
                    .font(WorkbenchTheme.mono(16, bold: true))
                let terms = event.isQwen ? "\(event.inputTokens) input · \(event.outputTokens ?? 0) output tokens" : (event.inputTokens == 1 ? "1 counted term" : "\(event.inputTokens.formatted()) counted terms")
                Text("\(event.timestamp.formatted(date: .abbreviated, time: .standard)) · \(terms)")
                    .font(WorkbenchTheme.mono(11))
                    .foregroundStyle(WorkbenchTheme.muted)
                Text(outcome(event))
                    .font(WorkbenchTheme.mono(13, bold: true))
                    .padding(.vertical, 5)
                    .padding(.horizontal, 7)
                    .background(WorkbenchTheme.sky)
                    .overlay { Rectangle().strokeBorder(WorkbenchTheme.rule) }
                    .accessibilityIdentifier("classifier-output")
                if let correction {
                    Text("Your correction · " + (correction.isEmpty ? "Unclassified" : correction.joined(separator: ", ")))
                        .font(.callout.weight(.medium)).foregroundStyle(WorkbenchTheme.blue)
                    Text("The original result is shown above. Use Dataset → Edit topics to change your correction.")
                        .font(.callout).foregroundStyle(WorkbenchTheme.muted)
                }
                if let record {
                    if event.isQwen {
                        if event.skipped == true {
                            Text("No message remained after removing metadata. No Qwen call was made. Prior tags are unchanged.")
                        } else {
                            if event.cleaned == true { Text("Review or attachment metadata was removed before classification.") }
                            if event.truncated == true { Text("The model received the beginning and end of a long message.") }
                            Text("Current record · see this session’s fitted prompts in Model Activity → Local LLM.")
                                .font(.callout).foregroundStyle(WorkbenchTheme.muted)
                        }
                        Text(verbatim: record.text)
                    } else if let input = LocalTagger.review(event, in: record) {
                        if event.cleaned == true {
                            Text(input.text.isEmpty ? "No request remained after removing metadata."
                                 : "The classifier used the extracted request. The complete record is in Dataset.")
                                .font(.callout).foregroundStyle(WorkbenchTheme.muted)
                        }
                        inputDetails(input, record: record, tagged: !event.tags.isEmpty)
                    } else {
                        if event.inputFingerprint == nil {
                            Text("Current message · historical input unverified")
                                .font(WorkbenchTheme.mono(12, bold: true))
                            Text("Older evaluations did not record an input fingerprint. Choose Reclassify All to check the current text.")
                                .font(.callout).foregroundStyle(WorkbenchTheme.muted)
                            Text(verbatim: record.text)
                        } else {
                            Text("The message has changed. Its original input is unavailable.")
                                .foregroundStyle(WorkbenchTheme.muted)
                        }
                    }
                } else {
                    Text("This interaction is no longer in the vault.")
                        .foregroundStyle(WorkbenchTheme.muted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
            .padding(14)
        }
        .background(WorkbenchTheme.panel)
    }

    @ViewBuilder
    private func inputDetails(_ input: LocalTagger.InputReview, record: InteractionRecord, tagged: Bool) -> some View {
        if !tagged {
            Text("A tag needs at least \(input.minimumDistinctTerms) distinct terms in one topic and sufficient similarity.")
                .font(.callout)
        }
        let terms = input.matchedTerms
        let examples = terms.isEmpty ? "None" : terms.prefix(12).joined(separator: ", ") + (terms.count > 12 ? " …" : "")
        Text("Vocabulary matches · \(examples)")
            .font(.callout)
            .foregroundStyle(WorkbenchTheme.muted)
            .help("Matches use the current built-in vocabulary. Saved results stay unchanged.")
        Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
        Text("Classifier input · \(input.byteCount.formatted()) bytes")
            .font(WorkbenchTheme.mono(13, bold: true))
        Text([record.sourceName, record.relativePath, record.role].filter { !$0.isEmpty }.joined(separator: " · "))
            .font(.callout)
            .foregroundStyle(WorkbenchTheme.muted)
        if input.truncated {
            Text("The classifier read only this prefix. Any incomplete final character is omitted.")
                .font(.callout)
                .foregroundStyle(WorkbenchTheme.muted)
        }
        Text(verbatim: input.text)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("classifier-input")
    }
}

struct ClassificationProgressView: View {
    let progress: LocalInferenceProgress
    let pause: () -> Void
    let resume: () -> Void
    let stop: () -> Void

    private var heading: String {
        switch progress.phase {
        case .tagging: "Classifying"
        case .pausing: "Pausing"
        case .paused: "Paused"
        case .saving: "Saving results"
        case .stopping: "Stopping"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            runControls
            if let timing = progress.timing, progress.total > 1, progress.completed < progress.total,
               progress.phase != .saving && progress.phase != .stopping {
                Text(timing.summary)
                    .font(.callout).foregroundStyle(WorkbenchTheme.muted)
                    .monospacedDigit()
                    .accessibilityIdentifier("qwen-time-left")
                    .help("Estimate from recent messages. Paused time and model loading are excluded. Long messages and saves can change the estimate.")
            }
        }
        .accessibilityIdentifier("classification-progress")
    }

    private var runControls: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text(heading).font(WorkbenchTheme.mono(12, bold: true))
                if progress.total > 0 {
                    Text("\(progress.completed.formatted()) of \(ActivityCount.label(progress.total, "message"))")
                        .font(WorkbenchTheme.mono(11))
                        .foregroundStyle(WorkbenchTheme.muted)
                }
            }
            if progress.total > 0 {
                ProgressView(value: Double(progress.completed), total: Double(progress.total))
                    .accessibilityLabel("Classification progress")
                    .frame(maxWidth: 200)
            } else if progress.phase != .paused {
                ProgressView().controlSize(.small)
            }
            Spacer()
            if progress.phase == .pausing || progress.phase == .paused {
                Button("Resume", systemImage: "play.fill", action: resume)
            } else {
                Button("Pause", systemImage: "pause.fill", action: pause)
                    .disabled(progress.phase != .tagging)
                    .help(progress.timing == nil ? "Pause when the current batch finishes." : "Finish this message, then pause until you resume.")
            }
            Button("Stop", systemImage: "stop.fill", action: stop)
                .disabled(progress.phase == .saving || progress.phase == .stopping)
        }
        .buttonStyle(WorkbenchButtonStyle())
    }
}

/// Gather current labels only when the person opens the sheet. Do not
/// rebuild the distribution on every token or retain a second message list.
struct CurrentTopicsButton: View {
    let contents: VaultContents
    let browse: (String) -> Void
    private struct Distribution: Identifiable {
        let id = UUID()
        let topics: [CurrentTopic]
        let total: Int
    }
    @State private var distribution: Distribution?

    var body: some View {
        Button("Current topics") {
            distribution = Distribution(topics: CurrentTopic.counts(in: contents), total: contents.records.count)
        }
        .buttonStyle(WorkbenchButtonStyle())
        .disabled(contents.records.isEmpty)
        .help("Count messages by their current topic, including your corrections")
        .accessibilityIdentifier("browse-current-topics")
        .sheet(item: $distribution) { snapshot in
            CurrentTopicsView(topics: snapshot.topics, total: snapshot.total) { query in
                distribution = nil
                if let query { browse(query) }
            }
            .background { WindowProtection().frame(width: 0, height: 0) }
        }
    }
}

struct CurrentTopicsView: View {
    let topics: [CurrentTopic]
    let total: Int
    let select: (String?) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Current topics").font(WorkbenchTheme.mono(18,bold:true))
                Spacer()
                Button("Done") { select(nil) }.buttonStyle(WorkbenchButtonStyle()).keyboardShortcut(.cancelAction)
            }
            Text("\(ActivityCount.label(total, "message")) · Includes your corrections. A message with several topics counts once in each. Choose a row to open those messages in Dataset.")
                .font(.callout).foregroundStyle(WorkbenchTheme.muted).fixedSize(horizontal:false,vertical:true)
            ScrollView {
                VStack(spacing:0) {
                    ForEach(topics) { item in
                        Button {
                            select(item.query)
                        } label: {
                            HStack(spacing:10) {
                                Text(verbatim: item.name).frame(width:112,alignment:.leading)
                                GeometryReader { size in
                                    Rectangle().fill(WorkbenchTheme.sky)
                                    Rectangle().fill(WorkbenchTheme.blue)
                                        .frame(width:max(1,size.size.width * CGFloat(item.count) / CGFloat(max(1,total))))
                                }
                                .frame(height:7)
                                Text(item.count.formatted()).monospacedDigit().frame(minWidth:54,alignment:.trailing)
                                Image(systemName:"chevron.right").foregroundStyle(WorkbenchTheme.blue)
                            }
                            .padding(.vertical,8).padding(.horizontal,10).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Show \(item.name), \(ActivityCount.label(item.count, "message"))")
                        Divider()
                    }
                    if topics.isEmpty { Text("No recognized topics.").padding() }
                }
            }.workbenchPanel(shadow:false)
        }
        .padding(18).frame(width:466,height:402)
        .foregroundStyle(WorkbenchTheme.ink).background(WorkbenchTheme.paper)
    }
}
