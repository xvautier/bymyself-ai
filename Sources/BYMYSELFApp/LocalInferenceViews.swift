import BYMYSELFCore
import SwiftUI

struct ClassificationView: View {
    @ObservedObject var model: DatasetModel
    let contents: VaultContents

    @Binding var selectedEventID: UUID?
    @State private var recordsByID: [String: InteractionRecord] = [:]
    @State private var historyPage = 0
    @State private var historyAnchor: Int?
    @State private var showMap = false

    private let historyPageSize = 50

    private var enabled: Bool { contents.localInferenceEnabled == true }
    private var progress: LocalInferenceProgress? { model.localInferenceProgress }
    private var events: [LocalInferenceEvent] {
        model.localInferenceWorkingHistory ?? contents.inferenceEvents ?? []
    }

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
        VStack(spacing: 14) {
            controls
            results
            if let message = model.failure ?? model.status {
                Text(message)
                    .font(.callout)
                    .foregroundStyle(model.failure == nil ? WorkbenchTheme.muted : WorkbenchTheme.error)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .onChange(of: contents.records, initial: true) { _, records in
            recordsByID = Dictionary(records.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        }
        .onChange(of: model.contents == nil) { _, locked in
            if locked { showMap = false }
        }
        .sheet(isPresented: $showMap) { map }
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack(alignment: .top, spacing: 14) {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Classification").font(WorkbenchTheme.mono(25, bold: true))
                    Text("Apply topic labels to vault text on this Mac.")
                        .font(.callout)
                        .foregroundStyle(WorkbenchTheme.muted)
                }
                Spacer(minLength: 10)
                if progress == nil {
                    if enabled {
                        Button("Turn off", action: model.disableLocalInference)
                            .buttonStyle(WorkbenchButtonStyle())
                            .help("Turn off local classification")
                            .disabled(model.busy)
                    }
                    Button(enabled ? "Classify new records" : "Start classification") {
                        model.startLocalInference()
                    }
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
                    .disabled(model.busy || (enabled && !model.hasPendingLocalInference(in: contents)))
                }
            }
            if let progress {
                ClassificationProgressView(progress: progress, pause: model.pauseLocalInference,
                                           resume: model.resumeLocalInference, stop: model.stopLocalInference)
            } else {
                Text(enabled ? "Classification enabled" : "Classification off")
                    .font(WorkbenchTheme.mono(12, bold: true))
                    .foregroundStyle(WorkbenchTheme.muted)
                    .accessibilityIdentifier("classification-state")
            }
        }
        .padding(16)
        .workbenchPanel()
    }

    private var results: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text("Classification history").font(WorkbenchTheme.mono(16, bold: true))
                    .accessibilityAddTraits(.isHeader)
                Text(events.count.formatted())
                    .font(WorkbenchTheme.mono(12)).foregroundStyle(WorkbenchTheme.muted)
                    .accessibilityLabel("\(events.count) evaluations")
                Spacer(minLength: 0)
                if selectedEventID != nil || historyPage > 0 {
                    Button("Follow Latest") { showHistoryPage(0) }
                        .buttonStyle(WorkbenchButtonStyle())
                }
                if contents.recordTags?.values.contains(where: { !$0.isEmpty }) == true {
                    Button("Data Map") { showMap = true }
                        .buttonStyle(WorkbenchButtonStyle())
                }
            }
            .padding(.horizontal, 15)
            .padding(.vertical, 9)
            Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
            if events.isEmpty {
                WorkbenchEmpty(
                    title: progress != nil ? "Waiting for the first evaluation" : "No evaluations yet",
                    message: progress != nil ? nil : enabled
                        ? "Import interactions, then choose Classify new records."
                        : "Start classification to see each evaluation here.",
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
                        details(for: event)
                            .frame(minWidth: 310, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .workbenchPanel()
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
                if selection == nil, let latest = visibleEvents.first?.id { reader.scrollTo(latest, anchor: .top) }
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

    private func eventRow(_ event: LocalInferenceEvent) -> some View {
        let record = recordsByID[event.recordID]
        return VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text(record?.sourceName ?? "Removed interaction")
                    .font(WorkbenchTheme.mono(12, bold: true))
                    .lineLimit(1)
                Spacer(minLength: 8)
                Text("\(event.inputTokens.formatted()) tokens")
                    .font(WorkbenchTheme.mono(11))
                    .lineLimit(1)
            }
            if let record {
                Text(String(record.text.prefix(200))).font(.callout).lineLimit(1)
            }
            Text(event.tags.isEmpty ? "Unclassified" : event.tags.joined(separator: " · "))
                .font(WorkbenchTheme.mono(11, bold: !event.tags.isEmpty))
                .lineLimit(1)
        }
        .padding(.vertical, 5)
        .accessibilityElement(children: .combine)
    }

    private func details(for event: LocalInferenceEvent) -> some View {
        let record = recordsByID[event.recordID]
        return ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(record?.role.capitalized ?? "Evaluation")
                    .font(WorkbenchTheme.mono(20, bold: true))
                VStack(alignment: .leading, spacing: 6) {
                    if let record {
                        Text(record.sourceName).font(WorkbenchTheme.mono(12, bold: true))
                        if !record.relativePath.isEmpty {
                            Text(record.relativePath)
                                .font(WorkbenchTheme.mono(11))
                                .foregroundStyle(WorkbenchTheme.muted)
                        }
                    }
                    Text("\(event.timestamp.formatted(date: .abbreviated, time: .standard)) · \(event.inputTokens.formatted()) input tokens")
                        .font(WorkbenchTheme.mono(11))
                        .foregroundStyle(WorkbenchTheme.muted)
                }
                Text(event.tags.isEmpty ? "Unclassified" : event.tags.joined(separator: " · "))
                    .font(WorkbenchTheme.mono(12, bold: true))
                    .padding(.vertical, 5)
                    .padding(.horizontal, 7)
                    .background(WorkbenchTheme.sky)
                    .overlay { Rectangle().strokeBorder(WorkbenchTheme.rule) }
                if let record {
                    Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
                    Text(record.text).frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Text("This interaction is no longer in the vault.")
                        .font(.callout).foregroundStyle(WorkbenchTheme.muted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
            .padding(16)
        }
        .background(WorkbenchTheme.panel)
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

private struct ClassificationProgressView: View {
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
