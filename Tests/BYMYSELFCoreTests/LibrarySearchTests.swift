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

private struct SearchFixture {
    let chosen = UUID()
    let elsewhere = UUID()
    func record(_ id: String, _ text: String, role: String = "user", day: Int = 1,
                source: UUID? = nil, path: String = "design/chat.jsonl") -> InteractionRecord {
        InteractionRecord(id: id, sourceID: source ?? chosen, sourceName: "Garden notebook",
                          relativePath: path, role: role, text: text,
                          timestamp: Date(timeIntervalSince1970: TimeInterval(1_800_000_000 + day * 86_400)))
    }
}

@Test func libraryExactRoleAndTopicSelectorsDistinguishPendingAndManualCorrections() {
    let fixture = SearchFixture()
    let user = fixture.record("a", "We adopted a planning protocol.")
    let assistant = fixture.record("b", "Ask the user to check the new bridge.", role: "assistant")
    let note = fixture.record("c", "An unclassified planning issue", role: "transcript")
    let foreign = fixture.record("d", "Ask about the next review.", source: fixture.elsewhere)
    let odd = fixture.record("e", "A literal role:visitor or topic:Unknown marker", role: "superuser")
    let vault = VaultContents(records: [user,assistant,note,foreign,odd],
                              recordTags: ["a":["Planning"],"b":["Data"],"d":[]],
                              manualTopics: ["a":["Writing","Finance"],"b":[]])
    #expect(vault.searchRecords("ROLE:USER").map(\.id) == ["a","d"])
    #expect(vault.searchRecords("USER").map(\.id) == ["b","a","d","e"])
    #expect(vault.searchRecords("topic:unclassified").map(\.id) == ["b","d"])
    #expect(vault.searchRecords("topic:unevaluated").map(\.id) == ["c","e"])
    #expect(vault.searchRecords("topic:not-evaluated role:transcript").map(\.id) == ["c"])
    #expect(vault.searchRecords("role:user role:assistant topic:Unclassified bridge") == [assistant])
    #expect(vault.searchRecords("ROLE:any topic:any topic:wRitIng") == [user])
    #expect(vault.searchRecords("role:visitor") == [odd])
    #expect(vault.searchRecords("topic:Unknown") == [odd])
    #expect(vault.searchRecords("topic:Planning").isEmpty)
    #expect(vault.searchResults(.init("role:assistant", role:.user)).isEmpty)
    #expect(vault.searchResults(.init("topic:Writing", topic:.named("Finance"))).isEmpty)
    #expect(vault.searchResults(.init("", sourceID:fixture.chosen, topic:.unclassified, correctionsOnly:true)).map(\.id) == ["b"])
    #expect(vault.searchResults(.init("", topic:.named("Finance"))).map(\.id) == ["a"])
    #expect(vault.searchResults(.init("", topic:.unevaluated)).map(\.id) == ["c","e"])
}

