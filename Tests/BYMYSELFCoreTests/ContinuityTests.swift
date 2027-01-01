import BYMYSELFCore
import Foundation
import Testing

private let releaseName = "Orchard · Mobile release"
private func orchard() -> VaultContents { Continuity.sample(addingTo: VaultContents()) }

@Test func continuityHomeReopensAProjectWithoutClassifyingAnything() throws {
    let data = orchard()
    let home = try Continuity.home(in: data)
    let mobile = try #require(home.projects.first)
    #expect(mobile.name == releaseName)
    #expect(mobile.messageCount == 2)
    #expect(mobile.conversationCount == 2)
    #expect(mobile.added == 1 && mobile.changed == 0 && mobile.removed == 0)
    #expect(!mobile.nextStep.isEmpty)
    #expect(mobile.claims.contains { $0.text.contains("Monday") })
    #expect(home.suggestions.contains { $0.projectID == mobile.id })
    #expect(home.suggestions.contains { $0.projectID == nil && $0.name.localizedCaseInsensitiveContains("Compass") })
    #expect(data.recordTags == nil && data.inferenceEvents == nil)
}

@Test func continuityAnswersFollowUpsWithVerifiableProjectSources() throws {
    let data = orchard()
    let project = try #require(data.projects?.first)
    let first = try Continuity.ask("Why did we move the release?", projectID: project.id, context: [], in: data)
    let change = try #require(first.claims.first { $0.text.contains("Monday") })
    let cite = try #require(change.sources.first)
    let passage = try #require(Continuity.resolve(cite, projectID: project.id, in: data))
    #expect(String(passage.record.text[passage.range]) == cite.quote)
    #expect(cite.quote.contains("offline sync failed"))
    #expect(!first.claims.contains { $0.text.contains("second test") })
    #expect(Continuity.resolve(cite, projectID: nil, in: data) == nil)
    let older = try Continuity.ask("What was the previous plan?", projectID: project.id, context: first.context, in: data)
    #expect(older.claims.contains { $0.text.contains("Friday") })
    let unknown = try Continuity.ask("What is the granite price in Peru?", projectID: project.id, context: [], in: data)
    #expect(unknown.claims.isEmpty)
    let named = try Continuity.ask("What did we decide in Orchard?", projectID: nil, context: [], in: data)
    let narrowed = try #require(named.claims.first?.sources.first)
    let original = try #require(Continuity.resolve(narrowed, projectID: nil, in: data))
    var reassigned = data
    let other = LocalProject(name: "Another project", description: "Unrelated work")
    reassigned.projects?.append(other)
    ProjectEvidence.setDecision(true, projectID: other.id, record: original.record, in: &reassigned)
    ProjectEvidence.setDecision(false, projectID: project.id, record: original.record, in: &reassigned)
    #expect(Continuity.resolve(narrowed, projectID: nil, in: reassigned) == nil)
    var removed = data
    ProjectEvidence.setDecision(false, projectID: project.id, record: passage.record, in: &removed)
    #expect(Continuity.resolve(cite, projectID: project.id, in: removed) == nil)
    let r = passage.record
    removed = data
    removed.records[1] = InteractionRecord(id: r.id, sourceID: r.sourceID, sourceName: r.sourceName,
        relativePath: r.relativePath, role: r.role, text: r.text + " Later edits.", timestamp: r.timestamp)
    #expect(Continuity.resolve(cite, projectID: project.id, in: removed) == nil)
}

