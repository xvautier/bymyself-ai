import BYMYSELFCore
import Foundation
import Testing

private func record(
    _ id: String, _ text: String, source: UUID, path: String, role: String = "user"
) -> InteractionRecord {
    InteractionRecord(id: id, sourceID: source, sourceName: "Test notebook", relativePath: path,
                      role: role, text: text, timestamp: nil)
}

@Test func discoverySampleSeparatesKnowledgeFromHandsOnReportsAndPreservesTheVault() throws {
    var data = ProjectDiscovery.sample()
    let projects = try #require(data.projects)
    try #require(projects.count == 3)
    let ids = Set(projects.map(\.id))
    let cached = try ProjectBrief.build(project: projects[0], in: data)
    data.rememberBrief(cached, project: projects[0])
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let before = try encoder.encode(data)
    let result = try ProjectDiscovery.build(in: data, projectIDs: ids)

    #expect(result.projectCount == 3)
    #expect(result.conversationCount == 6)
    let irrigation = try #require(result.expertise.first { $0.label == "drip irrigation" })
    #expect(irrigation.projectCount == 3)
    #expect(irrigation.conversationCount == 3)
    #expect(Set(irrigation.sources.map(\.project.id)) == ids)
    #expect(irrigation.sources.allSatisfy { $0.kind == "practice" && $0.role == "user" })
    #expect(result.knowledge.contains { $0.label == "drip irrigation" })
    let soil = try #require(result.knowledge.first { $0.label == "soil moisture" })
    #expect(soil.projectCount == 3)
    #expect(soil.sources.contains { $0.kind == "question" })
    #expect(soil.sources.contains { $0.role == "assistant" })
    #expect(!result.expertise.contains { $0.label == "soil moisture" })

    for topic in result.knowledge + result.expertise {
        #expect(topic.conversationCount == Set(topic.sources.map(\.conversationKey)).count)
        #expect(topic.projectCount == Set(topic.sources.map(\.project.id)).count)
        for citation in topic.sources {
            let passage = try #require(ProjectBrief.resolve(citation, in: data))
            #expect(passage.record.text[passage.range].utf8.elementsEqual(citation.quote.utf8))
            #expect(ProjectEvidence.effectiveProjectIDs(for: passage.record, in: data).contains(citation.project.id))
        }
    }
    #expect(try ProjectDiscovery.build(in: data, projectIDs: ids) == result)
    #expect(try encoder.encode(data) == before)
}

@Test func discoveryRestrictsProjectScopeAndIgnoresMissingIDs() throws {
    let data = ProjectDiscovery.sample()
    let projects = try #require(data.projects)
    try #require(projects.count == 3)
    let selected: Set<UUID> = [projects[0].id, projects[1].id]
    let result = try ProjectDiscovery.build(in: data, projectIDs: selected.union([UUID()]))
    #expect(result.projectCount == 2)
    #expect(result.conversationCount == 4)
    let drip = try #require(result.expertise.first { $0.label == "drip irrigation" })
    #expect(Set(drip.sources.map(\.project.id)) == selected)
    // Only the first and third projects mention rainwater collection.
    #expect(!result.knowledge.contains { $0.label == "rainwater collection" })
    for topic in result.knowledge + result.expertise {
        #expect(topic.sources.allSatisfy { selected.contains($0.project.id) })
    }
    let single = try ProjectDiscovery.build(in: data, projectIDs: [projects[0].id, UUID()])
    #expect(single.projectCount == 1)
    #expect(single.knowledge.isEmpty && single.expertise.isEmpty)
}

@Test func discoveryRequiresIndependentConversationsAndDistinctEvidence() throws {
    let garden = LocalProject(name: "Garden", description: "Raised beds")
    let orchard = LocalProject(name: "Orchard", description: "Fruit trees")
    let ids: Set<UUID> = [garden.id, orchard.id]
    let source = UUID()
    let first = record("first", "I installed drip irrigation near the shed.", source: source, path: "a.jsonl")
    let reply = record("reply", "I repaired drip irrigation in the garden.", source: source, path: "a.jsonl")
    var data = VaultContents(records: [first, reply], projects: [garden, orchard],
                             recordProjects: [first.id: [garden.id], reply.id: [orchard.id]])
    let shared = try ProjectDiscovery.build(in: data, projectIDs: ids)
    #expect(shared.projectCount == 2)
    #expect(shared.conversationCount == 1)
    #expect(shared.knowledge.isEmpty && shared.expertise.isEmpty)

    // A second source with the same relative path is a new thread, but a copied passage
    // does not establish independent work, even if the punctuation differs.
    let copy = record("copy", "I installed drip irrigation near the shed!", source: UUID(), path: "a.jsonl")
    data.records = [first, copy]
    data.recordProjects = [first.id: [garden.id], copy.id: [orchard.id]]
    let duplicated = try ProjectDiscovery.build(in: data, projectIDs: ids)
    #expect(duplicated.conversationCount == 2)
    #expect(duplicated.knowledge.isEmpty && duplicated.expertise.isEmpty)

    // The first conversation is filed under both projects. The independent one
    // belongs only to Garden, so the first must represent Orchard.
    let other = record("other", "I tested drip irrigation around the new trees.", source: source, path: "b.jsonl")
    data.records = [first, other]
    data.recordProjects = [first.id: [garden.id, orchard.id], other.id: [garden.id]]
    let independent = try ProjectDiscovery.build(in: data, projectIDs: ids)
    let topic = try #require(independent.expertise.first { $0.label == "drip irrigation" })
    #expect(topic.sources.first { $0.recordID == first.id }?.project.id == orchard.id)
    #expect(topic.sources.first { $0.recordID == other.id }?.project.id == garden.id)
}