@Test func libraryQuotedPhrasesAndMetadataReasonsRemainDistinct() throws {
    let fixture = SearchFixture()
    let quoted = fixture.record("a","We chose to use a new design.", day:1)
    let path = fixture.record("b","Use this stone.", day:4)
    let label = fixture.record("c","The job is ready.", role:"assistant", day:3, path:"draft.md")
    let project = LocalProject(name:"Pond layout", description:"Compare locations.")
    var vault = VaultContents(records:[path,label,quoted], recordTags:["c":["Design"]], projects:[project])
    #expect(ProjectEvidence.setDecision(true,projectID:project.id,record:label,in:&vault))
    let all = vault.searchResults(.init("design"))
    #expect(all.map(\.id) == ["a","b","c"])
    #expect(all.map(\.field) == [.message,.path,.topic])
    #expect(all.map(\.value) == [nil,path.relativePath,"Design"])
    #expect(vault.searchResults(.init("design",scope:.messages)).map(\.id) == ["a"])
    for phrase in ["\"design\"","“Design”","'design'","‘design’","«design»"] {
        #expect(vault.searchRecords(phrase) == [quoted])
    }
    #expect(vault.searchRecords("role:user “new design”") == [quoted])
    #expect(vault.searchRecords("“new design ”").isEmpty)
    #expect(vault.searchRecords("\"role:user\"").isEmpty)
    #expect(vault.searchRecords("\"\"").isEmpty)
    #expect(vault.searchResults(.init("assistant")).first?.field == .role)
    #expect(vault.searchResults(.init("notebook")).first?.field == .source)
    #expect(vault.searchResults(.init("pond")).first?.field == .project)
    #expect(vault.searchRecords("“pond”").isEmpty)
    #expect(ProjectEvidence.setDecision(false,projectID:project.id,record:label,in:&vault))
    #expect(vault.searchRecords("pond").isEmpty)

    let long = String(repeating: "notebook/", count: 24) + "Café/December/03/final-notes.jsonl"
    let document = fixture.record("long", "No mention here", path: long)
    let files = VaultContents(records: [document])
    let query = LibraryQuery("CAFE")
    let result = try #require(files.searchResults(query).first)
    #expect(result.value == long)
    #expect(result.range == nil)
    let excerpt = try #require(result.metadataSnippet(for: query))
    #expect(excerpt.match == "Café")
    #expect(excerpt.before.count <= 6)
    #expect(excerpt.after.hasPrefix("/December"))
}

@Test func libraryLongSourceFindsSeventeenExactUnicodeRangesAndKeepsConversationScope() throws {
    let fixture = SearchFixture()
    let term = "Cafe\u{301}.example"
    let prefix = String(repeating:"🌿",count:1_010)+"\r\n"
    let content = prefix + String(repeating:term + String(repeating:" ",count:1_080) + "\n",count:17)
    let first = fixture.record("a",term)
    let long = fixture.record("b",content)
    let outside = fixture.record("c",term,source:fixture.elsewhere)
    let reply = fixture.record("d",term,role:"assistant")
    let late = fixture.record("e","End • \(term) 🌈.")
    let vault = VaultContents(records:[first,long,outside,reply,late])
    let query = LibraryQuery("role:user “CAFÉ.example”",sourceID:fixture.chosen)
    let row = try #require(vault.searchResults(query).first { $0.id == long.id })
    #expect(row.range?.location == prefix.utf16.count)
    #expect(row.snippet(in:content).match.utf8.elementsEqual(term.utf8))
    #expect(row.snippet(in:content).before.count < 18)
    let hits = LibraryOccurrences(messages:[long],query:query,in:vault)
    #expect(hits.count == 17)
    for i in 0..<17 {
        let item = try #require(hits.hit(at:i))
        #expect(item.localIndex == i)
        let span = try #require(Range(item.range,in:content))
        #expect(content[span].utf8.elementsEqual(term.utf8))
    }
    #expect(hits.hit(at:-1) == nil && hits.hit(at:17) == nil)
    let thread = vault.conversation(containing:long)
    let expanded = LibraryOccurrences(messages:thread,query:query,in:vault)
    #expect(expanded.count == 19)
    #expect(expanded.position(in:1,localIndex:16) == 17)
    #expect(expanded.hit(at:17)?.messageIndex == 1)
    #expect(expanded.hit(at:18)?.messageIndex == 3)
    #expect(expanded.position(in:2) == nil)
    #expect(expanded.position(in:1,localIndex:17) == nil)
}

@Test func librarySparseNavigationHandlesCommonTermsAndEmojiBoundaries() throws {
    let phrase = "👩🏽‍💻"
    let text = String(repeating:phrase+" / ",count:3_211)
    let message = SearchFixture().record("row",text)
    let vault = VaultContents(records:[message])
    let hits = LibraryOccurrences(messages:[message],query:.init(phrase),in:vault)
    #expect(hits.count == 3_211)
    for i in [0,62,63,64,65,127,128,129,3_209,3_210] {
        let hit = try #require(hits.hit(at:i))
        #expect(hit.range.location == i * (phrase+" / ").utf16.count)
        let range = try #require(Range(hit.range,in:text))
        #expect(text[range].utf16.elementsEqual(phrase.utf16))
    }
}
