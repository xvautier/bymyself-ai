import BYMYSELFCore
import SwiftUI

struct ClassificationView: View {
    @ObservedObject var model: DatasetModel
    @EnvironmentObject private var installation: ModelInstallation
    let contents: VaultContents

    @Binding var selectedEventID: UUID?
    let showQwen: () -> Void
    @State private var showMap = false

    private var enabled: Bool { contents.localInferenceEnabled == true }
    private var progress: LocalInferenceProgress? { model.localInferenceProgress }
    private var events: [LocalInferenceEvent] {
        model.localInferenceWorkingHistory ?? contents.inferenceEvents ?? []
    }

    var body: some View {
        VStack(spacing: 14) {
            controls
            ClassifierHistory(contents: contents, events: events, active: progress != nil,
                              selectedEventID: $selectedEventID, showMap: { showMap = true })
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
                if progress == nil {
                    if enabled {
                        Button("Turn off", action: model.disableLocalInference)
                            .help("Turn off local classification")
                    }
                    if !events.isEmpty || contents.recordTags?.isEmpty == false {
                        Button("Reclassify All") {
                            if model.startLocalInference(reclassifyAll: true) { selectedEventID = nil }
                        }
                        .help("Recheck every interaction and append the results to classification history")
                        .disabled(contents.records.isEmpty)
                    }
                    let pending = model.hasPendingLocalInference(in: contents)
                    if pending || contents.records.isEmpty {
                        Button(enabled ? "Classify new records" : "Start classification") {
                            if model.startLocalInference() { selectedEventID = nil }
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
            } else {
                HStack(spacing: 12) {
                    Text(enabled ? "Classification enabled" : "Classification off")
                        .font(WorkbenchTheme.mono(12, bold: true))
                        .accessibilityIdentifier("classification-state")
                    Text("Built-in tagging uses a statistical classifier.")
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
            InferenceMapView(model: model, records: contents.records, tags: contents.recordTags ?? [:], projects: [])
        }
        .frame(minWidth: 720, idealWidth: 900, minHeight: 450, idealHeight: 570)
        .background(WorkbenchTheme.paper)
        .background { WindowProtection().frame(width: 0, height: 0) }
    }
}

/// The same classifier log is available in the vault and in the isolated sample.
struct ClassifierHistory: View {
    let contents: VaultContents
    let events: [LocalInferenceEvent]
    let active: Bool
    @Binding var selectedEventID: UUID?
    var showMap: (() -> Void)? = nil

    @State private var recordsByID: [String: InteractionRecord] = [:]
    @State private var historyPage = 0
    @State private var historyAnchor: Int?
    private let historyPageSize = 50

    private var historyCount: Int { min(historyAnchor ?? events.count, events.count) }
    private var lastHistoryPage: Int { max(0, (historyCount - 1) / historyPageSize) }

    private var visibleEvents: ReversedCollection<ArraySlice<LocalInferenceEvent>> {
        let end = historyCount - min(historyPage, lastHistoryPage) * historyPageSize
        return events[max(0, end - historyPageSize)..<end].reversed()
    }

    private var currentEvent: LocalInferenceEvent? {
        if let selectedEventID, let event = events.first(where: { $0.id == selectedEventID }) {
            return event
        }
        return visibleEvents.first
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text("Classification history").font(WorkbenchTheme.mono(16, bold: true))
                    .accessibilityAddTraits(.isHeader)
                let abstained = events.lazy.filter { $0.tags.isEmpty && $0.invalidOutput != true && $0.skipped != true }.count
                let rejected = events.lazy.filter { $0.invalidOutput == true }.count
                let skipped = events.lazy.filter { $0.skipped == true }.count
                let tagged = events.count - abstained - rejected - skipped
                let totals = ["\(tagged.formatted()) tagged", "\(abstained.formatted()) unclassified",
                              rejected > 0 ? "\(rejected) rejected" : nil, skipped > 0 ? "\(skipped) skipped" : nil]
                    .compactMap { $0 }.joined(separator: " · ")
                Text(totals)
                    .font(WorkbenchTheme.mono(11)).foregroundStyle(WorkbenchTheme.muted)
                    .accessibilityLabel("\(events.count) evaluations, \(totals)")
                Spacer(minLength: 0)
                if selectedEventID != nil || historyAnchor != nil {
                    Button("Follow Latest") { showHistoryPage(0) }
                        .buttonStyle(WorkbenchButtonStyle())
                }
                if let showMap, contents.recordTags?.values.contains(where: { !$0.isEmpty }) == true {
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
                    VStack(spacing: 0) {
                        eventList
                        if lastHistoryPage > 0 { historyPaging }
                    }
                    .frame(minWidth: 270, idealWidth: 370, maxWidth: 470)
                    if let event = currentEvent {
                        details(for: event).id(event.id)
                            .frame(minWidth: 310, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .workbenchPanel()
        .onChange(of: contents.records, initial: true) { _, records in
            recordsByID = Dictionary(records.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        }
        .onChange(of: active) { _, running in
            if running { showHistoryPage(0) }
        }
        .onChange(of: events.count) { previous, count in
            if !active, count > previous, selectedEventID == nil { showHistoryPage(0) }
        }
    }

    private var eventList: some View {
        ScrollViewReader { reader in
            List(selection: $selectedEventID) {
                ForEach(visibleEvents) { event in
                    eventRow(event).tag(event.id).id(event.id)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .onChange(of: visibleEvents.first?.id) { _, latest in
                if selectedEventID == nil, let latest { reader.scrollTo(latest, anchor: .top) }
            }
            .onChange(of: selectedEventID) { _, selection in
                if selection != nil {
                    if historyAnchor == nil { historyAnchor = events.count }
                } else {
                    if historyPage == 0 { historyAnchor = nil }
                    if let latest = visibleEvents.first?.id { reader.scrollTo(latest, anchor: .top) }
                }
            }
        }
    }

    private var historyPaging: some View {
        VStack(spacing: 0) {
            Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
            HStack {
                Button("Newer") { showHistoryPage(historyPage - 1) }
                    .buttonStyle(WorkbenchButtonStyle())
                    .disabled(historyPage == 0)
                Spacer()
                Text("\(min(historyPage, lastHistoryPage) + 1) of \(lastHistoryPage + 1)")
                    .font(WorkbenchTheme.mono(11))
                Spacer()
                Button("Older") { showHistoryPage(historyPage + 1) }
                    .buttonStyle(WorkbenchButtonStyle())
                    .disabled(historyPage >= lastHistoryPage)
            }
            .padding(8)
        }
    }

    private func showHistoryPage(_ page: Int) {
        let next = min(max(0, page), lastHistoryPage)
        historyAnchor = next == 0 ? nil : historyAnchor ?? events.count
        historyPage = next
        selectedEventID = nil
    }

    private func outcome(_ event: LocalInferenceEvent) -> String {
        if event.skipped == true { return "Skipped · no message" }
        if event.invalidOutput == true { return "Rejected · prior tags unchanged" }
        return event.tags.isEmpty ? "Unclassified" : event.tags.joined(separator: " · ")
    }

    private func eventRow(_ event: LocalInferenceEvent) -> some View {
        let record = recordsByID[event.recordID]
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

    private func details(for event: LocalInferenceEvent) -> some View {
        let record = recordsByID[event.recordID]
        return ScrollView {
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
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text(heading).font(WorkbenchTheme.mono(12, bold: true))
                if progress.total > 0 {
                    Text("\(progress.completed.formatted()) of \(progress.total.formatted()) records")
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
            }
            Button("Stop", systemImage: "stop.fill", action: stop)
                .disabled(progress.phase == .saving || progress.phase == .stopping)
        }
        .buttonStyle(WorkbenchButtonStyle())
        .accessibilityIdentifier("classification-progress")
    }
}
