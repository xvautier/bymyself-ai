import BYMYSELFCore
import SwiftUI
import Combine

/// Position relative to the end of an append-only log. Holding a page freezes
/// its upper bound, never the worker. A fresh unlock gets a new position.
struct ActivityPage: Equatable {
    static let size = 50
    private(set) var index = 0
    private(set) var anchor: Int?
    var following: Bool { anchor == nil }

    private func end(_ count: Int) -> Int { min(count, anchor ?? count) }
    func newCount(_ count: Int) -> Int { count - end(count) }
    func last(_ count: Int) -> Int { max(0, (end(count) - 1) / Self.size) }

    func range(_ count: Int) -> Range<Int> {
        let upper = end(count) - min(index, last(count)) * Self.size
        return max(0, upper - Self.size)..<upper
    }

    mutating func hold(_ count: Int) {
        if following { anchor = count }
    }

    mutating func move(to requested: Int, count: Int) {
        hold(count)
        index = min(max(0, requested), last(count))
    }
}

struct ActivityPager: View {
    let page: ActivityPage
    let count: Int
    let change: (ActivityPage) -> Void

    var body: some View {
        VStack(spacing: 5) {
            Divider()
            HStack(spacing: 8) {
                Button(page.following ? "Hold page" : "Follow latest") {
                    var next = ActivityPage()
                    if page.following { next.hold(count) }
                    change(next)
                }
                .buttonStyle(.link)
                .help("Hold this position while new results arrive. Classification continues.")
                .accessibilityIdentifier("activity-follow")
                Spacer(minLength: 0)
                let unseen = page.newCount(count)
                if unseen > 0 {
                    Text("\(unseen.formatted()) new").lineLimit(1)
                        .font(WorkbenchTheme.mono(11, bold: true))
                }
            }
            .padding(.horizontal, 9)
            if page.last(count) > 0 {
                HStack {
                    Button("Newer") { move(-1) }.disabled(page.index == 0)
                    Spacer(minLength: 2)
                    Text("\(page.index + 1) / \(page.last(count) + 1)")
                        .font(WorkbenchTheme.mono(11))
                        .accessibilityLabel("Page \(page.index + 1) of \(page.last(count) + 1)")
                    Spacer(minLength: 2)
                    Button("Older") { move(1) }.disabled(page.index >= page.last(count))
                }
                .controlSize(.small)
                .padding(.horizontal, 9)
            }
        }
        .padding(.bottom, 7)
    }

    private func move(_ delta: Int) {
        var next = page
        next.move(to: page.index + delta, count: count)
        change(next)
    }
}

/// Keep the one-message preview consistent with full batch counts.
enum ActivityCount {
    static func label(_ count: Int, _ noun: String) -> String {
        "\(count.formatted()) \(noun)\(count == 1 ? "" : "s")"
    }
}

struct EvaluationCounts: Equatable {
    private(set) var total = 0
    private(set) var qwenEvents = 0
    var builtInEvents: Int { total - qwenEvents }
    private(set) var abstained = 0
    private(set) var skipped = 0
    private(set) var rejected = 0
    var tagged: Int { total - abstained - skipped - rejected }

    init(_ events: [LocalInferenceEvent] = []) {
        for event in events { add(event) }
    }

    mutating func add(_ event: LocalInferenceEvent) {
        total += 1
        if event.isQwen { qwenEvents += 1 }
        if event.skipped == true { skipped += 1 }
        else if event.invalidOutput == true { rejected += 1 }
        else if event.tags.isEmpty { abstained += 1 }
    }

    var summary: String {
        ["\(tagged.formatted()) tagged", "\(abstained.formatted()) unclassified",
         rejected > 0 ? "\(rejected.formatted()) rejected" : nil, skipped > 0 ? "\(skipped.formatted()) skipped" : nil]
            .compactMap { $0 }.joined(separator: " · ")
    }
}

