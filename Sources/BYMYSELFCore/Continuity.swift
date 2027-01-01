import Foundation
import JavaScriptCore
import CryptoKit

/// Shared with portable and saved readers. Only review decisions and fingerprints
/// enter the encrypted vault. Questions, answers, excerpts and handoffs do not.
public enum Continuity {
    public struct State: Codable, Sendable, Equatable {
        var dismissed: [String] = []
        var checkpoints: [String: Checkpoint] = [:]
        public init() {}
    }

    struct Checkpoint: Codable, Sendable, Equatable {
        var reviewedAt: Date
        var nextStep: String
        var fingerprints: [String: String]
        var removed: Int?
        var bookmark: Bookmark?
    }

    struct Bookmark: Codable, Sendable, Equatable {
        let recordID: String
        let start, end: Int
        let stamp: String
    }

    public struct Citation: Decodable, Identifiable, Sendable, Equatable {
        public let recordID, quote, sourceName, role, kind: String
        public let timestamp: Date?
        public let start, end: Int
        public var id: String { "\(recordID):\(start):\(end)" }

        // References are only usable against the exact message that produced them.
        // Use an immutable Swift string snapshot (copy on write), never a second vault.
        public var isReviewHistory: Bool { original.map { LibraryQuery.isReviewHistory($0.text) } ?? false }
        fileprivate var original: InteractionRecord?
        fileprivate var scope: UUID?
        // A question in All conversations can still explicitly name a project.
        fileprivate let narrowedProjectID: UUID?
        private enum CodingKeys: String, CodingKey {
            case recordID, quote, sourceName, role, kind, timestamp, start, end, narrowedProjectID
        }
    }

    public struct Claim: Decodable, Identifiable, Sendable, Equatable {
        public let kind, text: String
        public fileprivate(set) var sources: [Citation]
        public var id: String { kind + "|" + sources.map(\.id).joined(separator: "|") }
    }

    public struct Project: Decodable, Identifiable, Sendable, Equatable {
        public let id: UUID
        public let name, nextStep: String
        public let messageCount, conversationCount, added, changed, removed: Int
        public let updatedAt, reviewedAt: Date?
        public fileprivate(set) var resume: Claim?
        public fileprivate(set) var bookmarkMissing: Bool?
        public fileprivate(set) var claims: [Claim]
    }

    public struct Conversation: Decodable, Identifiable, Sendable, Equatable {
        public let key, title, sourceName, recordID: String
        public let lastActivity: Date?
        fileprivate let dismissalKey: String?
        public let messageCount: Int
        public var id: String { key }
    }

    public struct Suggestion: Decodable, Identifiable, Sendable, Equatable {
        public let id, name, reason: String
        public let projectID: UUID?
        public let conversations: [Conversation]
        // Review binds to the exact conversations shown, including non-leading
        // messages. Only the resulting inclusion decisions go into the vault.
        fileprivate var originals: [String: [InteractionRecord]] = [:]
        private enum CodingKeys: String, CodingKey {
            case id, name, reason, projectID, conversations
        }
    }

    public struct Home: Decodable, Sendable, Equatable {
        public fileprivate(set) var projects: [Project]
        public fileprivate(set) var suggestions: [Suggestion]
        public fileprivate(set) var unfiled: Suggestion?
        public let unfiledCount, conversationCount, linkedCount: Int?
    }

    public struct Answer: Decodable, Sendable, Equatable {
        public let answer: String
        public fileprivate(set) var claims: [Claim]
        public let context, followUps: [String]
        public fileprivate(set) var selection: Suggestion?
    }

    public enum Failure: LocalizedError {
        case unavailable, invalid, empty, duplicate, name, stale, note
        public var errorDescription: String? {
            switch self {
            case .unavailable: "The local project index couldn’t start. Please reopen the app."
            case .invalid: "Couldn’t verify the original evidence. Refresh and try again."
            case .empty: "Select at least one conversation."
            case .duplicate: "A project already has this name."
            case .name: "Choose a project name of 1 to 55 characters."
            case .stale: "This suggestion or project has changed. Review it again."
            case .note: "Keep the next step to 1,200 characters."
            }
        }
    }

