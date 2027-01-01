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

@Test func largeLibraryWorkflowPreservesSourceOffsetsAcrossFiltersAndAProject() throws {
    let source = UUID()
    var data = VaultContents()
    data.sources = [ScanSource(id: source, name: "Codex", path: "Fake folder", kind: .codex)]
    let projects = (0..<2).map { LocalProject(name:"Library \($0)",description:"Fictional work") }
    data.projects = projects
    var records:[InteractionRecord] = []
    var links:[String:[UUID]] = [:], tags:[String:[String]] = [:], engines:[String:String] = [:]
    var builtIn:[LocalInferenceEvent] = [], model:[LocalInferenceEvent] = []
    let phrase="Chestnut Café"
    let deep = String(repeating:"A test note 🌈. ", count:180) +
        String(repeating:"We chose \(phrase) for lunch. ",count:17)
    for i in 0..<3211 {
        let thread=i%107, id="item-\(i)"
        let text:String
        if i==0 { text=deep }
        else if i<117 { text="Check the \(phrase) bookings for table \(i)." }
        else if i<422 {
            text=">>> ROOT CONVERSATION START\nuser: We agreed to keep shelf \(i).\nassistant: Try another shelf.\n<<< ROOT CONVERSATION END"
        }
        else { text=i<1065 ? "Could you check this again?" : "No reply from this user." }
        let r=InteractionRecord(id:id,sourceID:source,sourceName:"Codex",relativePath:"rollout-\(10000+thread).jsonl",
            role:i<1065 ? "user":"assistant",text:text,timestamp:Date(timeIntervalSince1970:Double(i)))
        records.append(r)
        if thread<15 { links[id]=[projects[thread%2].id] }
        let result:[String]=i<892 ? [] : ["Planning"]
        tags[id]=result
        builtIn.append(LocalInferenceEvent(recordID:id,inputTokens:12,tags:result,projectNames:[]))
        if i<1649 { engines[id]="qwen" }
    }
    for i in 0..<2243 {
        model.append(LocalInferenceEvent(recordID:"item-\(i%1649)",inputTokens:175,tags:["Planning"],
            projectNames:[],engine:"qwen",outputTokens:1,invalidOutput:i>=2234))
    }
    data.records=records
    data.recordProjects=links
    data.recordTags=tags
    data.recordTagEngines=engines
    data.inferenceEvents=builtIn+model
    let report=try WorkspaceCheck.run(data)
    #expect(report.messages==3211 && report.conversations==107)
    #expect(report.projects==2 && report.assigned==15 && report.unfiled==92)
    #expect(report.withWorkspace==0 && report.wrappers==305)
    #expect(report.userMessages==1065 && report.senderMatches==1065)
    #expect(report.unclassifiedMatches==892 && report.unevaluated==0)
    #expect(report.builtInEvents==3211 && report.qwenEvents==2243 && report.pendingQwen==1562)
    #expect(report.invalidResults==9 && report.invalidCitations==0)
    #expect(try Continuity.home(in:data).unfiled?.conversations.count==92)
    let query=LibraryQuery("role:user topic:unclassified “Chestnut Cafe”")
    let results=data.searchResults(query)
    #expect(results.count==117)
    let item=try #require(results.first { $0.id=="item-0" })
    let hit=try #require(item.range)
    #expect(hit.location>2100)
    let matches=LibraryOccurrences(messages:[records[0]],query:query,in:data)
    #expect(matches.count==17)
    for i in 0..<17 {
        let range = try #require(matches.hit(at:i)?.range)
        #expect((deep as NSString).substring(with:range)==phrase)
    }
    #expect(!report.text.contains(phrase))
}
