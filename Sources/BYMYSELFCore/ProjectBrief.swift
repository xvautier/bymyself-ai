import CryptoKit
import Foundation
import JavaScriptCore

/// A brief lives only in the unlocked session. Each entry is an exact excerpt, never a generated claim.
public enum ProjectBrief {
    public struct Citation: Identifiable, Equatable, Sendable {
        public var id: String { "\(recordID):\(offset)" }
        public let recordID: String
        public let sourceID: UUID
        public let sourceName: String
        public let role: String
        public let timestamp: Date?
        public let kind: String
        public let quote: String
        public let isReviewHistory: Bool

        public let project: LocalProject
        public let conversationKey: String
        fileprivate let digest: String
        fileprivate let offset: Int
    }

    public struct Passage: Sendable {
        public let record: InteractionRecord
        public let range: Range<String.Index>
        public let conversation: [InteractionRecord]
    }

    public struct Group: Sendable, Equatable {
        public let decision: String
        public let count: Int
        public let sources: [Citation]
    }

    public struct Stats: Sendable, Equatable {
        public let first: Bool
        public fileprivate(set) var added = 0
        public fileprivate(set) var changed = 0
        public fileprivate(set) var reused = 0
        public fileprivate(set) var removed = 0
    }

    public struct Result: Sendable {
        public let highlights: [Group]
        public let timeline: [Group]
        public let omitted: Int
        public let stats: Stats
        fileprivate let project: LocalProject
        fileprivate let cache: Cache
    }

    // These compact tuples are shared with the offline reader. Never cache message text,
    // normalized comparison keys or file names. All ranges are in original UTF-16 units.
    fileprivate struct Span: Sendable, Codable, Equatable {
        let start: Int
        let end: Int
        let kind: String
        let score: Int
        let decision: String

        var tuple: [Any] { [start, end, kind, score, decision] }

        init(_ tuple: [Any]) throws {
            guard tuple.count == 5, let start = tuple[0] as? Int, let end = tuple[1] as? Int,
                  let kind = tuple[2] as? String, let score = tuple[3] as? Int, let decision = tuple[4] as? String
            else { throw Failure.invalidResult }
            self.start = start
            self.end = end
            self.kind = kind
            self.score = score
            self.decision = decision
        }

        init(from decoder: Decoder) throws {
            var values = try decoder.unkeyedContainer()
            start = try values.decode(Int.self)
            end = try values.decode(Int.self)
            kind = try values.decode(String.self)
            score = try values.decode(Int.self)
            decision = try values.decode(String.self)
            guard values.isAtEnd else { throw Failure.invalidResult }
        }

        func encode(to encoder: Encoder) throws {
            var values = encoder.unkeyedContainer()
            try values.encode(start)
            try values.encode(end)
            try values.encode(kind)
            try values.encode(score)
            try values.encode(decision)
        }
    }

    fileprivate struct Entry: Sendable, Codable, Equatable {
        let digest: String
        let role: String
        let spans: [Span]
    }

    public struct Cache: Sendable, Codable, Equatable {
        fileprivate static let current = 4
        fileprivate var version = current
        fileprivate let profile: String
        fileprivate var removed = 0
        fileprivate var entries: [String: Entry] = [:]

        fileprivate init(profile: String) { self.profile = profile }

