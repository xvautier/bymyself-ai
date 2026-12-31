import AppKit
import BYMYSELFCore
import SwiftUI

struct ProjectBriefView: View {
    let project: LocalProject
    let contents: VaultContents
    let cancel: () -> Void

    @State private var citations: [ProjectBrief.Citation]?
    @State private var failed = false
    @State private var source: Source?
    @State private var sourceUnavailable = false

    private struct Source: Identifiable {
        let id: Int
        let passage: ProjectBrief.Passage
        let position: Int
    }

    var body: some View {
        VStack {
            if failed {
                WorkbenchEmpty(title: "Couldn’t build this brief", message: "Return to the records and try again.",
                               symbol: "exclamationmark.triangle")
            } else if let citations {
                if citations.isEmpty {
                    WorkbenchEmpty(title: "No passages found", message: "Review the saved records or add more conversations to this project.",
                                   symbol: "text.magnifyingglass")
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            Text("Project brief").font(WorkbenchTheme.mono(17, bold: true))
                            Text(introduction(citations))
                                .font(.callout)
                                .foregroundStyle(WorkbenchTheme.muted)
                            ForEach(citations.indices, id: \.self) { index in
                                Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
                                excerpt(citations[index], number: index + 1)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(18)
                    }
                }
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
            guard citations == nil, !failed else { return }
            let worker = Task.detached(priority: .userInitiated) { [project, contents] in
                try ProjectBrief.generate(project: project, in: contents)
            }
            do {
                let result = try await withTaskCancellationHandler {
                    try await worker.value
                } onCancel: {
                    worker.cancel()
                }
                try Task.checkCancellation()
                citations = result
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
        .onDisappear {
            source = nil
            sourceUnavailable = false
            citations = nil
        }
        .sheet(item: $source) { source in
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("Source [\(source.id)]").font(WorkbenchTheme.mono(18, bold: true))
                    Spacer()
                    Button("Back to brief") { self.source = nil }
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
        .alert("This passage is no longer available.", isPresented: $sourceUnavailable) {
            Button("Show Records", action: cancel)
        }
    }

    private func introduction(_ citations: [ProjectBrief.Citation]) -> String {
        let count = Set(citations.map(\.conversationKey)).count
        let passages = citations.count == 1 ? "1 passage" : "\(citations.count) passages"
        let conversations = count == 1 ? "1 conversation" : "\(count) conversations"
        return "\(passages) from \(conversations). Select a source to read the surrounding messages."
    }

    private func excerpt(_ citation: ProjectBrief.Citation, number: Int) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(label(for: citation.kind)).font(WorkbenchTheme.mono(13, bold: true))
                Spacer()
                Button("Source [\(number)]") {
                    guard let passage = ProjectBrief.resolve(citation, in: contents),
                          let position = passage.conversation.firstIndex(where: { $0.id == passage.record.id }) else {
                        sourceUnavailable = true
                        return
                    }
                    source = Source(id: number, passage: passage, position: position)
                }
                .buttonStyle(WorkbenchButtonStyle())
            }
            Text(verbatim: citation.quote)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            Text("\(citation.role.capitalized) · \(citation.sourceName) · \(dateLabel(citation.timestamp))")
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
