import BYMYSELFCore
import Foundation
import Testing

private let project = LocalProject(name:"Cedar Festival", description:"Community concert and lantern displays")
private func row(_ id:String, _ text:String, _ file:String="one.jsonl", _ role:String="user") -> InteractionRecord {
    InteractionRecord(id:id,sourceID:UUID(uuidString:"ABCDEF00-1111-2222-3333-444444444444")!,
                      sourceName:"Fictional notes",relativePath:file,role:role,text:text,timestamp:nil)
}

@Test func projectMatchChecksAllChatsButOnlyCitesOriginalApprovedSpeakers() throws {
    let quote="Schedule the Cedar Festival concert after the lantern displays."
    let a=row("a","🌲\r\n"+String(repeating:"I am checking the opening date.\n",count:50)+quote)
    let b=row("b","We should print signs for the Cedar Festival tomorrow.")
    let c=row("c","Assistant quote of Cedar Festival","other","assistant")
    let d=row("d",">>> ROOT CONVERSATION START\nassistant: \(quote)\nuser: Thank you.\n<<< ROOT CONVERSATION END","review")
    var data=VaultContents(records:[a,b,c,d],projects:[project])
    let report=try ProjectMatch.scan(project:project,in:data,settings:.init(),file:nil)
    #expect(report.messages==4 && report.conversations==3 && report.rows.count==1 && report.modelCalls==0)
    let hit=try #require(report.rows.first)
    #expect(hit.quote==quote && !hit.strong && hit.messageCount==2)
    let passage=try #require(ProjectMatch.resolve(hit,in:data))
    #expect(passage.record.text[passage.range].utf16.elementsEqual(quote.utf16))
    #expect(hit.start>1300)
    #expect(data.projectMatching==nil && data.projectEvidenceOverrides==nil)
    try ProjectMatch.apply(report,include:[hit.key],exclude:[],in:&data)
    #expect(ProjectEvidence.effectiveProjectIDs(for:b,in:data)==[project.id])
    #expect(try ProjectMatch.scan(project:project,in:data,settings:.init(),file:nil).skipped==1)
    #expect(throws:ProjectMatch.Failure.self){ try ProjectMatch.apply(report,include:[],exclude:[hit.key],in:&data) }
    data.records.removeAll{$0.id=="a"}
    #expect(ProjectMatch.resolve(hit,in:data)==nil)
}

@Test func projectMatchNeverOverridesAnExistingChoiceAndRejectsChangesAfterReview() throws {
    let a=row("a","Draft an itinerary for Cedar Festival.")
    let b=row("b","Consider a Cedar Festival torchlight procession.","new")
    var data=VaultContents(records:[a,b],projects:[project])
    let removed=ProjectEvidence.setDecision(false,projectID:project.id,record:a,in:&data)
    #expect(removed)
    let report=try ProjectMatch.scan(project:project,in:data,settings:.init(mode:"manual"),file:nil)
    #expect(report.rows.count==1 && report.rows[0].recordID=="b" && report.skipped==1)
    let key=try #require(report.rows.first?.key)
    #expect(throws:ProjectMatch.Failure.self){try ProjectMatch.apply(report,include:[key],exclude:[key],in:&data)}
    #expect(throws:ProjectMatch.Failure.self){try ProjectMatch.apply(report,include:["forged"],exclude:[],in:&data)}
    data.records.append(row("extra","Changed after scanning","new"))
    #expect(throws:ProjectMatch.Failure.self){try ProjectMatch.apply(report,include:[key],exclude:[],in:&data)}
    #expect(ProjectEvidence.effectiveProjectIDs(for:b,in:data).isEmpty)
    #expect(throws:ProjectMatch.Failure.self) {
        try ProjectMatch.scan(project:project,in:data,settings:.init(mode:"automatic"),file:nil)
    }
}

@Test func projectMatchPersistsOnlyChoicesAndSettingsThroughEncryptedReopen() throws {
    let folder=FileManager.default.temporaryDirectory.appending(path:UUID().uuidString)
    defer { try? FileManager.default.removeItem(at:folder) }
    var vault=Vault(folder:folder)
    let pass=UUID().uuidString
    var data=try vault.create(passphrase:pass)
    let a=row("a","Restore the firefly lanterns in the outdoor pavilion.")
    let b=row("b","Restore the firefly lanterns in the private collection.","b")
    data.records=[a,b]
    data.projects=[project]
    let opts=ProjectMatch.Settings(mode:"manual",keywords:"firefly lanterns",exclusions:"private collection")
    let report=try ProjectMatch.scan(project:project,in:data,settings:opts,file:nil)
    #expect(report.rows.count==1)
    let hit=try #require(report.rows.first)
    try ProjectMatch.apply(report,include:[],exclude:[hit.key],in:&data)
    let serialized=String(decoding:try JSONEncoder().encode(data.projectMatching),as:UTF8.self)
    #expect(!serialized.contains("pavilion") && !serialized.contains("prompt"))
    try vault.save(data)
    vault.lock()
    let bytes=try String(contentsOf:vault.indexURL,encoding:.utf8)
    #expect(!bytes.contains("firefly lanterns") && !bytes.contains("pavilion"))
    var restored=try vault.unlock(passphrase:pass)
    #expect(ProjectMatch.settings(for:project,in:restored)==opts)
    #expect(try ProjectMatch.scan(project:project,in:restored,settings:opts,file:nil).rows.isEmpty)
    restored.projects=nil
    ProjectMatch.prune(in:&restored)
    #expect(restored.projectMatching==nil)
    vault.lock()
}

@Test func projectMatchSupportsBroadUnicodeWithoutSplittingSurrogates() throws {
    let long=String(repeating:"🌱",count:401)+" Work on Cedar Festival concert seating before the gates open."
    let item=row("a",long)
    let d=VaultContents(records:[item],projects:[project])
    let report=try ProjectMatch.scan(project:project,in:d,settings:.init(),file:nil)
    let r=try #require(report.rows.first)
    #expect(ProjectMatch.resolve(r,in:d) != nil)
    #expect(!r.quote.contains("�"))
}