        // An obsolete or unreadable optional index must not make the owner vault unreadable.
        public init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            version = (try? fields.decode(Int.self, forKey: .version)) ?? 0
            profile = (try? fields.decode(String.self, forKey: .profile)) ?? ""
            removed = (try? fields.decode(Int.self, forKey: .removed)) ?? 0
            if version == Self.current, (0...100_000).contains(removed),
               let saved = try? fields.decode([String: Entry].self, forKey: .entries), saved.count <= 100_000 {
                entries = saved
            } else {
                version = 0
            }
        }
    }

    private enum Failure: Error { case unavailable, invalidResult }

    private static let hex = Array("0123456789abcdef".utf8)
    static func fingerprint(_ text: String) -> String {
        var bytes = [UInt8]()
        bytes.reserveCapacity(64)
        for byte in SHA256.hash(data: Data(text.utf8)) {
            bytes.append(hex[Int(byte >> 4)])
            bytes.append(hex[Int(byte & 15)])
        }
        return String(decoding: bytes, as: UTF8.self)
    }

    public static func generate(project: LocalProject, in contents: VaultContents) throws -> [Citation] {
        try build(project: project, in: contents).highlights.compactMap { $0.sources.first }
    }

    /// Build off the main thread. Only trusted bundled source is evaluated. Messages cross
    /// the bridge as data. A cancelled pass never commits an incomplete index.
    public static func build(project: LocalProject, in contents: VaultContents) throws -> Result {
        try Task.checkCancellation()
        let profile = fingerprint(project.name + "\u{0}" + project.description)
        var cache = Cache(profile: profile)
        let saved = contents.projectBriefCache?[project.id.uuidString.lowercased()]
        let previous = saved?.version == Cache.current ? saved : nil
        var stats = Stats(first: previous == nil)
        guard contents.projects?.contains(project) == true else {
            return Result(highlights: [], timeline: [], omitted: 0, stats: stats, project: project, cache: cache)
        }
        guard let url = CoreResources.url(forResource: "ProjectBriefEngine", withExtension: "js"),
              let context = JSContext() else { throw Failure.unavailable }
        let engine = try String(contentsOf: url, encoding: .utf8)
        let metadata = ["name": project.name, "description": project.description]
        guard let factory = context.evaluateScript(engine + "\nProjectBriefEngine"),
              let builder = factory.invokeMethod("create", withArguments: [metadata]),
              context.exception == nil else { throw Failure.unavailable }

        let assignments = ProjectEvidence.effectiveProjectAssignments(in: contents)
        var threads: [String: Int] = [:]
        for (index, record) in contents.records.enumerated() {
            try Task.checkCancellation()
            guard assignments[record.id]?.contains(project.id) == true else { continue }
            let key = ProjectEvidence.conversationKey(for: record)
            let ordinal = threads[key] ?? threads.count
            threads[key] = ordinal
            try autoreleasepool {
                let role = record.role.lowercased()
                let digest = fingerprint(record.text)
                var message: [String: Any] = ["text": record.text, "role": role]
                if let date = record.timestamp { message["timestamp"] = date.timeIntervalSince1970 * 1000 }
                let arguments: [Any] = [message, index, ordinal]
                let old = previous?.entries[record.id]
                let large = record.text.utf8.count > 64 * 1024
                if previous?.profile == profile, let old, old.digest == digest, old.role == role,
                   try scan(builder, arguments + [old.spans.map(\.tuple)], large: large, replay: true).toBool() {
                    stats.reused += 1
                    cache.entries[record.id] = old
                } else {
                    if old == nil { stats.added += 1 } else { stats.changed += 1 }
                    let value = try scan(builder, arguments, large: large)
                    guard let tuples = value.toArray() as? [[Any]] else { throw Failure.invalidResult }
                    cache.entries[record.id] = Entry(digest: digest, role: role, spans: try tuples.map(Span.init))
                }
                guard context.exception == nil else { throw Failure.invalidResult }
            }
        }
        try Task.checkCancellation()
        if let previous {
            stats.removed = previous.removed + previous.entries.keys.filter { cache.entries[$0] == nil }.count
        }
        guard let summary = builder.invokeMethod("summary", withArguments: [])?.toDictionary(),
              let highlights = summary["highlights"] as? [[String: Any]],
              let timeline = summary["timeline"] as? [[String: Any]],
              let omitted = summary["omitted"] as? Int, context.exception == nil
        else { throw Failure.invalidResult }

        func bind(_ item: [String: Any]) throws -> Citation {
            try Task.checkCancellation()
            guard let index = item["index"] as? Int, contents.records.indices.contains(index) else {
                throw Failure.invalidResult
            }
            let record = contents.records[index]
            guard let entry = cache.entries[record.id] else { throw Failure.invalidResult }
            return try citation(item, record: record, project: project, digest: entry.digest)
        }
        func group(_ item: [String: Any]) throws -> Group {
            guard let decision = item["decision"] as? String, let count = item["count"] as? Int,
                  let sources = item["sources"] as? [[String: Any]], !sources.isEmpty, sources.count <= count
            else { throw Failure.invalidResult }
            return try Group(decision: decision, count: count, sources: sources.map(bind))
        }
        return try Result(highlights: highlights.map(group), timeline: timeline.map(group), omitted: omitted,
                          stats: stats, project: project, cache: cache)
    }

    // Both local scanners use the same generator protocol for cancellation within long inputs.
    static func scan(_ builder: JSValue, _ arguments: [Any], large: Bool, replay: Bool = false) throws -> JSValue {
        let result: JSValue?
        if large {
            guard let steps = builder.invokeMethod(replay ? "replaySteps" : "scan", withArguments: arguments)
            else { throw Failure.invalidResult }
            while true {
                try Task.checkCancellation()
                guard let next = steps.invokeMethod("next", withArguments: []),
                      builder.context.exception == nil, let done = next.forProperty("done") else {
                    throw Failure.invalidResult
                }
                if done.toBool() {
                    result = next.forProperty("value")
                    break
                }
            }
        } else {
            result = builder.invokeMethod(replay ? "replay" : "add", withArguments: arguments)
        }
        guard let result, builder.context.exception == nil else { throw Failure.invalidResult }
        return result
    }

    static func citation(
        _ item: [String: Any], record: InteractionRecord, project: LocalProject, digest: String
    ) throws -> Citation {
        guard let start = item["start"] as? Int, let end = item["end"] as? Int,
              let kind = item["kind"] as? String, start >= 0, end > start, end <= record.text.utf16.count,
              let range = Range(NSRange(location: start, length: end - start), in: record.text)
        else { throw Failure.invalidResult }
        return Citation(
            recordID: record.id, sourceID: record.sourceID, sourceName: record.sourceName,
            role: record.role, timestamp: record.timestamp, kind: kind, quote: String(record.text[range]),
            isReviewHistory: LibraryQuery.isReviewHistory(record.text),
            project: project, conversationKey: ProjectEvidence.conversationKey(for: record),
            digest: digest, offset: start
        )
    }

    /// Imports can refresh a message under the same ID. Reject stale references even if the
    /// quoted words still occur somewhere in the new message. Never search for a substitute.
    public static func resolve(_ citation: Citation, in contents: VaultContents) -> Passage? {
        guard contents.projects?.contains(citation.project) == true,
              let record = contents.records.first(where: { $0.id == citation.recordID }),
              record.sourceID == citation.sourceID, record.sourceName == citation.sourceName,
              record.role == citation.role, record.timestamp == citation.timestamp,
              ProjectEvidence.conversationKey(for: record) == citation.conversationKey,
              ProjectEvidence.effectiveProjectIDs(for: record, in: contents).contains(citation.project.id),
              fingerprint(record.text) == citation.digest,
              let range = Range(NSRange(location: citation.offset, length: citation.quote.utf16.count), in: record.text),
              record.text[range].utf8.elementsEqual(citation.quote.utf8) else { return nil }
        let conversation = contents.records.filter { ProjectEvidence.conversationKey(for: $0) == citation.conversationKey }
        return Passage(record: record, range: range, conversation: conversation)
    }
}

