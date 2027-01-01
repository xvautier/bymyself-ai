import BYMYSELFCore
import Foundation
import CryptoKit
import Testing

@Test func localTaggerReturnsSupportedTopicsForMixedRecords() {
    let tagger = LocalTagger()
    #expect(LocalTagger.isAvailable)
    #expect(LocalTagger.taskInstruction.contains("Return the tags alone"))
    #expect(LocalTagger.taskInstruction.contains("graph"))
    #expect(LocalTagger.taskInstruction.contains("HTML"))
    #expect(tagger.tags(for: "Refactor the SWIFT function and rerun the failing unit tests for this bug.") == ["Engineering"])
    #expect(tagger.tags(for: "Forecast the budget and reconcile invoices with payroll expenses.") == ["Finance"])
    #expect(tagger.tags(for: "Our meeting agenda will capture attendance and action items from the discussion.") == ["Meetings"])

    let mixed = "SQL query sample variance and build a responsive layout with accessible navigation."
    let tags = tagger.tags(for: mixed)
    #expect(tags == ["Design", "Data"])
    #expect(tags == tagger.tags(for: mixed))
    #expect(Set(tags).isSubset(of: Set(LocalTagger.availableTags)))
}

@Test func localTaggerAbstainsFromWeakMatchesAndBoundsItsInput() {
    let tagger = LocalTagger()
    #expect(tagger.tags(for: "").isEmpty)
    #expect(tagger.tags(for: "An unrelated violet finch sat on the alpine branch.").isEmpty)
    #expect(tagger.tags(for: "Swift Swift Swift Swift").isEmpty)

    let relevantText = "Swift compiler error with a runtime regression and failing tests."
    let padding = String(repeating: "quartz ", count: 3_000)
    #expect(tagger.tags(for: relevantText + padding) == ["Engineering"])
    #expect(tagger.tags(for: padding + relevantText).isEmpty)

    let mixed = """
        A Swift compiler bug and failing test. Monthly budget and payroll expenses.
        Meeting agenda and attendance. A SQL database query. Prototype visual design and layout.
        """
    #expect((1...3).contains(tagger.tags(for: mixed).count))
}

@Test func localInferenceMatchesProjectDescriptionsAndCountsProcessedInput() {
    let compiler = LocalProject(name: "Reliability", description: "Swift compiler regression tests")
    let invoices = LocalProject(name: "Accounting", description: "Monthly invoices and payroll forecast")
    let tagger = LocalTagger(projects: [compiler, invoices])
    let text = "Swift SWIFT Swift swift and compiler."
    let result = tagger.evaluate(text)

    #expect(result.projectIDs == [compiler.id])
    #expect(result.tags == tagger.tags(for: text))
    // The fourth occurrence still counts as input even though its feature weight is capped.
    #expect(result.inputTokens == 5)
    #expect(tagger.evaluate("a the and").inputTokens == 0)
    #expect(tagger.evaluate("An unrelated violet finch sat on the alpine branch.").projectIDs.isEmpty)
    #expect(tagger.evaluate(String(repeating: "quartz ", count: 3_000) + text).projectIDs.isEmpty)
}

@Test func localInferenceOrdersAndBoundsMatchingProjects() {
    let projects = (0..<4).map { _ in LocalProject(name: "Swift", description: "Compiler tests") }
    let stable = LocalTagger(projects: projects)
    #expect(stable.evaluate("Swift compiler tests").projectIDs == projects.prefix(3).map(\.id))
}

private func message(_ text: String, id: String = "message") -> InteractionRecord {
    InteractionRecord(id: id, sourceID: UUID(), sourceName: "Fixture", relativePath: "input.txt",
                      role: "user", text: text, timestamp: nil)
}

