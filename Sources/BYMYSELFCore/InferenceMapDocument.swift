import Foundation

public struct InferenceMapSnapshot: Encodable, Sendable {
    public static let pageSize = 240

    private struct LabelCount: Encodable, Sendable {
        let name: String
        let count: Int
    }

    private struct RecordSummary: Encodable, Sendable {
        let text: String
        let source: String
        let role: String
        let tags: [String]
    }

    private let totalRecords: Int
    private let taggedRecords: Int
    private let pageStart: Int
    private let pageEnd: Int
    private let isTagging: Bool
    private let isPaused: Bool
    private let labels: [LabelCount]
    private let records: [RecordSummary]

    public init(
        records: [InteractionRecord], tags: [String: [String]], isTagging: Bool,
        page: Int, isPaused: Bool = false
    ) {
        let range = Self.pageRange(recordCount: records.count, page: page)
        var counts: [String: Int] = [:]
        var tagged = 0
        var summaries: [RecordSummary] = []
        summaries.reserveCapacity(range.count)

        for (index, record) in records.enumerated() {
            var seen: Set<String> = []
            var accepted: [String] = []
            for value in tags[record.id] ?? [] {
                let label = String(value.trimmingCharacters(in: .whitespacesAndNewlines).prefix(64))
                guard !label.isEmpty, seen.insert(label).inserted else { continue }
                accepted.append(label)
                if accepted.count == 8 { break }
            }
            if !accepted.isEmpty {
                tagged += 1
                for label in accepted {
                    counts[label, default: 0] += 1
                }
            }
            if range.contains(index) {
                summaries.append(RecordSummary(
                    text: Self.preview(record.text, limit: 560),
                    source: Self.preview(record.sourceName, limit: 96),
                    role: Self.preview(record.role, limit: 48),
                    tags: accepted
                ))
            }
        }

        totalRecords = records.count
        taggedRecords = tagged
        pageStart = range.isEmpty ? 0 : range.lowerBound + 1
        pageEnd = range.upperBound
        self.isTagging = isTagging
        self.isPaused = isPaused
        labels = counts.sorted { first, second in
            first.value == second.value ? first.key < second.key : first.value > second.value
        }.prefix(48).map { LabelCount(name: $0.key, count: $0.value) }
        self.records = summaries
    }

    fileprivate static func pageRange(recordCount: Int, page: Int) -> Range<Int> {
        let lastPage = max(0, (recordCount - 1) / pageSize)
        let offset = min(max(0, page), lastPage) * pageSize
        return offset..<min(recordCount, offset + pageSize)
    }

    private static func preview(_ text: String, limit: Int) -> String {
        let clipped = text.prefix(limit + 1)
        return clipped.count > limit ? String(clipped.prefix(limit)) + "…" : String(clipped)
    }
}

public struct InferenceMapConversation: Encodable, Sendable {
    private static let messageLimit = 30
    private static let pageByteBudget = 256 * 1024

    private struct Message: Encodable, Sendable {
        let role: String
        let text: String
    }

    private let requestID: String
    private let title: String
    private let page: Int
    private let totalPages: Int
    private let totalMessages: Int
    private let messages: [Message]

    public init?(
        records: [InteractionRecord], mapPage: Int, pageStart: Int,
        recordIndex: Int, page: Int, requestID: String
    ) {
        let range = InferenceMapSnapshot.pageRange(recordCount: records.count, page: mapPage)
        guard pageStart == range.lowerBound + 1, (0..<range.count).contains(recordIndex),
              page >= 0, !requestID.isEmpty, requestID.utf8.count <= 64 else { return nil }

        let selected = records[range.lowerBound + recordIndex]
        let conversation = selected.relativePath.isEmpty ? [selected] : records.filter {
            $0.sourceID == selected.sourceID && $0.relativePath == selected.relativePath
        }
        var pages: [Range<Int>] = []
        var start = 0
        var bytes = 0
        for (index, record) in conversation.enumerated() {
            let size = record.text.utf8.count
            if index > start, index - start >= Self.messageLimit || bytes + size > Self.pageByteBudget {
                pages.append(start..<index)
                start = index
                bytes = 0
            }
            bytes += size
        }
        pages.append(start..<conversation.count)
        guard pages.indices.contains(page) else { return nil }

        let name = selected.sourceName.trimmingCharacters(in: .whitespacesAndNewlines)
        self.requestID = requestID
        title = name.isEmpty ? "Saved conversation" : String(name.prefix(96))
        self.page = page
        totalPages = pages.count
        totalMessages = conversation.count
        messages = conversation[pages[page]].map { Message(role: String($0.role.prefix(48)), text: $0.text) }
    }
}

public enum InferenceMapDocument {
    public static func template() throws -> String {
        guard let url = CoreResources.url(forResource: "InferenceMap", withExtension: "html") else {
            throw CocoaError(.fileReadNoSuchFile)
        }
        return try String(contentsOf: url, encoding: .utf8)
    }
}
