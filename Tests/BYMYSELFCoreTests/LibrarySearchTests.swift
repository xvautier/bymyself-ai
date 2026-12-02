import BYMYSELFCore
import Foundation
import Testing

@Test func searchOpensTheCompleteConversationAroundAMatchingMessage() {
    let garden = UUID()
    let elsewhere = UUID()
    func message(_ id: String, _ text: String, _ time: TimeInterval?, source: UUID = garden,
                 path: String = "Watering plan") -> InteractionRecord {
        InteractionRecord(id: id, sourceID: source, sourceName: source == garden ? "Café garden" : "Other",
                          relativePath: path, role: id == "answer" ? "assistant" : "user", text: text,
                          timestamp: time.map(Date.init(timeIntervalSince1970:)))
    }
    let first = message("question", "Which mornings?", 2)
    let second = message("answer", "The watering schedule is Monday and Thursday.", 3)
    let third = message("rain", "What about rain?", 4)
    let other = message("other", "Another watering schedule", 5, source: elsewhere)
    let single = message("single", "Out of file context", nil, path: "")
    let single2 = message("single2", "Another standalone message", nil, path: "")
    let contents = VaultContents(records: [first, other, second, single, third, single2],
                                 recordTags: [second.id: ["Planning"]])

    #expect(contents.searchRecords(" WATERING ", sourceID: garden).map(\.id) == ["answer", "rain", "question"])
    #expect(contents.searchRecords("cafe").count == 5)
    #expect(contents.searchRecords("assistant") == [second])
    #expect(contents.searchRecords("planning") == [second])
    #expect(contents.searchRecords("   ").map(\.id) == ["other", "rain", "answer", "question", "single", "single2"])
    #expect(contents.searchRecords("absent").isEmpty)
    #expect(contents.conversation(containing: second) == [first, second, third])
    #expect(contents.conversation(containing: single) == [single])
}
