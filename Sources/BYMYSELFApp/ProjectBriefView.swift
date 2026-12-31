import AppKit
import BYMYSELFCore
import SwiftUI

struct ProjectBriefView: View {
    let project: LocalProject
    let contents: VaultContents
    let model: DatasetModel?
    let activity: ModelActivityLog
    let cancel: () -> Void

    private enum Section { case highlights, timeline, narrative }
    @State private var section = Section.highlights
    @StateObject private var narrative = ProjectNarrativeSession()
    @State private var brief: ProjectBrief.Result?
    @State private var failed = false
    @State private var source: ProjectSource?
    @State private var sourceUnavailable = false

    var body: some View {
        VStack {
            if failed {
                WorkbenchEmpty(title: "Couldn’t build this brief", message: "Return to the records and try again.",
                               symbol: "exclamationmark.triangle")
            } else if let brief {
                report(brief)
            } else {
                VStack(spacing: 12) {
                    ProgressView("Building project brief on this device…")
                    Button("Cancel", role: .cancel, action: cancel)
                        .buttonStyle(WorkbenchButtonStyle())
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task {
            guard brief == nil, !failed else { return }
            let worker = Task.detached(priority: .userInitiated) { [project, contents] in
                try ProjectBrief.build(project: project, in: contents)
            }
            do {
                let result = try await withTaskCancellationHandler {
                    try await worker.value
                } onCancel: {
                    worker.cancel()
                }
                try Task.checkCancellation()
                brief = result
                model?.rememberBrief(result, project: project, snapshot: contents)
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
        .onDisappear {
            narrative.unload()
            activity.closeBrief()
            source = nil
            sourceUnavailable = false
            brief = nil
        }
        .sheet(item: $source) { source in
            ProjectSourceSheet(source: source, backLabel: section == .narrative ? "Back to narrative" : "Back to brief")
        }
        .alert("This passage is no longer available.", isPresented: $sourceUnavailable) {
            Button("Show Records", action: cancel)
        }
    }

    private struct Entry: Identifiable {
        var id: String { primary.id }
        let group: ProjectBrief.Group
        let primary: ProjectBrief.Citation
    }

    // Keep a citation's number stable when the reader switches between views.
    private func sourceNumbers(_ result: ProjectBrief.Result) -> [String: Int] {
        var numbers: [String: Int] = [:]
        for group in result.timeline + result.highlights {
            for citation in group.sources where numbers[citation.id] == nil {
                numbers[citation.id] = numbers.count + 1
            }
        }
        return numbers
    }

    private var briefSelector: some View {
        Picker("Brief view", selection: $section) {
            Text("Highlights").tag(Section.highlights)
            Text("Decision timeline").tag(Section.timeline)
            Text("Narrative").tag(Section.narrative)
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .fixedSize()
    }

    private func report(_ result: ProjectBrief.Result) -> some View {
        let numbers = sourceNumbers(result)
        return VStack(alignment: .leading, spacing: 10) {
            ViewThatFits(in: .horizontal) {
                HStack {
                    Text("Project brief").font(WorkbenchTheme.mono(17, bold: true)).fixedSize()
                    Spacer()
                    briefSelector
                }
                briefSelector
            }
            .padding(.horizontal, 14)
            .padding(.top, 12)
            if section == .narrative {
                ProjectNarrativeView(brief: result, session: narrative, numbers: numbers,
                                     activity: activity, projectName: project.name) { citation, number in
                    sourceLink(citation, number: number, showDate: true)
                }
            } else {
                passages(result, numbers: numbers)
                    .id(section)
            }
        }
    }

    private func passages(_ result: ProjectBrief.Result, numbers: [String: Int]) -> some View {
        let groups = section == .timeline ? result.timeline : result.highlights
        let rows = groups.compactMap { group in group.sources.first.map { Entry(group: group, primary: $0) } }
        let undated = rows.first { $0.primary.timestamp == nil }?.id
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                Text(updateSummary(result.stats))
                    .font(WorkbenchTheme.mono(11))
                    .foregroundStyle(WorkbenchTheme.muted)
                introduction(rows, omitted: result.omitted)
                    .font(.callout)
                    .foregroundStyle(WorkbenchTheme.muted)
                ForEach(rows) { row in
                    Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
                    if section == .timeline, row.id == undated {
                        Text("Undated messages").font(.headline)
                        Text("These messages have no timestamp. Their order is unknown.")
                            .font(.callout)
                            .foregroundStyle(WorkbenchTheme.muted)
                    }
                    excerpt(row, numbers: numbers)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14)
            .padding(.bottom, 14)
        }
    }

    private func updateSummary(_ stats: ProjectBrief.Stats) -> String {
        if stats.first {
            return "First brief · \(stats.added.formatted()) \(stats.added == 1 ? "message" : "messages") analyzed"
        }
        if stats.added == 0, stats.changed == 0, stats.removed == 0 {
            return "\(stats.reused.formatted()) \(stats.reused == 1 ? "message" : "messages") reused"
        }
        return "Project messages · \(stats.reused.formatted()) reused · \(stats.added.formatted()) new · " +
            "\(stats.changed.formatted()) changed · \(stats.removed.formatted()) removed"
    }

    @ViewBuilder
    private func introduction(_ rows: [Entry], omitted: Int) -> some View {
        if section == .timeline {
            if rows.isEmpty {
                Text("No clear decisions, directions or changes found. Check Highlights for other passages.")
            } else {
                Text("Only user messages appear here. Check the source to confirm what was agreed.")
                if omitted > 0 {
                    Text("\(omitted.formatted()) \(omitted == 1 ? "event" : "events") omitted.")
                }
            }
        } else if rows.isEmpty {
            Text("No passages found. Review the matched records or add more conversations to this project.")
        } else {
            let count = Set(rows.flatMap { $0.group.sources.map(\.conversationKey) }).count
            let passages = rows.count == 1 ? "1 passage" : "\(rows.count) passages"
            let conversations = count == 1 ? "1 conversation" : "\(count) conversations"
            Text("\(passages) from \(conversations). Select a source to read the surrounding messages.")
        }
    }

    private func excerpt(_ row: Entry, numbers: [String: Int]) -> some View {
        let group = row.group
        let timeline = section == .timeline
        let accent = group.decision == "reversal" ? WorkbenchTheme.error : WorkbenchTheme.blue
        return VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .firstTextBaseline) {
                if !group.decision.isEmpty {
                    eventLabel(group.decision)
                        .foregroundStyle(accent)
                } else {
                    Text(label(for: row.primary.kind))
                }
                if timeline {
                    Spacer()
                    Text(dateLabel(row.primary.timestamp)).font(.callout)
                }
            }
            .font(WorkbenchTheme.mono(13, bold: true))
            Text(verbatim: row.primary.quote)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            if group.count > 1 {
                let shown = group.sources.count
                Text(shown == group.count ? "\(shown) occurrences" : "Showing \(shown) of \(group.count.formatted()) occurrences")
                    .font(.caption.weight(.semibold))
            }
            ForEach(group.sources) { citation in
                if let number = numbers[citation.id] {
                    sourceLink(citation, number: number, showDate: !timeline || citation.id != row.primary.id)
                }
            }
        }
        .padding(.leading, timeline ? 12 : 0)
        .overlay(alignment: .leading) {
            if timeline { Rectangle().fill(accent).frame(width: 2) }
        }
    }

    private func eventLabel(_ kind: String) -> some View {
        switch kind {
        case "reversal": Label("Change of plan", systemImage: "arrow.uturn.backward")
        case "direction": Label("Direction", systemImage: "arrow.right")
        default: Label("Decision", systemImage: "checkmark.circle")
        }
    }

    private func sourceLink(_ citation: ProjectBrief.Citation, number: Int, showDate: Bool) -> some View {
        HStack(spacing: 10) {
            Button("Source [\(number)]") {
                source = ProjectSource(citation, number: number, in: contents)
                sourceUnavailable = source == nil
            }
            .buttonStyle(WorkbenchButtonStyle())
            .fixedSize()
            let fields = [citation.role.capitalized, citation.sourceName, showDate ? dateLabel(citation.timestamp) : ""]
            Text(fields.filter { !$0.isEmpty }.joined(separator: " · "))
                .font(WorkbenchTheme.mono(11))
                .foregroundStyle(WorkbenchTheme.muted)
        }
    }

    private func label(for kind: String) -> String {
        switch kind {
        case "instruction": "Instruction"
        case "proposal": "Proposal"
        case "report": "Reported outcome"
        case "question": "Question"
        default: "Context"
        }
    }
}

private func dateLabel(_ date: Date?) -> String {
    date?.formatted(date: .abbreviated, time: .shortened) ?? "Undated"
}

struct ProjectSource: Identifiable {
    let id: Int
    let passage: ProjectBrief.Passage
    let position: Int

    init?(_ citation: ProjectBrief.Citation, number: Int, in contents: VaultContents) {
        guard let passage = ProjectBrief.resolve(citation, in: contents),
              let index = passage.conversation.firstIndex(where: { $0.id == passage.record.id }) else { return nil }
        self.id = number
        self.passage = passage
        self.position = index
    }

    init?(_ citation: Continuity.Citation, number: Int, projectID: UUID?, in contents: VaultContents) {
        guard let passage = Continuity.resolve(citation, projectID: projectID, in: contents),
              let index = passage.conversation.firstIndex(where: { $0.id == passage.record.id }) else { return nil }
        self.id = number
        self.passage = passage
        self.position = index
    }
}

struct ProjectSourceSheet: View {
    let source: ProjectSource
    let backLabel: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Source [\(source.id)]").font(WorkbenchTheme.mono(18, bold: true))
                Spacer()
                Button(backLabel) { dismiss() }
                    .buttonStyle(WorkbenchButtonStyle())
                    .keyboardShortcut(.cancelAction)
            }
            let record = source.passage.record
            Text([record.sourceName, record.relativePath].filter { !$0.isEmpty }.joined(separator: " · "))
                .foregroundStyle(WorkbenchTheme.muted)
                .lineLimit(2)
                .truncationMode(.middle)
                .textSelection(.enabled)
            PassageReader(passage: source.passage, position: source.position)
        }
        .padding(18)
        .frame(width: 620, height: 420)
        .background(WorkbenchTheme.paper)
        .background { WindowProtection().frame(width: 0, height: 0) }
    }
}

