import Foundation
import CryptoKit
import JavaScriptCore

/// The JS engine selects exact passages. Qwen only classifies these inputs
/// and never invents links or writes to the vault. A review binds to one
/// immutable snapshot, including the feedback that supplied its examples.
public enum ProjectMatch {
    public struct Settings: Codable, Equatable, Sendable {
        public var mode: String
        public var keywords: String
        public var exclusions: String
        public var broad: Bool
        public init(mode: String = "assisted", keywords: String = "", exclusions: String = "", broad: Bool = false) {
            self.mode = mode
            self.keywords = keywords
            self.exclusions = exclusions
            self.broad = broad
        }
    }

    fileprivate struct Receipt: Codable, Equatable, Sendable {
        let stamp, verdict: String
        let truncated: Bool
    }
    public struct State: Codable, Equatable, Sendable {
        fileprivate let settings: Settings
        fileprivate var receipts: [String:Receipt]
    }

    public struct Row: Identifiable, Decodable, Sendable {
        public let key, name, reason, verdict, recordID, quote: String
        public let score, messageCount, start, end: Int
        public let strong: Bool
        public var id: String { key }
        fileprivate var original: InteractionRecord?
        private enum CodingKeys: String,CodingKey {
            case key, name, reason, verdict, recordID, quote, score, messageCount, start, end, strong
        }
    }
    public struct Report: Sendable {
        public let rows: [Row]
        public let conversations, messages, skipped, reused, modelCalls: Int
        fileprivate let project: LocalProject
        fileprivate let saved: State
        fileprivate let previous: State?
        fileprivate let snapshot: Input
    }
    public enum Failure: LocalizedError {
        case stale, invalid, unavailable, missingModel
        public var errorDescription: String? {
            switch self {
            case .stale: "The project or its conversations changed. Scan again before saving."
            case .invalid: "Check the project name, matching mode and terms. Each term field allows up to 800 characters."
            case .unavailable: "Project matching could not verify the local results. No changes were made."
            case .missingModel: "Automatic matching requires a local model."
            }
        }
    }
    fileprivate struct Input: Encodable, Sendable {
        let records: [InteractionRecord]
        let projects: [LocalProject]
        let recordProjects: [String:[UUID]]?
        let projectEvidenceOverrides: [String:[String:Bool]]?
        init(_ data: VaultContents) {
            records=data.records
            projects=data.projects ?? []
            recordProjects=data.recordProjects
            projectEvidenceOverrides=data.projectEvidenceOverrides
        }
    }
    private struct Candidate: Decodable { let key, body: String }
    private struct Plan: Decodable {
        let profile: String
        let candidates: [Candidate]
        let conversations, messages, skipped: Int
    }

    public static func settings(for project:LocalProject, in data:VaultContents) -> Settings {
        data.projectMatching?[project.id.uuidString.lowercased()]?.settings ?? Settings()
    }

    private static let scripts: String? = try? ["ProjectMembership","ProjectBriefEngine","ProjectMatch"].map { name in
        guard let url=CoreResources.url(forResource:name, withExtension:"js") else { throw Failure.unavailable }
        return try String(contentsOf:url,encoding:.utf8)
    }.joined(separator:"\n")