/// UI storage is separate from the mutable, encrypted checkpoint snapshot.
/// Append live results without copying the full vault history into SwiftUI.
@MainActor
final class EvaluationLedger: ObservableObject {
    private var rows: [LocalInferenceEvent] = []
    private(set) var counts = EvaluationCounts()
    @Published var page = ActivityPage()
    @Published var selection: UUID?

    var visible: [LocalInferenceEvent] { Array(rows[page.range(rows.count)]) }

    func append(contentsOf events: [LocalInferenceEvent]) {
        guard !events.isEmpty else { return }
        objectWillChange.send()
        rows.append(contentsOf: events)
        for event in events { counts.add(event) }
    }

    func synchronize(_ events: [LocalInferenceEvent]) {
        // Histories grow by appending immutable evaluations. Source removal
        // or a failed checkpoint can shrink one or replace the visible rows.
        if !rows.isEmpty, events.count >= rows.count,
           events.first?.id == rows.first?.id, events[rows.count - 1].id == rows.last?.id {
            guard events.count > rows.count else { return }
            objectWillChange.send()
            let suffix = events.dropFirst(rows.count)
            rows.append(contentsOf: suffix)
            for event in suffix { counts.add(event) }
            return
        }
        if rows.isEmpty && events.isEmpty && page.following && selection == nil { return }
        objectWillChange.send()
        rows = events
        counts = EvaluationCounts(events)
        page = ActivityPage()
        selection = nil
    }
}

/// One unlocked vault (or one visit to the sample). No file URLs, weights or draft objects.
@MainActor
final class ModelActivityLog: ObservableObject {
    let qwen = QwenSession()

    struct Call: Identifiable {
        let id = UUID()
        let number: Int
        let project: String
        let classification: Bool
        let projectRun: UUID?
        var narrative: Bool { !classification && projectRun == nil }
        let started = Date()
        var ended: Date?
        var state = "Loading model"
        var detail: String?
        var comparison: String?
        var passes: [ProjectNarrative.Activity] = []
        var textCleared = false

        // A raw reply can still fail validation. Only the accepted result is a label.
        var label: String? { classification && state == "Completed" ? detail : nil }
        var excerpt: String? {
            guard classification || projectRun != nil, !textCleared, let preview = passes.first?.preview, !preview.isEmpty else { return nil }
            return preview
        }

        var inputTokens: Int { passes.reduce(0) { $0 + $1.inputTokens } }
        var outputTokens: Int { passes.reduce(0) { $0 + $1.outputTokens } }

        mutating func redact() {
            textCleared = true
            passes = passes.map {
                .init(index: $0.index, total: $0.total, prompt: "", inputTokens: $0.inputTokens,
                      response: "", outputTokens: $0.outputTokens, isComplete: $0.isComplete,
                      cleaned: $0.cleaned, truncated: $0.truncated, preview: "")
            }
        }
    }

    let evaluations = EvaluationLedger()
    // Only the call detail panel needs token-by-token changes. Do not publish
    // the backing array or re-diff every row while a response is streaming.
    final class LiveUpdates: ObservableObject {
        let objectWillChange = ObservableObjectPublisher()
    }
    let tokens = LiveUpdates()
    private(set) var calls: [Call] = []
    private(set) var labelCounts: [String: Int] = [:]
    private var lastClassification: Int?
    @Published private(set) var page = ActivityPage()
    @Published private(set) var selection: UUID?
    var preferredDetail: Bool?

    var visible: [Call] { Array(calls[page.range(calls.count)].reversed()) }

    func select(_ id: UUID) {
        guard calls[page.range(calls.count)].contains(where: { $0.id == id }) else { return }
        page.hold(calls.count)
        selection = id
    }

    func display(_ newPage: ActivityPage) {
        selection = nil
        page = newPage
    }

    @Published var keepUntilLock = false {
        didSet {
            if !keepUntilLock {
                for i in calls.indices where calls[i].narrative && calls[i].ended != nil { calls[i].redact() }
            }
        }
    }

    @Published var projectRun: UUID?
    var running: Bool { projectRun != nil || (!calls.isEmpty && calls.last?.ended == nil) }