private struct PassageReader: View {
    let passage: ProjectBrief.Passage
    let position: Int
    @State private var pageStart: Int?
    @State private var revision = 0

    var body: some View {
        let count = passage.conversation.count
        let first = max(0, min(pageStart ?? (position - 1), count - 3))
        let end = min(first + 3, count)
        VStack(spacing: 12) {
            PassageText(passage: passage, position: position, page: first..<end, jumpToQuote: pageStart == nil)
                .id(revision)
                .workbenchPanel(shadow: false)
            HStack {
                Button("Earlier") { display(first - 3) }.disabled(first == 0)
                Spacer()
                Button("Jump to quote") { display(nil) }
                Spacer()
                Button("Later") { display(first + 3) }.disabled(end == count)
            }
            .buttonStyle(WorkbenchButtonStyle())
        }
    }

    private func display(_ start: Int?) {
        pageStart = start
        // Reopen the current page too if the reader has scrolled away from the quote.
        revision += 1
    }
}

/// Keep the source intact, including line breaks and repeated occurrences of the quote.
private struct PassageText: NSViewRepresentable {
    let passage: ProjectBrief.Passage
    let position: Int
    let page: Range<Int>
    let jumpToQuote: Bool

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        guard let view = scroll.documentView as? NSTextView else { return scroll }
        view.isEditable = false
        view.isSelectable = true
        view.backgroundColor = NSColor(WorkbenchTheme.panel)
        view.textContainerInset = NSSize(width: 12, height: 12)
        let text = NSMutableAttributedString()
        let heading: [NSAttributedString.Key: Any] = [
            .font: NSFont.boldSystemFont(ofSize: NSFont.smallSystemFontSize),
            .foregroundColor: NSColor(WorkbenchTheme.muted)
        ]
        let body: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: NSFont.systemFontSize), .foregroundColor: NSColor(WorkbenchTheme.ink)
        ]
        var highlight: NSRange?
        for index in page {
            let message = passage.conversation[index]
            let title = "Message \(index + 1) of \(passage.conversation.count) · \(message.role.capitalized) · \(dateLabel(message.timestamp))\n"
            text.append(NSAttributedString(string: title, attributes: heading))
            if index == position {
                var range = NSRange(passage.range, in: passage.record.text)
                range.location += text.length
                highlight = range
            }
            text.append(NSAttributedString(string: message.text + "\n\n", attributes: body))
        }
        if let highlight {
            text.addAttribute(.backgroundColor, value: NSColor.systemYellow.withAlphaComponent(0.4), range: highlight)
        }
        view.textStorage?.setAttributedString(text)
        // Wait for the sheet to establish the wrapping width before scrolling.
        if jumpToQuote, let highlight {
            DispatchQueue.main.async { [weak view] in
                view?.scrollRangeToVisible(highlight)
            }
        }
        return scroll
    }

    func updateNSView(_ view: NSScrollView, context: Context) {}
}
