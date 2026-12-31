import BYMYSELFCore
import Foundation
import Testing

@Test func projectEvidenceCuratesConversationsAcrossReclassification() throws {
    let compiler = LocalProject(name: "Reliability", description: "Swift compiler regression tests")
    let support = LocalProject(name: "Support", description: "Support inbox prioritization")
    let source = UUID()
    let first = evidenceRecord("first", source: source, text: "Swift compiler regression tests.")
    let second = evidenceRecord("second", source: source, role: "assistant", text: "Here are the results.")
    let samePathOtherSource = evidenceRecord("other-source", source: UUID(), text: first.text)
    let newMessage = evidenceRecord("new-message", source: source, role: "assistant", text: "Another result.")
    var contents = VaultContents(
        records: [first, second, samePathOtherSource], projects: [compiler, support],
        recordProjects: [first.id: [compiler.id], second.id: [support.id], samePathOtherSource.id: [compiler.id]]
    )

    #expect(ProjectEvidence.effectiveProjectAssignments(in: contents)[second.id] == [compiler.id, support.id])
    #expect(ProjectEvidence.setDecision(false, projectID: compiler.id, record: second, in: &contents))
    #expect(!ProjectEvidence.setDecision(false, projectID: compiler.id, record: first, in: &contents))
    let key = source.uuidString.lowercased() + ":path:" + first.relativePath
    #expect(contents.projectEvidenceOverrides?[compiler.id.uuidString.lowercased()]?[key] == false)

    contents.projects?[0].description = "Updated Swift compiler regression test suite"
    contents.records.append(newMessage)
    let rerun = LocalTagger(projects: contents.projects ?? []).evaluate(first.text)
    let rerunAssignments = [first.id: rerun.projectIDs, second.id: [support.id], samePathOtherSource.id: [compiler.id]]
    #expect(rerun.projectIDs.contains(compiler.id))
    let curated = ProjectEvidence.effectiveProjectAssignments(in: contents, inferredAssignments: rerunAssignments)
    #expect(curated[first.id] == [support.id])
    #expect(curated[second.id] == [support.id])
    #expect(curated[newMessage.id] == [support.id])
    for record in contents.records {
        #expect(ProjectEvidence.effectiveProjectIDs(for: record, in: contents, inferredAssignments: rerunAssignments)
                == curated[record.id] ?? [])
    }
    #expect(curated[samePathOtherSource.id] == [compiler.id])

    let updated = try #require(contents.projects?.first)
    let excluded = ProjectEvidence.snapshot(project: updated, in: contents, page: 0, showingAll: true)
    #expect(excluded.totalMatches == 1)
    #expect(excluded.rows.map(\.origin) == [.excluded, .inferred])
    #expect(excluded.rows.first?.messageCount == 3)
    #expect(ProjectEvidence.setDecision(nil, projectID: compiler.id, record: first, in: &contents))
    #expect(contents.projectEvidenceOverrides == nil)
    #expect(ProjectEvidence.effectiveProjectIDs(for: newMessage, in: contents) == [compiler.id, support.id])
}

@Test func projectEvidenceSeparatesSingletonsAndOpensTheOriginalConversation() throws {
    let project = LocalProject(name: "Reliability", description: "Swift compiler regression tests")
    let source = UUID()
    let first = evidenceRecord("first", source: source, text: "Could you investigate?")
    let second = evidenceRecord("second", source: source, role: "assistant", text: "Swift compiler regression tests.")
    let singleton1 = evidenceRecord("singleton-1", source: source, path: "", text: "A separate saved message")
    let singleton2 = evidenceRecord("singleton-2", source: source, path: "", text: "Another separate message")
    var contents = VaultContents(records: [first, second, singleton1, singleton2], projects: [project],
                                 recordProjects: [second.id: [project.id]])
    #expect(ProjectEvidence.setDecision(true, projectID: project.id, record: singleton1, in: &contents))
    #expect(ProjectEvidence.effectiveProjectIDs(for: singleton1, in: contents) == [project.id])
    #expect(ProjectEvidence.effectiveProjectIDs(for: singleton2, in: contents) == [])
    #expect(!ProjectEvidence.setDecision(true, projectID: UUID(), record: first, in: &contents))
    #expect(!ProjectEvidence.setDecision(
        true, projectID: project.id, record: evidenceRecord("missing", source: source), in: &contents
    ))

    let snapshot = ProjectEvidence.snapshot(project: project, in: contents, page: 0, showingAll: true)
    #expect(snapshot.totalConversations == 3)
    #expect(snapshot.totalMatches == 2)
    #expect(snapshot.rows.map(\.origin) == [.inferred, .included, .unmatched])
    let inferred = try #require(snapshot.rows.first)
    #expect(inferred.title == "session.jsonl")
    #expect(inferred.source == "Private source")
    #expect(inferred.preview == second.text)
    #expect(inferred.reasons == ["compiler", "regression", "swift", "tests"])
    #expect(inferred.score.map { $0 > 0 && $0 <= 1 } == true)
    #expect(snapshot.rows[1].score == nil)
    #expect(snapshot.rows[1].reasons.isEmpty)
    let saved = ProjectEvidence.snapshot(project: project, in: contents, page: 0, includeMatchReasons: false)
    #expect(saved.totalMatches == snapshot.totalMatches)
    #expect(saved.rows.first?.origin == .inferred)
    #expect(saved.rows.allSatisfy { $0.score == nil && $0.reasons.isEmpty })
    let reader = try #require(InferenceMapConversation(
        records: contents.records, absoluteRecordIndex: inferred.recordIndex, page: 0, requestID: "project-reader"
    ))
    let encoded = try JSONEncoder().encode(reader)
    let page = try #require(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    #expect(page["totalMessages"] as? Int == 2)
    #expect(page["title"] as? String == inferred.title)
    #expect((page["messages"] as? [[String: String]])?.compactMap { $0["text"] } == [first.text, second.text])
    #expect(!String(decoding: try JSONEncoder().encode(snapshot), as: UTF8.self).contains("private/directory"))

    ProjectEvidence.removeDecisions(forSource: UUID(), in: &contents)
    #expect(ProjectEvidence.effectiveProjectIDs(for: singleton1, in: contents) == [project.id])
    ProjectEvidence.removeDecisions(forSource: source, in: &contents)
    #expect(contents.projectEvidenceOverrides == nil)
    #expect(ProjectEvidence.setDecision(true, projectID: project.id, record: singleton1, in: &contents))
    ProjectEvidence.removeDecisions(forProject: project.id, in: &contents)
    #expect(contents.projectEvidenceOverrides == nil)
}

