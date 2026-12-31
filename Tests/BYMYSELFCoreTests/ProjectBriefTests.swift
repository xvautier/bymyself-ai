import BYMYSELFCore
import Foundation
import Testing

private func message(_ id: String, _ source: UUID, _ text: String, role: String = "user",
                     path: String = "test/session.jsonl", date: Date? = nil) -> InteractionRecord {
    InteractionRecord(id: id, sourceID: source, sourceName: "Test source", relativePath: path,
                      role: role, text: text, timestamp: date)
}

@Test func briefUsesCuratedConversationsAndHighlightsTheOriginalRange() throws {
    let project = LocalProject(name: "Atlas", description: "Offline backups")
    let source = UUID()
    let intro = message("intro", source, "Can we test the Atlas backup?")
    let quote = "Do not\r\nship the Cafe\u{301} backup 📁 until the audit passes."
    // A quote in a code block must never attract a citation for a later identical passage.
    let prefix = "```\r\n" + quote + "\r\n```\r\n" + String(repeating: "💡", count: 80000) + "\r\n\r\n- "
    let late = message("late", source, prefix + quote, date: Date(timeIntervalSince1970: 42))
    let excluded = message("private", UUID(), "Keep this confidential Atlas secret.", path: intro.relativePath)
    let manual = message("manual", source, "I recommend keeping Atlas offline.", role: "assistant", path: "")
    let other = message("other", source, "Use the unfiled backup instead.", path: "")
    let filler = (0..<250).map { message("f\($0)", source, "OK.") }
    var data = VaultContents(records: [intro, excluded, other] + filler + [late, manual],
                             projects: [project], recordProjects: [intro.id: [project.id], excluded.id: [project.id]])
    #expect(ProjectEvidence.setDecision(false, projectID: project.id, record: excluded, in: &data))
    #expect(ProjectEvidence.setDecision(true, projectID: project.id, record: manual, in: &data))
    let citations = try ProjectBrief.generate(project: project, in: data)
    #expect(citations.map(\.recordID) == [late.id, intro.id, manual.id])
    #expect(citations.map(\.kind) == ["instruction", "question", "proposal"])
    #expect(try ProjectBrief.generate(project: project, in: data) == citations)
    let citation = try #require(citations.first)
    #expect(citation.quote.utf8.elementsEqual(quote.utf8))
    let result = try #require(ProjectBrief.resolve(citation, in: data))
    #expect(result.record == late)
    #expect(result.conversation == [intro] + filler + [late])
    #expect(result.record.text[result.range].utf8.elementsEqual(quote.utf8))
    #expect(NSRange(result.range, in: result.record.text).location == prefix.utf16.count)
    let last = try #require(citations.last)
    let singleton = try #require(ProjectBrief.resolve(last, in: data))
    #expect(singleton.conversation == [manual])
}

@Test func briefRejectsStaleSourcesAndRechecksMembershipAtClickTime() throws {
    let project = LocalProject(name: "Backups", description: "Encrypted copies")
    let record = message("stable", UUID(), "Keep encrypted backups offline. Never upload them.")
    var data = VaultContents(records: [record], projects: [project], recordProjects: [record.id: [project.id]])
    let citations = try ProjectBrief.generate(project: project, in: data)
    #expect(citations.count == 2)
    #expect(Set(citations.map(\.id)).count == 2)
    let citation = try #require(citations.first)
    data.records.insert(message("another", UUID(), "Another conversation."), at: 0)
    #expect(ProjectBrief.resolve(citation, in: data)?.record == record)
    data.records[1] = message(record.id, record.sourceID, record.text + " An edit outside the cited span.")
    #expect(ProjectBrief.resolve(citation, in: data) == nil)
    data.records[1] = record
    #expect(ProjectEvidence.setDecision(false, projectID: project.id, record: record, in: &data))
    #expect(ProjectBrief.resolve(citation, in: data) == nil)
    #expect(try ProjectBrief.generate(project: project, in: data).isEmpty)
    #expect(ProjectEvidence.setDecision(true, projectID: project.id, record: record, in: &data))
    data.projects?[0].description = "Changed"
    #expect(ProjectBrief.resolve(citation, in: data) == nil)
    data.projects = [project]
    data.records.removeLast()
    #expect(ProjectBrief.resolve(citation, in: data) == nil)
}

@Test func cancellingABriefCannotPublishPartialResults() async {
    let project = LocalProject(name: "Work", description: "Sample")
    let task = Task {
        withUnsafeCurrentTask { $0?.cancel() }
        return try ProjectBrief.generate(project: project, in: VaultContents(projects: [project]))
    }
    await #expect(throws: CancellationError.self) { try await task.value }
}