    public static func scan(project: LocalProject, in data: VaultContents, settings: Settings,
                            file: URL?, force: Bool = false,
                            progress: @Sendable (Int,Int) -> Void = {_,_ in},
                            activity: @escaping @Sendable (Int,ProjectNarrative.Activity) -> Void = {_,_ in}) throws -> Report {
        try Task.checkCancellation()
        guard ["manual","assisted","automatic"].contains(settings.mode),
              settings.keywords.utf16.count<=800, settings.exclusions.utf16.count<=800,
              !project.name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { throw Failure.invalid }
        let useModel=file != nil && settings.mode != "manual"
        guard settings.mode != "automatic" || useModel else { throw Failure.missingModel }
        let snapshot=Input(data)
        let previous=data.projectMatching?[project.id.uuidString.lowercased()]
        guard let context=JSContext(), let scripts,
              let engine=context.evaluateScript(scripts+"\nProjectMatch"), context.exception==nil,
              let json=context.evaluateScript("JSON") else { throw Failure.unavailable }
        let encoder=JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        func encode(_ value:some Encodable) throws -> JSValue {
            let payload=String(decoding:try encoder.encode(value),as:UTF8.self)
            guard let result=json.invokeMethod("parse",withArguments:[payload]),context.exception==nil else {throw Failure.invalid}
            return result
        }
        func decode<T: Decodable>(_ value: JSValue) throws -> T {
            guard let string=json.invokeMethod("stringify",withArguments:[value])?.toString(),context.exception==nil
            else {throw Failure.unavailable}
            return try JSONDecoder().decode(T.self,from:Data(string.utf8))
        }
        let input=try encode(snapshot), config=try encode(settings)
        guard let generator=engine.invokeMethod("prepare",withArguments:[input,try encode(project),config,useModel]),
              context.exception==nil else {throw Failure.invalid}
        var value:JSValue?
        repeat {
            try Task.checkCancellation()
            value = try autoreleasepool {
                guard let step=generator.invokeMethod("next",withArguments:[]),context.exception==nil else {throw Failure.unavailable}
                if step.forProperty("done")?.toBool()==true {return step.forProperty("value")}
                if let pair=step.forProperty("value"),pair.isArray,let numbers=pair.toArray() as? [Int], numbers.count==2 {
                    progress(numbers[0],numbers[1])
                }
                return nil
            }
        } while value==nil
        guard let raw=value else {throw Failure.unavailable}
        let plan:Plan=try decode(raw)
        var receipts:[String:Receipt]=[:]
        var calls=0, reused=0
        if useModel, let file, !plan.candidates.isEmpty {
            var session:ProjectNarrative.Classifier?
            progress(0,plan.candidates.count)
            for (i,candidate) in plan.candidates.enumerated() {
                try Task.checkCancellation()
                let stamp:String = try autoreleasepool {
                    guard let key=engine.invokeMethod("signature",withArguments:[input,raw,i,config])?.toString(),
                          context.exception==nil else {throw Failure.unavailable}
                    return SHA256.hash(data:Data(key.utf8)).map {String(format:"%02x",$0)}.joined()
                }
                if !force, let old=previous?.receipts[candidate.key], old.stamp==stamp,
                   ["Related","Unrelated","Unsure"].contains(old.verdict) {
                    receipts[candidate.key]=old
                    reused+=1
                } else {
                    if session==nil { session=try ProjectNarrative.Classifier(file:file,projectProfile:plan.profile) }
                    calls+=1
                    let number=calls
                    guard let result=try session?.classify(candidate.body,activity:{ activity(number,$0) }),
                          !result.skipped,!result.invalidOutput,let label=result.tags.first,
                          let verdict=["Yes":"Related","No":"Unrelated","Maybe":"Unsure"][label]
                    else {throw Failure.unavailable}
                    receipts[candidate.key]=Receipt(stamp:stamp,verdict:verdict,truncated:result.truncated)
                }
                progress(i+1,plan.candidates.count)
            }
        }
        try Task.checkCancellation()
        guard let results=engine.invokeMethod("finish",withArguments:[raw,try encode(receipts)]),context.exception==nil
        else { throw Failure.unavailable }
        var rows:[Row]=try decode(results)
        let indexed=Dictionary(data.records.map{($0.id,$0)},uniquingKeysWith:{a,_ in a})
        guard indexed.count==data.records.count else {throw Failure.stale}
        for index in rows.indices {
            guard let record=indexed[rows[index].recordID], range(rows[index],record:record) != nil else {throw Failure.stale}
            rows[index].original=record
        }
        try Task.checkCancellation()
        return Report(rows:rows,conversations:plan.conversations,messages:plan.messages,skipped:plan.skipped,
                      reused:reused,modelCalls:calls,project:project,saved:State(settings:settings,receipts:receipts),
                      previous:previous,snapshot:snapshot)
    }

    private static func range(_ row:Row,record:InteractionRecord) -> Range<String.Index>? {
        guard row.key==ProjectEvidence.conversationKey(for:record),row.start>=0,row.end>row.start,
              row.end<=record.text.utf16.count,
              let range=Range(NSRange(location:row.start,length:row.end-row.start),in:record.text),
              record.text[range].utf16.elementsEqual(row.quote.utf16) else {return nil}
        return range
    }

    public static func resolve(_ row:Row,in data:VaultContents) -> ProjectBrief.Passage? {
        guard let original=row.original,let record=data.records.first(where:{$0.id==row.recordID}),
              record==original, record.text.utf8.elementsEqual(original.text.utf8),
              let span=range(row,record:record) else {return nil}
        return ProjectBrief.Passage(record:record,range:span,conversation:data.conversation(containing:record))
    }

    public static func apply(_ report:Report,include:Set<String>,exclude:Set<String>,in data:inout VaultContents) throws {
        try Task.checkCancellation()
        let project=report.project, id=project.id.uuidString.lowercased(), old=report.snapshot
        guard include.isDisjoint(with:exclude), data.projects?.contains(project)==true,
              old.projects==data.projects, old.recordProjects==data.recordProjects,
              old.projectEvidenceOverrides==data.projectEvidenceOverrides,report.previous==data.projectMatching?[id],
              old.records.count==data.records.count,
              zip(old.records,data.records).allSatisfy({a,b in a==b && a.text.utf8.elementsEqual(b.text.utf8)})
        else { throw Failure.stale }
        let choices=include.union(exclude)
        var overrides=data.projectEvidenceOverrides ?? [:], decisions=overrides[id] ?? [:]
        let automatic=report.saved.settings.mode=="automatic"
        var updated=0
        for row in report.rows where choices.contains(row.key) {
            guard decisions[row.key]==nil, !automatic || (row.strong && row.verdict=="Related" && include.contains(row.key))
            else {throw Failure.stale}
            decisions[row.key]=include.contains(row.key)
            updated+=1
        }
        guard updated==choices.count else {throw Failure.stale}
        try Task.checkCancellation()
        overrides[id]=decisions
        data.projectEvidenceOverrides=overrides
        if data.projectMatching==nil {data.projectMatching=[:]}
        data.projectMatching?[id]=report.saved
        prune(in:&data)
    }

    public static func prune(in data:inout VaultContents) {
        guard let profiles=data.projectMatching else {return}
        let valid=Set((data.projects ?? []).map{$0.id.uuidString.lowercased()})
        let keys=Set(data.records.map(ProjectEvidence.conversationKey))
        let kept=profiles.filter{valid.contains($0.key)}.mapValues { old in
            var copy=old
            copy.receipts=old.receipts.filter{keys.contains($0.key)}
            return copy
        }
        data.projectMatching=kept.isEmpty ? nil : kept
    }
}
