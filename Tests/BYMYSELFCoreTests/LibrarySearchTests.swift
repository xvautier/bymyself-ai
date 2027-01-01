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

@Test func manualTopicCorrectionsOverrideSearchAndMapAndAreReversible() throws {
    let source = UUID()
    let one = InteractionRecord(id: "record-one", sourceID: source, sourceName: "Fictional", relativePath: "demo.md",
                                role: "user", text: "Check Wednesday with Joan.", timestamp: nil)
    let two = InteractionRecord(id: "record-two", sourceID: source, sourceName: "Fictional", relativePath: "demo.md",
                                role: "assistant", text: "That works.", timestamp: nil)
    let project = LocalProject(name: "Demo", description: "A synthetic conversation")
    let event = LocalInferenceEvent(recordID: one.id, inputTokens: 170, tags: ["Writing"], projectNames: [],
                                    engine: "qwen", outputTokens: 1)
    var contents = VaultContents(records: [one, two], recordTags: [one.id: event.tags],
        projects: [project], recordProjects: [one.id: [project.id]], inferenceEvents: [event])
    contents.recordTagEngines = [one.id: "qwen"]
    let tagged = contents.setManualTopics(["Meetings", "Planning"], for: one)
    #expect(tagged)
    let unclassified = contents.setManualTopics([], for: two)
    #expect(unclassified)
    #expect(contents.searchRecords("Writing").isEmpty)
    #expect(contents.searchRecords("Meetings") == [one])
    #expect(contents.searchRecords("Planning") == [one])
    #expect(contents.searchRecords("Unclassified") == [two])
    #expect(contents.effectiveTopicMap == [one.id: ["Meetings", "Planning"], two.id: []])
    for qwen in [true, false] {
        #expect(contents.classificationRecords(qwen: qwen).isEmpty)
        #expect(contents.classificationRecords(qwen: qwen, recheck: true).isEmpty)
    }
    #expect(!contents.needsQwen(two))
    contents.applyQwen(LocalInferenceEvent(recordID: two.id, inputTokens: 12, tags: ["Finance"], projectNames: [], engine: "qwen"))
    #expect(contents.inferenceEvents == [event])
    #expect(contents.recordTags == [one.id: ["Writing"]])
    #expect(contents.recordTagEngines == [one.id: "qwen"])
    #expect(contents.recordProjects == [one.id: [project.id]])
    let resetTags = contents.setManualTopics(nil, for: one)
    #expect(resetTags)
    #expect(contents.searchRecords("Writing") == [one])
    #expect(contents.classificationRecords(qwen: true, recheck: true) == [one])
    #expect(contents.classificationRecords(qwen: true).isEmpty)
    let resetEmpty = contents.setManualTopics(nil, for: two)
    #expect(resetEmpty)
    #expect(contents.manualTopics == nil)
    #expect(contents.classificationRecords(qwen: false) == [two])
    #expect(contents.classificationRecords(qwen: true) == [two])
}

@Test func manualTopicChoicesRequireCurrentEvidenceAndCanonicalLabels() {
    let record = InteractionRecord(id: "original", sourceID: UUID(), sourceName: "Example", relativePath: "log.txt",
                                   role: "user", text: "Café", timestamp: nil)
    let stale = InteractionRecord(id: record.id, sourceID: record.sourceID, sourceName: record.sourceName,
                                  relativePath: record.relativePath, role: record.role, text: "Cafe\u{301}", timestamp: nil)
    var contents = VaultContents(records: [record], recordTags: [record.id: ["Research"]])
    for invalid in [["Unknown"], ["planning"], ["Data", "Data"], ["Planning", "Writing", "Engineering", "Data"]] {
        let savedInvalid = contents.setManualTopics(invalid, for: record)
        #expect(!savedInvalid)
    }
    let savedStale = contents.setManualTopics(["Finance"], for: stale)
    #expect(!savedStale)
    #expect(contents.manualTopics == nil)
    let allowed = contents.setManualTopics(["Finance", "Operations", "Data"], for: record)
    #expect(allowed)
    contents.discardTopicResults(forID: record.id)
    #expect(contents.manualTopics == nil)
    #expect(contents.topics(for: record) == nil)
    #expect(contents.needsQwen(record))
}

@Test func encryptedVaultPreservesManualTopicsAndLegacyVaultDefaults() throws {
    let legacy = Data(#"{"sources":[],"records":[],"coverWhenInactive":true}"#.utf8)
    #expect(try JSONDecoder().decode(VaultContents.self, from: legacy).manualTopics == nil)
    let path = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: path) }
    let password = UUID().uuidString
    var vault = Vault(folder: path)
    var data = try vault.create(passphrase: password)
    let id = "fictional-manual-topic-" + UUID().uuidString
    let record = InteractionRecord(id: id, sourceID: UUID(), sourceName: "Fixture", relativePath: "chat.json",
                                   role: "user", text: "The orchard is ready.", timestamp: nil)
    data.records = [record]
    data.recordTags = [id: ["Design"]]
    try vault.save(data)
    vault.lock()
    var imported = try vault.unlock(passphrase: password)
    #expect(imported.manualTopics == nil)
    #expect(imported.topics(for: record) == ["Design"])
    let beforeLock = imported.setManualTopics([], for: record)
    #expect(beforeLock)
    try vault.save(imported)
    vault.lock()
    let disk = try String(contentsOf:vault.indexURL, encoding:.utf8)
    #expect(!disk.contains(id))
    #expect(!disk.contains(#""manualTopics":"#))
    var restored = try vault.unlock(passphrase: password)
    #expect(restored.manualTopics?[id] == [])
    #expect(restored.topics(for: record) == [])
    #expect(restored.recordTags?[id] == ["Design"])
    let afterUnlock = restored.setManualTopics(nil, for: record)
    #expect(afterUnlock)
    #expect(restored.topics(for: record) == ["Design"])
    #expect(restored.localInferenceEnabled != true)
    #expect(restored.inferenceEvents == nil)
}