    func start(project: String, classification: Bool = false, projectRun: UUID? = nil) -> UUID {
        var call = Call(number: (calls.last?.number ?? 0) + 1, project: project,
                        classification: classification, projectRun: projectRun)
        if classification { call.state = "Preparing input" }
        objectWillChange.send()
        calls.append(call)
        return call.id
    }

    func receive(_ pass: ProjectNarrative.Activity, for id: UUID) {
        guard let index = calls.indices.last, calls[index].id == id, calls[index].ended == nil else { return }
        var call = calls[index]
        if call.passes.last?.index == pass.index {
            call.passes[call.passes.count - 1] = pass
        } else {
            call.passes.append(pass)
        }
        call.state = pass.isComplete ? "Checking response" : pass.outputTokens == 0 ? "Reading prompt" : "Generating"
        if page.range(calls.count).contains(index) { tokens.objectWillChange.send() }
        calls[index] = call
    }

    func finish(_ id: UUID, state: String, detail: String? = nil) {
        guard let index = calls.indices.last, calls[index].id == id, calls[index].ended == nil else { return }
        var call = calls[index]
        call.ended = Date()
        call.state = state
        call.detail = detail
        objectWillChange.send()
        if let label = call.label {
            labelCounts[label, default: 0] += 1
            // Compare actual fitted prompts, not equal token counts. Keep
            // only an array index and a short explanation in this session.
            if let previous = lastClassification, calls[previous].label == label,
               let prompt = call.passes.first?.prompt, !prompt.isEmpty,
               let other = calls[previous].passes.first?.prompt, !other.isEmpty {
                let same = prompt.utf8.elementsEqual(other.utf8)
                call.comparison = "Same topic as call \(calls[previous].number.formatted()) · " +
                    (same ? "identical prompt. The original messages may differ." : "different prompt.")
            }
            lastClassification = index
        }
        calls[index] = call
    }

    func closeBrief() {
        if let last = calls.last, last.narrative, last.ended == nil { finish(last.id, state: "Canceled") }
        if !keepUntilLock {
            objectWillChange.send()
            for i in calls.indices where calls[i].narrative && !calls[i].textCleared { calls[i].redact() }
        }
    }

    func reset() {
        qwen.reset()
        evaluations.synchronize([])
        preferredDetail = nil
        projectRun = nil
        clear()
    }

    // An evidence change invalidates earlier sources. A completed project
    // review may keep only its own calls for inspection in the same unlock.
    func clear(keepingProjectRun run: UUID? = nil) {
        display(ActivityPage())
        if let run { calls.removeAll { $0.projectRun != run } }
        else { calls.removeAll() }
        labelCounts.removeAll()
        lastClassification = nil
        keepUntilLock = false
    }
}

struct ModelActivityButton: View {
    @ObservedObject var log: ModelActivityLog
    let classifying: Bool
    @Binding var showing: Bool

    var body: some View {
        Button {
            showing.toggle()
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "waveform.path.ecg")
                Text("Model Activity")
                ActivityBadge(session: log.qwen, active: classifying || log.running)
            }
        }
        .buttonStyle(WorkbenchButtonStyle(prominent: showing))
        .help("See the local classifier and language model inputs and outputs")
        .keyboardShortcut("a", modifiers: [.command, .shift])
        .accessibilityIdentifier("model-activity")
    }
}

private struct ActivityBadge: View {
    @ObservedObject var session: QwenSession
    let active: Bool

    var body: some View {
        if active || session.progress != nil {
            Text("LIVE").font(WorkbenchTheme.mono(10, bold: true))
        }
    }
}

/// The workspace stays mounted underneath so inspecting a live generation cannot cancel it.
struct ModelActivityView<Classifier: View>: View {
    @ObservedObject var log: ModelActivityLog
    @ObservedObject private var evaluations: EvaluationLedger
    let sampleCounts: EvaluationCounts?
    @State private var explain = false
    private var counts: EvaluationCounts { sampleCounts ?? evaluations.counts }
    let sample: Bool
    let controls: QwenControls
    let close: () -> Void
    @ViewBuilder var classifier: (@escaping () -> Void) -> Classifier
    @State private var localLLM: Bool