public extension VaultContents {
    /// The index is derived data. Prefer the just-built project when near the memory budget.
    @discardableResult
    mutating func rememberBrief(_ result: ProjectBrief.Result, project: LocalProject) -> Bool {
        guard project == result.project, projects?.contains(project) == true else { return false }
        let id = project.id.uuidString.lowercased()
        if projectBriefCache?[id] == result.cache { return false }
        var retained: [String: ProjectBrief.Cache] = [:]
        var entries = 100_000, spans = 200_000
        func include(_ key: String, _ cache: ProjectBrief.Cache) {
            guard cache.version == ProjectBrief.Cache.current, cache.entries.count <= entries else { return }
            let size = cache.entries.values.reduce(0) { $0 + $1.spans.count }
            guard size <= spans else { return }
            entries -= cache.entries.count
            spans -= size
            retained[key] = cache
        }
        include(id, result.cache)
        for (key, cache) in projectBriefCache ?? [:] where key != id { include(key, cache) }
        projectBriefCache = retained.isEmpty ? nil : retained
        return true
    }

    /// Remove evidence metadata before saving a deletion or exclusion. A count lets the
    /// next build report removals without preserving the removed record IDs.
    internal mutating func pruneBriefCache() {
        guard let caches = projectBriefCache else { return }
        let assignments = ProjectEvidence.effectiveProjectAssignments(in: self)
        var retained: [String: ProjectBrief.Cache] = [:]
        for project in projects ?? [] {
            let id = project.id.uuidString.lowercased()
            guard var cache = caches[id], cache.version == ProjectBrief.Cache.current else { continue }
            let before = cache.entries.count
            cache.entries = cache.entries.filter { assignments[$0.key]?.contains(project.id) == true }
            cache.removed += before - cache.entries.count
            retained[id] = cache
        }
        projectBriefCache = retained.isEmpty ? nil : retained
    }
}