@Test func classifierHistoryVerifiesInputAndKeepsAbstentions() throws {
    let tagger = LocalTagger()
    let record = message("Swift compiler error with a runtime regression and failing tests.")
    let event = tagger.event(for: record, timestamp: Date(timeIntervalSince1970: 1000))
    let input = try #require(LocalTagger.review(event, in: record))
    #expect(event.tags == ["Engineering"])
    #expect(event.inputTokens == tagger.evaluate(record.text).inputTokens)
    #expect(input.text == record.text)
    #expect(!input.truncated)
    #expect(input.matchedTerms.contains("compiler"))
    #expect(LocalTagger.review(event, in: message(record.text + " Updated.")) == nil)
    #expect(LocalTagger.review(event, in: message(record.text, id: "other")) == nil)
    #expect(tagger.event(for: record).id != event.id)

    let unknown = message("An unrelated violet finch sat on the alpine branch.")
    let abstention = tagger.event(for: unknown, timestamp: Date(timeIntervalSince1970: 1001))
    #expect(abstention.tags.isEmpty)
    #expect(LocalTagger.review(abstention, in: unknown)?.text == unknown.text)
    let legacy = LocalInferenceEvent(recordID: record.id, inputTokens: event.inputTokens,
                                     tags: event.tags, projectNames: [])
    let data = try JSONEncoder().encode([legacy, event, abstention])
    #expect(!String(decoding: data, as: UTF8.self).contains(record.text))
    #expect(!String(decoding: data, as: UTF8.self).contains(unknown.text))
    let restored = try JSONDecoder().decode([LocalInferenceEvent].self, from: data)
    #expect(restored == [legacy, event, abstention])
    #expect(LocalTagger.review(restored[0], in: record) == nil)
}

@Test func classifierHistoryBoundsTheVerifiedPrefixAtTheRawByteLimit() throws {
    let prefix = String(repeating: "x", count: 12_287)
    let record = message(prefix + "🌿 later private text")
    let event = LocalTagger().event(for: record)
    let input = try #require(LocalTagger.review(event, in: record))
    #expect(input.truncated)
    #expect(input.byteCount == 12_288)
    #expect(input.text == prefix)
    // The first byte of the emoji was read, even though it cannot be displayed in isolation.
    #expect(LocalTagger.review(event, in: message(prefix + "🌿 revised suffix"))?.text == prefix)
    #expect(LocalTagger.review(event, in: message(prefix + "a")) == nil)
}

@Test func classifierProjectsLongApprovalRecordsAndKeepsHistoricalRawInput() throws {
    let request = "Forecast our budget and reconcile invoices with payroll expenses."
    let intro = "The following is the Codex agent history added since your last approval assessment.\r\n"
    let content = intro + ">>> ROOT CONVERSATION START\r\nassistant: " +
        String(repeating: "Debug the Swift compiler and fix failing unit tests. ", count: 300) +
        "\r\nuser: " + request + "\r\n<<< ROOT CONVERSATION END\r\nuser: A different task."
    let record = message(content)
    let classifier = LocalTagger()
    let event = classifier.event(for: record)
    #expect(event.cleaned == true)
    #expect(event.tags == ["Finance"])
    #expect(event.inputTokens == classifier.evaluate(request).inputTokens)
    #expect(classifier.tags(for: content) == classifier.tags(for: request))
    let current = try #require(LocalTagger.review(event, in: record))
    #expect(current.text == request)
    #expect(!current.truncated && current.byteCount == request.utf8.count)
    #expect(LocalTagger.review(event, in: message(content.replacingOccurrences(of: request, with: "A changed request."))) == nil)
    let old = LocalInferenceEvent(recordID: record.id, inputTokens: 12, tags: ["Engineering"], projectNames: [],
                                  inputFingerprint: Data(SHA256.hash(data: Data(content.utf8.prefix(12_288)))).base64EncodedString())
    let legacy = try #require(LocalTagger.review(old, in: record))
    #expect(legacy.truncated && legacy.text.hasPrefix(intro))
    #expect(!String(decoding: try JSONEncoder().encode(event), as: UTF8.self).contains(request))
    let context = message("<system-reminder>\nWe chose to deploy Swift compiler patches.\n</system-reminder>\n" + request)
    let direct = classifier.event(for: context)
    #expect(direct.tags == ["Finance"])
    #expect(LocalTagger.review(direct, in: context)?.text == request)
}

