import BYMYSELFCore
import Foundation
import Testing

@Test func checkupUsesOnlyAggregateValuesWithNoRecordFields() throws {
    let sample = Continuity.sample(addingTo: VaultContents())
    let report = try WorkspaceCheck.run(sample)
    #expect(report.messages == sample.records.count)
    #expect(report.projects == 1)
    #expect(report.answers > 0 && report.citations > 0 && report.invalidCitations == 0)
    #expect(report.handoffReady == 1)
    #expect(report.proposedConversations >= 2)
    let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(report)) as? [String:Any]
    let serialized = try #require(json)
    #expect(serialized.values.allSatisfy { $0 is Int })
    #expect(!report.text.contains("Orchard"))
    #expect(!report.text.contains("Monday"))
    #expect(!report.text.contains("Codex"))
    for record in sample.records {
        #expect(!report.text.contains(record.relativePath))
        #expect(!report.text.contains(record.id))
        #expect(!report.text.contains(record.text))
    }
    let home = try Continuity.home(in: sample)
    #expect(home.projects.first?.added == 1)
    #expect(home.projects.first?.nextStep.contains("phone") == true)
}

@Test func checkupHandlesEmptyAndUnclassifiedVaults() throws {
    let empty = try WorkspaceCheck.run(VaultContents())
    #expect(empty.messages == 0 && empty.citations == 0 && empty.handoffReady == 0)
    let source = UUID()
    let record = InteractionRecord(id:"one",sourceID:source,sourceName:"A secret source",relativePath:"secret.txt",
        role:"user",text:"We decided to move the deadline to Monday.",timestamp:nil)
    let data = VaultContents(records:[record])
    let report = try WorkspaceCheck.run(data)
    #expect(report.messages == 1 && report.simulatedProjectMessages == 1 && report.pendingQwen == 1)
    #expect(report.invalidCitations == 0 && report.citations > 0)
    #expect(data.projects == nil && data.continuity == nil)
}

@Test func startProjectFromSourcesRequiresReviewedMembershipAndCurrentText() throws {
    var data = Continuity.sample(addingTo: VaultContents())
    let home = try Continuity.home(in: data)
    #expect(home.unfiledCount == 3)
    let report = try Continuity.ask("\"Compass trail map\"", projectID:nil, context:[], in:data)
    let choice = try #require(report.selection)
    #expect(choice.conversations.count == 2)
    let first = try #require(choice.conversations.first)
    let before = data
    let chosenID = try Continuity.accept(choice, keys:[first.key], name:"Trail map", in:&data)
    let project = try #require(try Continuity.home(in:data).projects.first { $0.id == chosenID })
    #expect(project.conversationCount == 1)
    let followup = try Continuity.ask("\"Compass trail map\"", projectID:chosenID, context:[], in:data)
    #expect(followup.selection == nil && !followup.claims.isEmpty)
    var stale=before
    stale.records.removeAll { $0.id == first.recordID }
    #expect(throws: Continuity.Failure.self) {
        try Continuity.accept(choice, keys:[first.key], name:"Stale", in:&stale)
    }
}

@Test func workspaceMaskingRemovesQuotedSecretsAndTheirSuffixes() throws {
    let incoming = #"Task. Set password='synthetic alpha beta' for testing. Use api_token="synthetic \"quoted\" beta". Keep this sentence."#
    let masked = ShareDraft.redact(incoming)
    #expect(masked.contains("[secret removed]"))
    #expect(masked.contains("Keep this sentence."))
    for term in ["synthetic","alpha","beta","quoted"] { #expect(!masked.contains(term)) }
    #expect(ShareDraft.redact(masked) == masked)
}