    init(log: ModelActivityLog, sampleCounts: EvaluationCounts? = nil, sample: Bool = false, preferLLM: Bool,
         controls: QwenControls, close: @escaping () -> Void,
         @ViewBuilder classifier: @escaping (@escaping () -> Void) -> Classifier) {
        self.log = log
        self.evaluations = log.evaluations
        self.sampleCounts = sampleCounts
        self.sample = sample
        self.controls = controls
        self.close = close
        self.classifier = classifier
        _localLLM = State(initialValue: preferLLM || (log.preferredDetail ?? !log.calls.isEmpty))
    }

    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 16) {
                Picker("Model activity", selection: $localLLM) {
                    Text("Evaluations (\(counts.total.formatted()))").tag(false)
                    Text("Local LLM (\(log.calls.count.formatted()))").tag(true)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
                Spacer()
                Button("How counts work", systemImage:"info.circle") { explain.toggle() }
                    .buttonStyle(.plain)
                    .foregroundStyle(WorkbenchTheme.blue)
                    .accessibilityIdentifier("activity-explain-counts")
                    .popover(isPresented: $explain) {
                        VStack(alignment: .leading,spacing:10) {
                            Text("Messages and model calls").font(WorkbenchTheme.mono(16,bold:true))
                            Text("\(ActivityCount.label(controls.count, "message")) · \(controls.pending.formatted()) left for Qwen")
                                .font(.headline)
                            Text("The pending count uses the most recent saved results. A built-in topic does not count as a Qwen result. Messages with manual corrections are skipped.")
                            if controls.corrected > 0 {
                                Text(ActivityCount.label(controls.corrected, "manual correction")).font(.callout)
                            }
                            Divider()
                            Text(ActivityCount.label(counts.total, "evaluation")).font(.headline)
                            Text("\(counts.builtInEvents.formatted()) built-in · \(counts.qwenEvents.formatted()) Qwen")
                            Text("A message can be checked several times. History includes retries, rejected labels and skipped messages.")
                            Divider()
                            Text("\(ActivityCount.label(log.calls.count, "Qwen call")) in this log").font(.headline)
                            Text("Local LLM shows topic, project and narrative calls this session. Clearing or locking empties the log. Built-in tagging makes no Qwen calls.")
                            Button("Done") { explain = false }.buttonStyle(WorkbenchButtonStyle())
                        }
                        .fixedSize(horizontal:false,vertical:true).padding(16).frame(width:370)
                    }
                Button("Back", systemImage: "arrow.backward", action: close)
                    .buttonStyle(WorkbenchButtonStyle())
            }
            if !sample && controls.count > 0 {
                HStack(spacing: 6) {
                    Text("\(ActivityCount.label(controls.count, "message")) · \(controls.pending.formatted()) left for Qwen")
                    Spacer()
                    Text("\(counts.builtInEvents.formatted()) built-in · \(ActivityCount.label(counts.qwenEvents, "Qwen evaluation"))")
                }
                .font(.caption).foregroundStyle(WorkbenchTheme.muted)
                .accessibilityIdentifier("activity-coverage")
                .help("Pending updates after each saved batch. Evaluation counts include repeated checks of the same messages.")
            }
            if localLLM {
                LanguageModelHistory(log: log, tokens: log.tokens, sample: sample, controls: controls)
            } else {
                classifier { localLLM = true }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(WorkbenchTheme.paper)
        .onChange(of: localLLM) { _, selected in log.preferredDetail = selected }
    }
}

private struct EmptyQwenHistory: View {
    @ObservedObject var session: QwenSession
    let installed: Bool
    let available: Int
    let total: Int
    let sample: Bool