@Test func localInferenceDefaultsOffAndKeepsItsDataInsideTheEncryptedVault() throws {
    let previous = Data(#"{"sources":[],"records":[],"coverWhenInactive":true}"#.utf8)
    let decoded = try JSONDecoder().decode(VaultContents.self, from: previous)
    #expect(decoded.localInferenceEnabled != true)
    #expect(decoded.recordTags == nil)
    #expect(decoded.projects == nil)
    #expect(decoded.recordProjects == nil)
    #expect(decoded.inferenceEvents == nil)

    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let passphrase = "local inference test passphrase"
    var vault = Vault(folder: folder)
    var contents = try vault.create(passphrase: passphrase)
    #expect(contents.localInferenceEnabled != true)
    #expect(contents.recordTags == nil)

    let taggedID = "private-tagged-record-identifier"
    let untaggedID = "private-untagged-record-identifier"
    let project = LocalProject(name: "Private project name", description: "Private project description")
    let event = LocalInferenceEvent(recordID: taggedID, timestamp: Date(timeIntervalSince1970: 1000),
                                    inputTokens: 8, tags: ["Engineering"], projectNames: [project.name])
    contents.localInferenceEnabled = true
    contents.recordTags = [taggedID: ["Engineering"], untaggedID: []]
    contents.recordTagEngines = [taggedID: "qwen"]
    contents.projects = [project]
    contents.recordProjects = [taggedID: [project.id]]
    let verified = LocalTagger().event(for: message("Synthetic history.", id: untaggedID),
                                       timestamp: Date(timeIntervalSince1970: 1001))
    contents.inferenceEvents = [event, verified]
    try vault.save(contents)

    let contentsOnDisk = try String(contentsOf: vault.indexURL, encoding: .utf8)
    #expect(!contentsOnDisk.contains("localInferenceEnabled"))
    // The offline reader references recordTags after unlock. Only the encrypted
    // envelope can contain serialized user tags or engine assignments.
    #expect(!contentsOnDisk.contains(#""recordTags":"#))
    #expect(!contentsOnDisk.contains(#""recordTagEngines":"#))
    #expect(!contentsOnDisk.contains(taggedID))
    #expect(!contentsOnDisk.contains(untaggedID))
    #expect(!contentsOnDisk.contains(project.name))
    #expect(!contentsOnDisk.contains(project.description))
    // The reader can access this property after unlock, but no serialized assignments are exposed.
    #expect(!contentsOnDisk.contains(#""recordProjects":"#))
    #expect(!contentsOnDisk.contains(project.id.uuidString))
    // The reader can display the history after unlock. The JSON property,
    // event identifiers and model-input fingerprint must remain ciphertext.
    #expect(!contentsOnDisk.contains(#""inferenceEvents":"#))
    #expect(!contentsOnDisk.contains(event.id.uuidString))
    #expect(!contentsOnDisk.contains(verified.id.uuidString))
    let fingerprint = try #require(verified.inputFingerprint)
    #expect(!contentsOnDisk.contains(fingerprint))
    #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path) == ["index.html"])
    vault.lock()

    let restored = try vault.unlock(passphrase: passphrase)
    #expect(restored.localInferenceEnabled == true)
    #expect(restored.recordTags?[taggedID] == ["Engineering"])
    #expect(restored.recordTags?[untaggedID] == [])
    #expect(restored.recordTagEngines == [taggedID: "qwen"])
    #expect(restored.projects == [project])
    #expect(restored.recordProjects?[taggedID] == [project.id])
    #expect(restored.inferenceEvents == [event, verified])
}

@Test func qwenHistoryIsDistinctFromStatisticalTagsAndRejectsMalformedResponses() throws {
    let record = message("Check the quarterly budget.")
    var data = VaultContents(records: [record], recordTags: [record.id: ["Planning"]])
    #expect(data.needsQwen(record))
    func event(tags: [String], invalid: Bool) -> LocalInferenceEvent {
        LocalInferenceEvent(recordID: record.id, timestamp: Date(timeIntervalSince1970: 900),
                            inputTokens: 121, tags: tags, projectNames: [], engine: "qwen",
                            outputTokens: 2, truncated: false, invalidOutput: invalid)
    }
    let ignored = LocalInferenceEvent(recordID: record.id, inputTokens: 0, tags: [], projectNames: [],
                                      engine: "qwen", outputTokens: 0, cleaned: true, skipped: true)
    var withMetadata = data
    withMetadata.applyQwen(ignored)
    #expect(withMetadata.recordTags?[record.id] == ["Planning"])
    #expect(withMetadata.inferenceEvents?.last?.skipped == true)
    #expect(!withMetadata.needsQwen(record))
    #expect(data.needsQwen(record))
    data.applyQwen(event(tags: [], invalid: true))
    #expect(data.recordTags?[record.id] == ["Planning"])
    #expect(data.needsQwen(record))
    data.applyQwen(event(tags: ["Finance"], invalid: false))
    #expect(data.recordTags?[record.id] == ["Finance"])
    #expect(!data.needsQwen(record))
    let reopened = try JSONDecoder().decode(VaultContents.self, from: JSONEncoder().encode(data))
    #expect(!reopened.needsQwen(record))
    #expect(reopened.inferenceEvents == data.inferenceEvents)
    #expect(reopened.inferenceEvents?.last?.outputTokens == 2)
    #expect(reopened.inferenceEvents?.first?.invalidOutput == true)
    data.applyQwen(event(tags: [], invalid: false))
    #expect(data.recordTags?[record.id] == [])
    #expect(!data.needsQwen(record))
}