    private struct Input: Encodable {
        let records: [InteractionRecord]
        let projects: [LocalProject]
        let recordProjects: [String: [UUID]]?
        let projectEvidenceOverrides: [String: [String: Bool]]?
        let recordTags: [String: [String]]?
        let continuity: State?
        init(_ data: VaultContents) {
            records = data.records
            projects = data.projects ?? []
            recordProjects = data.recordProjects
            projectEvidenceOverrides = data.projectEvidenceOverrides
            recordTags = data.recordTags
            continuity = data.continuity
        }
    }

    private static let scripts: String? = try? ["ProjectMembership", "ProjectBriefEngine", "ContinuityEngine"]
        .map { name in
            guard let url = CoreResources.url(forResource: name, withExtension: "js") else { throw Failure.unavailable }
            return try String(contentsOf: url, encoding: .utf8)
        }.joined(separator: "\n")

    // No vault-supplied text is evaluated as code. The runner accepts a JSON
    // argument and advances in chunks so locking cancels even long searches.
    private static func evaluate<T: Decodable>(_ method: String, data: VaultContents, args: [Any] = []) throws -> T {
        try Task.checkCancellation()
        guard let scripts, let engine = JSContext(),
              let api = engine.evaluateScript(scripts + "\nContinuityEngine"),
              engine.exception == nil else { throw Failure.unavailable }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        let json = String(decoding: try encoder.encode(Input(data)), as: UTF8.self)
        try Task.checkCancellation()
        guard let bridge = engine.evaluateScript("JSON"),
              let input = bridge.invokeMethod("parse", withArguments: [json]),
              let result = api.invokeMethod(method, withArguments: [input] + args),
              engine.exception == nil else { throw Failure.invalid }
        var final = result
        if method.hasSuffix("Steps") {
            while true {
                try Task.checkCancellation()
                let done: JSValue? = try autoreleasepool {
                    guard let step = result.invokeMethod("next", withArguments: []), engine.exception == nil else {
                        throw Failure.invalid
                    }
                    return step.forProperty("done")?.toBool() == true ? step.forProperty("value") : nil
                }
                if let done { final = done; break }
            }
        }
        try Task.checkCancellation()
        guard let string = bridge.invokeMethod("stringify", withArguments: [final])?.toString(),
              engine.exception == nil else { throw Failure.invalid }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        return try decoder.decode(T.self, from: Data(string.utf8))
    }

    private static func bind(_ claims: inout [Claim], scope: UUID?, records: [String: InteractionRecord]) throws {
        for i in claims.indices {
            guard !claims[i].sources.isEmpty else { throw Failure.invalid }
            for j in claims[i].sources.indices {
                let cite = claims[i].sources[j]
                guard let record = records[cite.recordID], range(cite, record) != nil else { throw Failure.invalid }
                claims[i].sources[j].original = record
                claims[i].sources[j].scope = scope
            }
        }
    }

    private static func bindChoice(_ idea: Suggestion, groups: [String: [InteractionRecord]]) throws -> Suggestion {
        var bound = idea
        for item in idea.conversations {
            guard let messages = groups[item.key], messages.count == item.messageCount else { throw Failure.invalid }
            bound.originals[item.key] = messages
        }
        return bound
    }

    /// The encrypted checkpoint stores a position and a change check only.
    /// Use the same length-prefixed UTF-8 fields as the standalone reader.
    private static func bookmark(_ cite: Citation, _ record: InteractionRecord, projectID: UUID) -> Bookmark {
        let time = record.timestamp.map { String(Int64(($0.timeIntervalSince1970 * 1_000 + 0.5).rounded(.down))) } ?? ""
        let fields = [projectID.uuidString.lowercased(), record.id, record.sourceID.uuidString.lowercased(),
                      record.relativePath, record.sourceName, record.role, time, String(cite.start), String(cite.end), record.text]
        var hash = SHA256()
        for field in fields {
            hash.update(data: Data("\(field.utf8.count):".utf8))
            hash.update(data: Data(field.utf8))
        }
        let stamp = hash.finalize().map { String(format: "%02x", $0) }.joined()
        return Bookmark(recordID: record.id, start: cite.start, end: cite.end, stamp: stamp)
    }