    var body: some View {
        let ready = installed || session.file != nil
        let loading = session.progress != nil
        let title = loading ? "Preparing the first prompt" : total == 0 ? "No messages yet" :
            available == 0 ? "All messages have manual topics" :
            ready ? "No calls to show" : "One model for both tasks"
        let help = loading ? "The prompt will appear as soon as the local model starts reading it." :
            total == 0 ? "Import a conversation in Dataset to classify it." :
            available == 0 ? "Remove a correction in Dataset to classify that message again." :
            ready ? "Choose Try one to classify a message. This log shows Qwen calls from this session." :
            "Install Qwen once for classification and narrative drafts. Processing begins only when you start it."
        WorkbenchEmpty(title: title, message: help + (sample ? " Sample results clear on exit." : ""),
                       symbol: loading ? "hourglass" : ready ? "text.bubble" : "internaldrive")
    }
}

struct LanguageModelHistory: View {
    @ObservedObject var log: ModelActivityLog
    @ObservedObject var tokens: ModelActivityLog.LiveUpdates
    @EnvironmentObject private var installation: ModelInstallation
    let sample: Bool
    let controls: QwenControls?

    private var labelSummary: String {
        let labels = log.labelCounts.sorted {
            $0.value == $1.value ? $0.key < $1.key : $0.value > $1.value
        }
        return labels.map { "\($0.key) \($0.value.formatted())" }.joined(separator: "  ·  ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Qwen2.5 1.5B Instruct").font(WorkbenchTheme.mono(15, bold: true))
                Spacer()
                if controls != nil {
                    Toggle(sample ? "Keep narrative text until exit" : "Keep narrative text until lock", isOn: $log.keepUntilLock)
                        .toggleStyle(.checkbox)
                        .help("Retain narrative prompts and responses in memory after closing a brief. Topic and project prompts clear on lock.")
                }
                ClearActivityButton(session: log.qwen, log: log)
            }
            .padding(.horizontal, 14).padding(.vertical, 9)
            Divider()
            if let controls, log.projectRun == nil {
                controls
                Divider()
            }
            if log.calls.isEmpty && (controls == nil || log.projectRun != nil) {
                WorkbenchEmpty(title: log.projectRun != nil ? "Preparing project checks" : "No model calls in this log",
                               message: "When you scan with Qwen, each proposed conversation sent to the model appears here. Keyword checks do not call Qwen.",
                               symbol: "text.bubble")
            } else if log.calls.isEmpty, let controls {
                EmptyQwenHistory(session: log.qwen, installed: installation.url != nil,
                                 available: controls.count - controls.corrected, total: controls.count, sample: sample)
                    .frame(maxWidth: 510)
                    .frame(maxWidth: .infinity)
            } else {
                if !log.labelCounts.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text("Labels in this log  ·  \(labelSummary)")
                            .font(WorkbenchTheme.mono(12, bold: true))
                            .padding(.horizontal, 14).padding(.vertical, 7)
                            .textSelection(.enabled)
                            .accessibilityIdentifier("classification-label-counts")
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .background(WorkbenchTheme.sky)
                    Divider()
                }
                let visible = log.visible
                HSplitView {
                    VStack(spacing: 0) {
                        ScrollViewReader { reader in
                            let selection = Binding<UUID?>(
                                get: { log.selection },
                                set: { if let id = $0 { log.select(id) } }
                            )
                            List(selection: selection) {
                                ForEach(visible) { call in
                                    row(call).tag(call.id)
                                }
                            }
                            .listStyle(.plain)
                            .scrollContentBackground(.hidden)
                            .onAppear {
                                if let id = log.selection { reader.scrollTo(id, anchor: .center) }
                            }
                            .onChange(of: visible.first?.id) { _, newest in
                                if log.selection == nil, let newest { reader.scrollTo(newest, anchor: .top) }
                            }
                            ActivityPager(page: log.page, count: log.calls.count) { next in
                                log.display(next)
                                if next.following, let id = log.calls.last?.id { reader.scrollTo(id, anchor: .top) }
                            }
                        }
                    }
                    .frame(minWidth: 220, idealWidth: 265, maxWidth: 330)
                    if let call = visible.first(where: { $0.id == log.selection }) ?? visible.first {
                        details(call).id(call.id)
                    }
                }
            }
        }
        .workbenchPanel()
    }

    private func row(_ call: ModelActivityLog.Call) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(verbatim: call.label ?? (call.projectRun != nil ? call.detail : nil) ?? call.state)
                    .font(WorkbenchTheme.mono(13, bold: true))
                    .lineLimit(1)
                Spacer(minLength: 6)
                Text("#\(call.number.formatted())").font(WorkbenchTheme.mono(11))
            }
            Text(verbatim: call.excerpt ?? call.project)
                .font(.callout).lineLimit(2)
            HStack {
                Text("\(call.inputTokens) in · \(call.outputTokens) out")
                Spacer(minLength: 6)
                Text(call.started, style: .time)
            }
            .font(WorkbenchTheme.mono(11))
            .lineLimit(1)
        }
        .padding(.vertical, 5)
        .help(call.project)
        .accessibilityElement(children: .combine)
    }

    private func details(_ call: ModelActivityLog.Call) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let label = call.label {
                    Label(label, systemImage: "tag")
                        .font(WorkbenchTheme.mono(19, bold: true))
                        .accessibilityIdentifier("classification-label")
                }
                Text(verbatim: call.project)
                    .font(WorkbenchTheme.mono(call.classification ? 12 : 19, bold: true))
                    .lineLimit(2).truncationMode(.middle)
                    .help(call.project)
                Text("\(call.started.formatted(date: .abbreviated, time: .standard)) · \(call.state)")
                    .font(.callout).foregroundStyle(WorkbenchTheme.muted)
                if let comparison = call.comparison {
                    Text(verbatim: comparison).font(.callout.weight(.medium))
                        .foregroundStyle(WorkbenchTheme.blue)
                        .accessibilityIdentifier("classification-prompt-comparison")
                }
                if call.label == nil, let detail = call.detail { Text(verbatim: detail).font(.callout) }
                if call.textCleared {
                    Text("The prompt and response text was cleared. Only activity details remain.")
                } else if !call.passes.isEmpty {
                    Text(call.projectRun != nil ? "Project check · A Qwen reply is a suggestion. Inspect the exact evidence before including a chat. Prompts and replies clear on lock or Clear." :
                           call.classification ? "Output is restricted to one known topic or Unclassified. Cleared on lock or Clear." :
                            "Raw model output before draft and citation checks. Text stays in memory only.")
                        .font(.callout).foregroundStyle(WorkbenchTheme.muted)
                }
                ForEach(call.passes.reversed(), id: \.index) { pass in
                    Divider()
                    Text("Pass \(pass.index) of \(pass.total) · \(pass.inputTokens) input · \(ActivityCount.label(pass.outputTokens, "output token"))")
                        .font(WorkbenchTheme.mono(12, bold: true))
                    if !call.textCleared {
                        Text("Response").font(WorkbenchTheme.mono(13, bold: true))
                        Text(verbatim: pass.response.isEmpty
                             ? (call.ended == nil && !pass.isComplete ? "Waiting for the first token…" : "No text returned.")
                             : pass.response)
                            .fixedSize(horizontal: false, vertical: true)
                        HStack {
                            Text("Exact prompt").font(WorkbenchTheme.mono(13, bold: true))
                            if pass.cleaned || pass.truncated {
                                Text([pass.cleaned ? "Wrapper removed" : nil, pass.truncated ? "Input shortened" : nil]
                                    .compactMap { $0 }.joined(separator: " · "))
                                    .font(.caption)
                                    .foregroundStyle(WorkbenchTheme.muted)
                            }
                        }
                        Text(verbatim: pass.prompt)
                            .font(.system(.callout, design: .monospaced))
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(10).background(WorkbenchTheme.sky)
                    }
                }
            }
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
        .frame(minWidth: 330, maxWidth: .infinity, maxHeight: .infinity)
    }
}

private struct ClearActivityButton: View {
    @ObservedObject var session: QwenSession
    @ObservedObject var log: ModelActivityLog

    var body: some View {
        Button("Clear") { log.clear() }
            .buttonStyle(WorkbenchButtonStyle())
            .disabled(log.running || log.calls.isEmpty || session.progress != nil)
    }
}