@Test func projectEvidenceSearchesAndPaginatesAcrossTheVault() throws {
    let project = LocalProject(name: "Reliability", description: "Swift compiler regression tests")
    let source = UUID()
    let records = (0..<260).map { index in
        evidenceRecord("record-\(index)", source: source, path: "archive/session-\(index).jsonl")
    }
    let distantReply = evidenceRecord(
        "distant", source: source, path: records[255].relativePath, role: "assistant", text: "Café release details."
    )
    let matches = records[240...].map { ($0.id, [project.id]) }
    let assignments = Dictionary(uniqueKeysWithValues: matches)
    let contents = VaultContents(records: records + [distantReply], projects: [project], recordProjects: assignments)

    let last = ProjectEvidence.snapshot(project: project, in: contents, page: 999)
    #expect(last.totalMatches == 20)
    #expect(last.totalConversations == 260)
    #expect(last.totalPages == 2)
    #expect(last.page == 1)
    #expect(last.rows.map(\.recordIndex) == Array(252...259))

    let search = ProjectEvidence.snapshot(project: project, in: contents, page: 0, showingAll: true, query: "cafe")
    #expect(search.filteredCount == 1)
    #expect(search.rows.first?.recordIndex == 255)
    #expect(search.rows.first?.messageCount == 2)
    let unmatched = ProjectEvidence.snapshot(
        project: project, in: contents, page: 0, showingAll: true, query: "SESSION-239.JSONL"
    )
    #expect(unmatched.rows.first?.origin == .unmatched)
    #expect(unmatched.rows.first?.recordIndex == 239)
}

@Test func projectEvidenceDecisionsRoundTripInsideTheEncryptedVault() throws {
    let old = Data(#"{"sources":[],"records":[],"coverWhenInactive":true}"#.utf8)
    #expect(try JSONDecoder().decode(VaultContents.self, from: old).projectEvidenceOverrides == nil)
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let passphrase = "project evidence test passphrase"
    let record = evidenceRecord("record", source: UUID(), path: "private/hidden-evidence.jsonl")
    let project = LocalProject(name: "Reliability", description: "Swift compiler regression tests")
    var vault = Vault(folder: folder)
    var contents = try vault.create(passphrase: passphrase)
    contents.projects = [project]
    contents.records = [record]
    #expect(ProjectEvidence.setDecision(true, projectID: project.id, record: record, in: &contents))
    try vault.save(contents)
    vault.lock()

    let html = try String(contentsOf: vault.indexURL, encoding: .utf8)
    // The reader includes the field name in its code. Only the encrypted payload may hold assignments.
    #expect(!html.contains(#""projectEvidenceOverrides":"#))
    #expect(!html.contains(project.id.uuidString.lowercased()))
    #expect(!html.contains("hidden-evidence.jsonl"))
    let reopened = try vault.unlock(passphrase: passphrase)
    #expect(reopened.projectEvidenceOverrides == contents.projectEvidenceOverrides)
    #expect(ProjectEvidence.effectiveProjectIDs(for: record, in: reopened) == [project.id])
}

private func evidenceRecord(
    _ id: String, source: UUID, path: String = "private/directory/session.jsonl", role: String = "user",
    text: String = "Fixture message"
) -> InteractionRecord {
    InteractionRecord(id: id, sourceID: source, sourceName: "Private source", relativePath: path,
                      role: role, text: text, timestamp: nil)
}
