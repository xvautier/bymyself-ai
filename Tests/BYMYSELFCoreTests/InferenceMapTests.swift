import BYMYSELFCore
import Foundation
import Testing

@Test func inferenceMapPaginatesWithoutIncludingRawRecordIdentifiers() throws {
    let records = (0...InferenceMapSnapshot.pageSize).map { index in
        InteractionRecord(
            id: "private-id-\(index)", sourceID: UUID(), sourceName: "Local archive",
            relativePath: "private/path", role: "assistant", text: String(repeating: "x", count: 600),
            timestamp: Date()
        )
    }
    let last = try #require(records.last)
    let snapshot = InferenceMapSnapshot(
        records: records, tags: ["private-id-0": ["Swift", "Swift"], last.id: ["Testing"]],
        isTagging: false, page: 999
    )
    let encoded = try JSONEncoder().encode(snapshot)
    let object = try #require(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    #expect(object["totalRecords"] as? Int == records.count)
    #expect(object["taggedRecords"] as? Int == 2)
    #expect(object["pageStart"] as? Int == records.count)
    #expect(object["pageEnd"] as? Int == records.count)
    let labels = try #require(object["labels"] as? [[String: Any]])
    #expect(labels.count == 2)
    #expect(labels.allSatisfy { $0["count"] as? Int == 1 })
    let displayed = try #require(object["records"] as? [[String: Any]])
    #expect(displayed.count == 1)
    let record = try #require(displayed.first)
    #expect(Set(record.keys) == ["text", "source", "role", "tags"])
    #expect(record["tags"] as? [String] == ["Testing"])
    #expect(record["text"] as? String == String(repeating: "x", count: 560) + "…")
}

@Test func inferenceMapTemplateIsLocalAndSupportsBothViewers() throws {
    let page = try InferenceMapDocument.template()
    #expect(page.contains("default-src 'none'"))
    #expect(page.contains("connect-src 'none'"))
    #expect(page.contains("window.renderInferenceMap"))
    #expect(page.contains("if (event.source !== window.parent) return;"))
    #expect(page.contains("window.renderInferenceConversation"))
    #expect(page.contains("bymyself-inference-conversation-request"))
    #expect(!page.contains("href=\"http"))
    #expect(!page.contains("src=\"http"))
}

@Test func inferenceMapConversationReturnsCompleteSavedMessagesFromTheSelectedFile() throws {
    let source = UUID()
    let longMessage = String(repeating: "saved text ", count: 100)
    func record(_ id: String, path: String = "private/conversation.jsonl", sourceID: UUID = source,
                text: String) -> InteractionRecord {
        InteractionRecord(
            id: id, sourceID: sourceID, sourceName: "Test source", relativePath: path,
            role: "assistant", text: text, timestamp: nil
        )
    }

    let records = [record("other-source", sourceID: UUID(), text: "Unrelated source"),
                   record("first", text: longMessage),
                   record("other-file", path: "private/other.jsonl", text: "Unrelated file"),
    ] + (1...31).map { record("same-\($0)", text: "Message \($0)") }
    let first = try #require(InferenceMapConversation(
        records: records, mapPage: 0, pageStart: 1, recordIndex: 1, page: 0, requestID: "1"
    ))
    let encoded = try JSONEncoder().encode(first)
    let object = try #require(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    #expect(object["requestID"] as? String == "1")
    #expect(object["totalMessages"] as? Int == 32)
    #expect(object["totalPages"] as? Int == 2)
    let messages = try #require(object["messages"] as? [[String: String]])
    #expect(messages.count == 30)
    #expect(messages.first == ["role": "assistant", "text": longMessage])
    #expect(messages.last?["text"] == "Message 29")
    #expect(!String(decoding: encoded, as: UTF8.self).contains("private/"))

    let second = try #require(InferenceMapConversation(
        records: records, mapPage: 0, pageStart: 1, recordIndex: 1, page: 1, requestID: "2"
    ))
    let remaining = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(second)) as? [String: Any])
    let remainder = try #require(remaining["messages"] as? [[String: String]])
    #expect(remainder.map { $0["text"] } == ["Message 30", "Message 31"])
    #expect(InferenceMapConversation(
        records: records, mapPage: 0, pageStart: 241, recordIndex: 1, page: 0, requestID: "3"
    ) == nil)
    #expect(InferenceMapConversation(
        records: records, mapPage: 0, pageStart: 1, recordIndex: records.count, page: 0, requestID: "4"
    ) == nil)
}

@Test func inferenceMapConversationPaginatesLongTextWithoutClipping() throws {
    let sourceID = UUID()
    let large = String(repeating: "x", count: 260 * 1024)
    let records = ["Before", large, "After"].enumerated().map { index, text in
        InteractionRecord(id: String(index), sourceID: sourceID, sourceName: "Fixture", relativePath: "same",
                          role: "user", text: text, timestamp: nil)
    }
    let conversation = try #require(InferenceMapConversation(
        records: records, mapPage: 0, pageStart: 1, recordIndex: 1, page: 1, requestID: "fixture"
    ))
    let encoded = try JSONEncoder().encode(conversation)
    let object = try #require(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    #expect(object["totalPages"] as? Int == 3)
    #expect(object["messages"] as? [[String: String]] == [["role": "user", "text": large]])
}