@Test func continuityReviewChoicesAndCheckpointSurviveOnlyInEncryptedState() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let pass = UUID().uuidString
    var vault = Vault(folder: folder)
    _ = try vault.create(passphrase: pass)
    var data = orchard()
    let home = try Continuity.home(in: data)
    let mobile = try #require(home.projects.first)
    let idea = try #require(home.suggestions.first { $0.projectID == mobile.id })
    let key = try #require(idea.conversations.first?.key)
    #expect(throws: Continuity.Failure.self) {
        try Continuity.accept(idea, keys: [], name: idea.name, in: &data)
    }
    var stale = data
    stale.records.removeAll { $0.id == "orchard-3" }
    #expect(throws: Continuity.Failure.self) {
        try Continuity.accept(idea, keys: [key], name: idea.name, in: &stale)
    }
    stale = data
    let row = try #require(stale.records.firstIndex { $0.id == "orchard-3" })
    let r = stale.records[row]
    stale.records[row] = InteractionRecord(id: r.id, sourceID: r.sourceID, sourceName: r.sourceName,
        relativePath: r.relativePath, role: r.role, text: "A replacement", timestamp: r.timestamp, projectHint: r.projectHint)
    #expect(throws: Continuity.Failure.self) {
        try Continuity.accept(idea, keys: [key], name: idea.name, in: &stale)
    }
    #expect(stale.projectEvidenceOverrides == data.projectEvidenceOverrides)
    let note = "Retest on spare unit 0099"
    try Continuity.review(projectID: mobile.id, nextStep: note, in: &data)
    let savedID = try Continuity.accept(idea, keys: [key], name: idea.name, in: &data)
    #expect(savedID == mobile.id)
    let before = try Continuity.home(in: data)
    let compass = try #require(before.suggestions.first { $0.projectID == nil })
    Continuity.dismiss(compass, in: &data)
    try vault.save(data)
    vault.lock()
    let disk = try String(contentsOf: vault.indexURL, encoding: .utf8)
    #expect(!disk.contains(note))
    #expect(!disk.contains("unit 0099"))
    #expect(disk.contains("ContinuityView"))
    var restored = try vault.unlock(passphrase: pass)
    let after = try Continuity.home(in: restored)
    let check = try #require(after.projects.first)
    #expect(check.nextStep == note)
    #expect(check.added == 2)
    #expect(Continuity.hasDismissed(in: restored))
    #expect(!after.suggestions.contains { $0.id == compass.id })
    let changes = try Continuity.ask("What changed since my last review?", projectID: savedID, context: [], in: restored)
    #expect(changes.claims.contains { $0.text.contains("second test") })
    Continuity.restoreSuggestions(in: &restored)
    let fresh = try #require(try Continuity.home(in: restored).suggestions.first { $0.id == compass.id })
    let one = try #require(fresh.conversations.first)
    let created = try Continuity.accept(fresh, keys: [one.key], name: "Compass private test", in: &restored)
    let result = try #require(try Continuity.home(in: restored).projects.first { $0.id == created })
    #expect(result.conversationCount == 1)
    try Continuity.review(projectID: mobile.id, nextStep: note, in: &restored)
    let qa = try #require(restored.records.first { $0.id == "orchard-2" })
    ProjectEvidence.setDecision(false, projectID: mobile.id, record: qa, in: &restored)
    Continuity.prune(in: &restored)
    let pruned = try #require(try Continuity.home(in: restored).projects.first { $0.id == mobile.id })
    #expect(pruned.removed == 2)
    #expect(!pruned.claims.contains { $0.text.contains("second test") })
    Continuity.remove(projectID: mobile.id, in: &restored)
    #expect(try Continuity.home(in: restored).projects.first { $0.id == mobile.id }?.reviewedAt == nil)
}

@Test func continuityHandoffIncludesOnlyChosenEvidenceAndMasksSecrets() throws {
    let data = orchard()
    let current = try #require(try Continuity.home(in: data).projects.first)
    let chosen = try #require(current.claims.first { $0.text.contains("Monday") })
    let text = Continuity.handoff(projectName: "/Users/test/Private.txt", claims: [chosen],
        nextStep: "Ask me@example.com for confirmation. password=never-share-this")
    #expect(text.contains("Monday"))
    #expect(!text.contains("Friday"))
    #expect(!text.contains("me@example.com"))
    #expect(!text.contains("Private.txt"))
    #expect(!text.contains("never-share-this"))
    #expect(!text.contains(".jsonl"))
}

@Test func continuityScannerUsesOnlyWorkingFolderName() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let jsonl = """
    {"type":"session_meta","payload":{"cwd":"/Users/test/PrivateParent/Orchard"}}
    {"type":"event_msg","payload":{"type":"user_message","message":"We chose a Friday release."}}
    """
    try jsonl.write(to: folder.appending(path:"rollout-example.jsonl"), atomically: true, encoding: .utf8)
    let source = ScanSource(name: "Codex", path: folder.path, kind: .codex)
    let result = try LocalScanner.scan(source)
    #expect(result.records.count == 1)
    #expect(result.records.first?.projectHint == "Orchard")
    #expect(result.records.first?.text == "We chose a Friday release.")
}

private let interchangeNode = ProcessInfo.processInfo.environment["PATH"]?.split(separator: ":")
    .map { URL(fileURLWithPath: String($0)).appending(path: "node") }
    .first { FileManager.default.isExecutableFile(atPath: $0.path) }

