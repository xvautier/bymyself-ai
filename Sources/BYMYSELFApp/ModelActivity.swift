import BYMYSELFCore
import SwiftUI

/// One unlocked vault (or one visit to the sample). No file URLs, weights or draft objects.
@MainActor
final class ModelActivityLog: ObservableObject {
    let qwen = QwenSession()

    struct Call: Identifiable {
        let id = UUID()
        let number: Int
        let project: String
        let classification: Bool
        let started = Date()
        var ended: Date?
        var state = "Loading model"
        var detail: String?
        var passes: [ProjectNarrative.Activity] = []
        var textCleared = false

        // A raw reply can still fail validation. Only the accepted result is a label.
        var label: String? { classification && state == "Completed" ? detail : nil }
        var excerpt: String? {
            guard classification, !textCleared, let preview = passes.first?.preview, !preview.isEmpty else { return nil }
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

    @Published private(set) var calls: [Call] = []
    // Count once per finished classification instead of scanning the log on every token.
    @Published private(set) var labelCounts: [String: Int] = [:]
    @Published var keepUntilLock = false {
        didSet {
            if !keepUntilLock {
                for i in calls.indices where !calls[i].classification && calls[i].ended != nil { calls[i].redact() }
            }
        }
    }

    var running: Bool { !calls.isEmpty && calls.last?.ended == nil }

    func start(project: String, classification: Bool = false) -> UUID {
        var call = Call(number: calls.count + 1, project: project, classification: classification)
        if classification { call.state = "Preparing input" }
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
        calls[index] = call
    }

    func finish(_ id: UUID, state: String, detail: String? = nil) {
        guard let index = calls.indices.last, calls[index].id == id, calls[index].ended == nil else { return }
        var call = calls[index]
        call.ended = Date()
        call.state = state
        call.detail = detail
        if let label = call.label { labelCounts[label, default: 0] += 1 }
        calls[index] = call
    }

    func closeBrief() {
        if let last = calls.last, !last.classification, last.ended == nil { finish(last.id, state: "Canceled") }
        if !keepUntilLock {
            for i in calls.indices where !calls[i].classification && !calls[i].textCleared { calls[i].redact() }
        }
    }

    func reset() {
        qwen.reset()
        clear()
    }

    func clear() {
        calls.removeAll()
        labelCounts.removeAll()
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
                if classifying || log.running || log.qwen.progress != nil {
                    Text("LIVE").font(WorkbenchTheme.mono(10, bold: true))
                }
            }
        }
        .buttonStyle(WorkbenchButtonStyle(prominent: showing))
        .help("See the local classifier and language model inputs and outputs")
        .keyboardShortcut("a", modifiers: [.command, .shift])
        .accessibilityIdentifier("model-activity")
    }
}

/// The workspace stays mounted underneath so inspecting a live generation cannot cancel it.
struct ModelActivityView<Classifier: View>: View {
    @ObservedObject var log: ModelActivityLog
    let eventCount: Int
    let sample: Bool
    let controls: QwenControls
    let close: () -> Void
    @ViewBuilder var classifier: (@escaping () -> Void) -> Classifier
    @State private var localLLM: Bool

    init(log: ModelActivityLog, eventCount: Int, sample: Bool = false, preferLLM: Bool,
         controls: QwenControls, close: @escaping () -> Void,
         @ViewBuilder classifier: @escaping (@escaping () -> Void) -> Classifier) {
        self.log = log
        self.eventCount = eventCount
        self.sample = sample
        self.controls = controls
        self.close = close
        self.classifier = classifier
        _localLLM = State(initialValue: preferLLM)
    }

    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 16) {
                Picker("Model activity", selection: $localLLM) {
                    Text("Evaluations (\(eventCount.formatted()))").tag(false)
                    Text("Local LLM (\(log.calls.count.formatted()))").tag(true)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
                Spacer()
                Button("Back", systemImage: "arrow.backward", action: close)
                    .buttonStyle(WorkbenchButtonStyle())
            }
            if localLLM {
                LanguageModelHistory(log: log, sample: sample, controls: controls)
            } else {
                classifier { localLLM = true }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(WorkbenchTheme.paper)
    }
}

private struct LanguageModelHistory: View {
    @ObservedObject var log: ModelActivityLog
    @EnvironmentObject private var installation: ModelInstallation
    let sample: Bool
    let controls: QwenControls
    @State private var selection: Int?

    private var selected: ModelActivityLog.Call? {
        if let selection, log.calls.indices.contains(selection - 1) { return log.calls[selection - 1] }
        return log.calls.last
    }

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
                Toggle(sample ? "Keep narrative text until exit" : "Keep narrative text until lock", isOn: $log.keepUntilLock)
                    .toggleStyle(.checkbox)
                    .help("Retain narrative prompts and responses in memory after closing a brief. Classification text always clears on lock.")
                Button("Clear") { log.clear(); selection = nil }
                    .buttonStyle(WorkbenchButtonStyle())
                    .disabled(log.running || log.calls.isEmpty || log.qwen.progress != nil)
            }
            .padding(.horizontal, 14).padding(.vertical, 9)
            Divider()
            controls
            Divider()
            if log.calls.isEmpty {
                let ready = installation.url != nil || log.qwen.file != nil
                WorkbenchEmpty(title: ready ? "No calls to show" : "One model for both tasks",
                               message: ready
                                   ? "Choose Try one to classify a message. Each prompt and response appears here as Qwen runs."
                                   : "Install Qwen once for classification and narrative drafts. Processing begins only when you start it.",
                               symbol: ready ? "text.bubble" : "internaldrive")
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
                HSplitView {
                    VStack(spacing: 0) {
                        ScrollViewReader { reader in
                            List(selection: $selection) {
                                ForEach(log.calls.reversed()) { call in
                                    row(call).id(call.id).tag(call.number)
                                }
                            }
                            .listStyle(.plain)
                            .scrollContentBackground(.hidden)
                            .onChange(of: log.calls.last?.id) { _, newest in
                                if selection == nil, let newest { reader.scrollTo(newest, anchor: .top) }
                            }
                            if selection != nil {
                                Button("Follow latest") {
                                    selection = nil
                                    if let newest = log.calls.last { reader.scrollTo(newest.id, anchor: .top) }
                                }
                                .buttonStyle(WorkbenchButtonStyle()).padding(6)
                            }
                        }
                    }
                    .frame(minWidth: 195, idealWidth: 245, maxWidth: 330)
                    if let call = selected { details(call).id(call.id) }
                }
            }
        }
        .workbenchPanel()
    }

    private func row(_ call: ModelActivityLog.Call) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(verbatim: call.label ?? call.state)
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
                if call.label == nil, let detail = call.detail { Text(verbatim: detail).font(.callout) }
                if call.textCleared {
                    Text("The prompt and response text was cleared. Only activity details remain.")
                } else if !call.passes.isEmpty {
                    Text(call.classification ? "Output is restricted to one known topic or Unclassified. Cleared on lock or Clear." : "Raw model output before draft and citation checks. Text stays in memory only.")
                        .font(.callout).foregroundStyle(WorkbenchTheme.muted)
                }
                ForEach(call.passes.reversed(), id: \.index) { pass in
                    Divider()
                    Text("Pass \(pass.index) of \(pass.total) · \(pass.inputTokens) input · \(pass.outputTokens) output tokens")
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