@Test func discoveryRejectsStaleCitationsAndFindsExactUnicodeBeyondTheFirstPage() throws {
    let garden = LocalProject(name: "Garden", description: "Seedlings")
    let orchard = LocalProject(name: "Orchard", description: "Citrus")
    let ids: Set<UUID> = [garden.id, orchard.id]
    let source = UUID()
    let start = record("intro", "OK.", source: source, path: "garden.jsonl")
    let filler = (0..<250).map { record("f\($0)", "OK.", source: source, path: start.relativePath) }
    let quote = "I tested drip irrigation for Cafe\u{301} seedlings 🌿."
    let prefix = "```\r\n" + quote + "\r\n```\r\n\r\n" + String(repeating: "💬", count: 40_000) + "\r\n\r\n- "
    let late = record("late", prefix + quote, source: source, path: start.relativePath)
    let peer = record("peer", "I installed drip irrigation around citrus trees.", source: source, path: "orchard.jsonl")
    var data = VaultContents(records: [start] + filler + [late, peer], projects: [garden, orchard],
                             recordProjects: [peer.id: [orchard.id]])
    #expect(ProjectEvidence.setDecision(true, projectID: garden.id, record: start, in: &data))
    let result = try ProjectDiscovery.build(in: data, projectIDs: ids)
    let topic = try #require(result.expertise.first { $0.label == "drip irrigation" })
    let citation = try #require(topic.sources.first { $0.recordID == late.id })
    let passage = try #require(ProjectBrief.resolve(citation, in: data))
    #expect(passage.record == late)
    #expect(passage.conversation == [start] + filler + [late])
    #expect(passage.record.text[passage.range].utf8.elementsEqual(quote.utf8))
    #expect(NSRange(passage.range, in: passage.record.text).location == prefix.utf16.count)

    var changed = data
    changed.records[1 + filler.count] = record(late.id, late.text + " Updated.", source: source, path: late.relativePath)
    #expect(ProjectBrief.resolve(citation, in: changed) == nil)
    var renamed = data
    renamed.projects?[0].name = "Renamed"
    #expect(ProjectBrief.resolve(citation, in: renamed) == nil)

    // The message still belongs to another project, but this citation was for Garden.
    data.recordProjects?[late.id] = [garden.id, orchard.id]
    #expect(ProjectEvidence.setDecision(false, projectID: garden.id, record: start, in: &data))
    #expect(ProjectEvidence.effectiveProjectIDs(for: late, in: data) == [orchard.id])
    #expect(ProjectBrief.resolve(citation, in: data) == nil)
    let excluded = try ProjectDiscovery.build(in: data, projectIDs: ids)
    #expect(excluded.knowledge.isEmpty && excluded.expertise.isEmpty)
}

@Test func discoveryDoesNotTreatPlansTeamReportsOrAssistantTextAsPersonalPractice() throws {
    let garden = LocalProject(name: "Garden", description: "Plants")
    let orchard = LocalProject(name: "Orchard", description: "Trees")
    let source = UUID()
    let records = [
        record("team", "We installed drip irrigation along the hedges.", source: source, path: "a"),
        record("assistant", "I repaired drip irrigation around the trees.", source: source, path: "b", role: "assistant"),
        record("planned", "I might install drip irrigation in the nursery.", source: source, path: "c"),
        record("question", "How can I measure drip irrigation efficiency?", source: source, path: "d")
    ]
    let data = VaultContents(records: records, projects: [garden, orchard],
                             recordProjects: ["team": [garden.id], "assistant": [orchard.id],
                                              "planned": [garden.id], "question": [orchard.id]])
    let result = try ProjectDiscovery.build(in: data, projectIDs: [garden.id, orchard.id])
    let topic = try #require(result.knowledge.first { $0.label == "drip irrigation" })
    #expect(Set(topic.sources.map(\.kind)) == ["team", "report", "proposal", "question"])
    #expect(result.expertise.isEmpty)
}

@Test func cancelledDiscoveryNeverPublishesAReport() async throws {
    let data = ProjectDiscovery.sample()
    let ids = Set((try #require(data.projects)).map(\.id))
    let task = Task {
        withUnsafeCurrentTask { $0?.cancel() }
        return try ProjectDiscovery.build(in: data, projectIDs: ids)
    }
    await #expect(throws: CancellationError.self) { try await task.value }
}