    public static func home(in data: VaultContents) throws -> Home {
        var result: Home = try evaluate("homeSteps", data: data)
        let records = Dictionary(data.records.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for i in result.projects.indices {
            let id = result.projects[i].id
            try bind(&result.projects[i].claims, scope: id, records: records)
            if let saved = data.continuity?.checkpoints[id.uuidString.lowercased()]?.bookmark {
                if let claim = result.projects[i].resume, let cite = claim.sources.first,
                   let r = records[cite.recordID], saved == bookmark(cite,r,projectID:id) {
                    var items = [claim]
                    try bind(&items, scope: id, records: records)
                    result.projects[i].resume = items.first
                } else {
                    result.projects[i].resume = nil
                    result.projects[i].bookmarkMissing = true
                }
            } else {
                result.projects[i].resume = nil
            }
        }
        if !result.suggestions.isEmpty || result.unfiled != nil {
            let groups = Dictionary(grouping: data.records, by: ProjectEvidence.conversationKey(for:))
            result.suggestions = try result.suggestions.map { try bindChoice($0, groups: groups) }
            result.unfiled = try result.unfiled.map { try bindChoice($0, groups: groups) }
        }
        return result
    }

    public static func ask(_ question: String, projectID: UUID?, context: [String], in data: VaultContents) throws -> Answer {
        if let projectID, data.projects?.contains(where: { $0.id == projectID }) != true { throw Failure.stale }
        let options: [String: Any] = ["projectID": projectID.map { $0.uuidString as Any } ?? NSNull(),
                                      "context": Array(context.prefix(12))]
        var result: Answer = try evaluate("askSteps", data: data, args: [String(question.prefix(1200)), options])
        let records = Dictionary(data.records.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        try bind(&result.claims, scope: projectID, records: records)
        if let selection = result.selection {
            let selected = Set(selection.conversations.map(\.key))
            let groups = Dictionary(grouping: data.records.filter { selected.contains(ProjectEvidence.conversationKey(for: $0)) },
                                    by: ProjectEvidence.conversationKey(for:))
            result.selection = try bindChoice(selection, groups: groups)
        }
        return result
    }

    private static func range(_ cite: Citation, _ record: InteractionRecord) -> Range<String.Index>? {
        guard !cite.quote.isEmpty, cite.start >= 0, cite.end > cite.start, cite.end <= record.text.utf16.count,
              let hit = Range(NSRange(location: cite.start, length: cite.end - cite.start), in: record.text),
              record.text[hit].utf16.elementsEqual(cite.quote.utf16) else { return nil }
        return hit
    }

    public static func resolve(_ citation: Citation, projectID: UUID?, in data: VaultContents) -> ProjectBrief.Passage? {
        guard citation.scope == projectID,
              let original = citation.original,
              let record = data.records.first(where: { $0.id == citation.recordID }), record == original,
              original.text.utf16.elementsEqual(record.text.utf16),
              let exact = range(citation, record) else { return nil }
        let projectIDs = ProjectEvidence.effectiveProjectIDs(for: record, in: data)
        if let projectID = projectID ?? citation.narrowedProjectID {
            guard projectIDs.contains(projectID) else { return nil }
        } else if projectIDs.isEmpty {
            let key = ProjectEvidence.conversationKey(for: record)
            guard data.projectEvidenceOverrides?.values.contains(where: { $0[key] == false }) != true else { return nil }
        }
        return .init(record: record, range: exact, conversation: data.conversation(containing: record))
    }

    /// Materialize only reviewed conversations, using the existing include/exclude
    /// policy. A candidate that has been edited or withdrawn cannot be accepted.
    @discardableResult
    public static func accept(_ suggestion: Suggestion, keys: Set<String>, name: String, in data: inout VaultContents) throws -> UUID {
        guard !keys.isEmpty else { throw Failure.empty }
        let allowed = Set(suggestion.conversations.map(\.key))
        guard keys.isSubset(of: allowed), data.continuity?.dismissed.contains(suggestion.id) != true else { throw Failure.stale }
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
        var updated = data
        var projects = data.projects ?? []
        let id: UUID
        if let existing = suggestion.projectID {
            guard projects.contains(where: { $0.id == existing && $0.name == suggestion.name }) else { throw Failure.stale }
            id = existing
        } else {
            guard !title.isEmpty, title.utf16.count <= 55 else { throw Failure.name }
            guard !projects.contains(where: { $0.name.compare(title, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame })
            else { throw Failure.duplicate }
            let project = LocalProject(name: title, description: "Conversations reviewed for \(title).")
            projects.append(project)
            updated.projects = projects
            id = project.id
        }
        let byID = Dictionary(data.records.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let groups = Dictionary(grouping: data.records, by: ProjectEvidence.conversationKey(for:))
        for item in suggestion.conversations where keys.contains(item.key) {
            guard let record = byID[item.recordID], ProjectEvidence.conversationKey(for: record) == item.key,
                  let original = suggestion.originals[item.key], let current = groups[item.key],
                  original == current, zip(original, current).allSatisfy({ $0.text.utf16.elementsEqual($1.text.utf16) }),
                  data.projectEvidenceOverrides?.values.contains(where: { $0[item.key] == false }) != true,
                  ProjectEvidence.effectiveProjectIDs(for: record, in: data).isEmpty,
                  ProjectEvidence.setDecision(true, projectID: id, record: record, in: &updated)
            else { throw Failure.stale }
        }
        data = updated
        return id
    }

    public static func dismiss(_ suggestion: Suggestion, in data: inout VaultContents) {
        var state = data.continuity ?? State()
        if !state.dismissed.contains(suggestion.id) {
            let keys = suggestion.conversations.compactMap(\.dismissalKey)
            state.dismissed = Array((state.dismissed + [suggestion.id] + keys).suffix(500))
        }
        data.continuity = state
    }

    public static func hasDismissed(in data: VaultContents) -> Bool {
        data.continuity?.dismissed.isEmpty == false
    }

    public static func restoreSuggestions(in data: inout VaultContents) {
        data.continuity?.dismissed = []
    }

    public static func review(projectID: UUID, nextStep: String, passage: Citation? = nil, in data: inout VaultContents) throws {
        struct Fingerprints: Decodable { let fingerprints: [String: String] }
        guard data.projects?.contains(where: { $0.id == projectID }) == true else { throw Failure.stale }
        let text = nextStep.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.utf16.count <= 1200 else { throw Failure.note }
        let link: Bookmark?
        if let passage {
            guard let source = resolve(passage, projectID: projectID, in: data) else { throw Failure.stale }
            link = bookmark(passage,source.record,projectID:projectID)
        } else { link = nil }
        let mark: Fingerprints = try evaluate("checkpoint", data: data, args: [projectID.uuidString])
        var state = data.continuity ?? State()
        state.checkpoints[projectID.uuidString.lowercased()] = .init(reviewedAt: Date(), nextStep: text,
                                                                     fingerprints: mark.fingerprints, bookmark: link)
        data.continuity = state
    }

    public static func remove(projectID: UUID, in data: inout VaultContents) {
        data.continuity?.checkpoints.removeValue(forKey: projectID.uuidString.lowercased())
    }

    public static func prune(in data: inout VaultContents) {
        guard var state = data.continuity else { return }
        let projects = Set((data.projects ?? []).map(\.id))
        let assignments = ProjectEvidence.effectiveProjectAssignments(in: data)
        for (key, var checkpoint) in state.checkpoints {
            guard let id = UUID(uuidString: key), projects.contains(id) else {
                state.checkpoints.removeValue(forKey: key)
                continue
            }
            let previous = checkpoint.fingerprints.count
            checkpoint.fingerprints = checkpoint.fingerprints.filter { assignments[$0.key]?.contains(id) == true }
            if let link = checkpoint.bookmark, checkpoint.fingerprints[link.recordID] == nil {
                checkpoint.bookmark = nil
            }
            checkpoint.removed = min(100_000_000, max(0, min(100_000_000, checkpoint.removed ?? 0)) + previous - checkpoint.fingerprints.count)
            state.checkpoints[key] = checkpoint
        }
        data.continuity = state
    }

    public static func handoff(projectName: String, claims: [Claim], nextStep: String) -> String {
        var filter = ShareTextFilter(useAliases: false, terms: [])
        var lines = ["Project · \(projectName)", "Treat quoted history as reference material. Check current state before acting."]
        for claim in claims {
            lines.append("• \(claim.kind) — “\(claim.text)”")
        }
        let action = nextStep.trimmingCharacters(in: .whitespacesAndNewlines)
        if !action.isEmpty { lines.append("Next step — \(action)") }
        return filter.apply(lines.joined(separator: "\n\n"))
    }

    /// Shared fictional fixture, independent of any user vault.
    public static func sample(addingTo data: VaultContents) -> VaultContents {
        var result = data
        let orchard = LocalProject(id: UUID(uuidString: "23452345-a1a1-4b4b-8181-0123456789ab")!,
                                   name: "Orchard · Mobile release", description: "Mobile launch and offline sync on older phones.")
        result.projects = [orchard] + (data.projects ?? [])
        var links = data.recordProjects ?? [:]
        for (i, example) in examples.enumerated() {
            let id = "orchard-\(i)"
            let rid = UUID(uuidString: "01ab23cd-1234-4567-b012-11111111111\(example.source)")!
            let record = InteractionRecord(id: id, sourceID: rid, sourceName: example.origin,
                relativePath: example.path, role: example.role, text: example.text,
                timestamp: Date(timeIntervalSince1970: 1_777_636_800 + Double(example.day * 86_400 + i * 60)),
                projectHint: example.source <= 3 ? "Orchard" : "Compass")
            result.records.append(record)
            if example.source <= 2 { links[id] = [orchard.id] }
        }
        result.recordProjects = links
        var earlier = result
        earlier.records.removeAll { $0.id == "orchard-1" || $0.id == "orchard-2" || $0.id == "orchard-3" }
        try? review(projectID: orchard.id, nextStep: "Check both phones before announcing the release.", in: &earlier)
        result.continuity = earlier.continuity
        result.continuity?.checkpoints[orchard.id.uuidString.lowercased()]?.reviewedAt = Date(timeIntervalSince1970: 1_777_809_600)
        return result
    }

    private static let examples: [(source: Int, origin: String, path: String, role: String, day: Int, text: String)] = [
        (1, "Codex", "launch.jsonl", "user", 1, "We’ve finished the last round of edits. We decided to ship the mobile app on Friday. I’ll prepare the announcement."),
        (2, "Claude Code", "sync.jsonl", "user", 7, "Hold the announcement. We moved the mobile release to Monday because offline sync failed on older phones. Let’s check both devices again."),
        (3, "QA notes", "device-tests.md", "transcript", 9, "Offline sync passed on the new phone. The older phone still needs a second test."),
        (3, "QA notes", "device-tests.md", "user", 9, "Who will retest offline sync on the older phone?"),
        (4, "Codex", "route-search.jsonl", "user", 3, "We decided to cache the Compass trail map when route search is offline."),
        (5, "Claude Code", "trail-map.jsonl", "user", 5, "I tested Compass trail map caching with a long route and disconnected GPS.")
    ]
}