@Test(.enabled(if: interchangeNode != nil, "Requires local Node.js"))
func continuityVaultInterchange() throws {
    let node = try #require(interchangeNode)
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: folder) }
    var vault = Vault(folder: folder)
    let pass = UUID().uuidString
    let file = vault.indexURL
    try #require(FileManager.default.createFile(atPath: file.path, contents: nil, attributes: [.posixPermissions: 0o600]))

    func portable(_ mode: String) throws {
        let command = Process()
        command.executableURL = node
        command.arguments = [root.appending(path: "portable/verify-interchange.cjs").path, mode]
        command.environment = ["BYMYSELF_TEST_PASSPHRASE": pass]
        let stream = try mode == "create" ? FileHandle(forWritingTo: file) : FileHandle(forReadingFrom: file)
        defer { try? stream.close() }
        if mode == "create" { command.standardOutput = stream } else { command.standardInput = stream }
        try command.run()
        command.waitUntilExit()
        try #require(command.terminationStatus == 0)
    }

    try portable("create")
    var data = try vault.unlock(passphrase: pass)
    let home = try Continuity.home(in: data)
    let mobile = try #require(home.projects.first)
    #expect(mobile.messageCount == 4 && mobile.conversationCount == 3)
    #expect(mobile.added == 0 && mobile.changed == 0 && mobile.removed == 0)
    #expect(mobile.nextStep == "Check spare phone 7C")
    let pinned = try #require(mobile.resume?.sources.first)
    let highlighted = try #require(Continuity.resolve(pinned, projectID: mobile.id, in: data))
    #expect(String(highlighted.record.text[highlighted.range]) == "The older phone still needs a second test.")
    #expect(mobile.reviewedAt == Date(timeIntervalSince1970: 1_810_000_000.125))
    #expect(Continuity.hasDismissed(in: data) && home.suggestions.isEmpty)
    Continuity.restoreSuggestions(in: &data)
    #expect(try Continuity.home(in: data).suggestions.map(\.name) == ["Compass"])

    let answer = try Continuity.ask("What still needs testing?", projectID: mobile.id, context: [], in: data)
    let cite = try #require(answer.claims.flatMap(\.sources).first { $0.recordID.hasPrefix("portable:") })
    let source = try #require(Continuity.resolve(cite, projectID: mobile.id, in: data))
    let record = source.record
    #expect(data.topics(for: record) == ["Engineering","Data"])
    #expect(data.recordTags?[record.id] == ["Finance"])
    #expect(!data.needsQwen(record))
    let other = try #require(data.records.first { $0.id == "orchard-1" })
    #expect(data.topics(for:other) == [])
    let edited = data.setManualTopics(["Planning"], for: other)
    try #require(edited)
    #expect(record.sourceID == data.sources.first?.id && record.timestamp == nil)
    #expect(data.projectEvidenceOverrides?[mobile.id.uuidString.lowercased()]?[ProjectEvidence.conversationKey(for: record)] == true)
    #expect(cite.start == "📱 Cafe\u{301} QA notes.\r\n".utf16.count)
    #expect(String(record.text[source.range]) == "The older phone still needs a second test.")

    let priorPlan = try Continuity.ask("Why did the release move?", projectID: mobile.id, context: [], in: data)
    let picked = try #require(priorPlan.claims.first { $0.text.contains("Monday") }?.sources.first)
    try Continuity.review(projectID: mobile.id, nextStep: "Confirm device 9D", passage: picked, in: &data)
    func message(_ id: String, _ text: String) -> InteractionRecord {
        InteractionRecord(id: id, sourceID: record.sourceID, sourceName: record.sourceName, relativePath: record.relativePath,
                          role: record.role, text: text, timestamp: record.timestamp, projectHint: record.projectHint,
                          importAnchor: id == record.id ? record.importAnchor : nil)
    }
    let index = try #require(data.records.firstIndex { $0.id == record.id })
    data.discardTopicResults(forID: record.id)
    data.records[index] = message(record.id, record.text.replacingOccurrences(of: "second", with: "third"))
    data.records.append(message("added-in-swift", "We decided to retest the tablet in the lab."))
    let prior = try #require(data.records.first { $0.id == "orchard-0" })
    try #require(ProjectEvidence.setDecision(false, projectID: mobile.id, record: prior, in: &data))
    Continuity.prune(in: &data)
    #expect(Continuity.resolve(cite, projectID: mobile.id, in: data) == nil)
    let updated = try #require(try Continuity.home(in: data).projects.first)
    #expect(updated.added == 1 && updated.changed == 1 && updated.removed == 1)
    try vault.save(data)
    vault.lock()
    #expect(try !String(contentsOf: file, encoding: .utf8).contains(updated.nextStep))
    try portable("verify")
}
