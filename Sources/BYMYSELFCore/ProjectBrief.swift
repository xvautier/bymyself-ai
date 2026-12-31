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

        fileprivate let project: LocalProject
        public let conversationKey: String
        fileprivate let digest: SHA256Digest
        fileprivate let offset: Int
    }

    public struct Passage: Sendable {
        public let record: InteractionRecord
        public let range: Range<String.Index>
        public let conversation: [InteractionRecord]
    }

    private enum Failure: Error { case unavailable, invalidResult }

    /// Run the same bundled ranking code as the portable app. Only trusted source is evaluated.
    /// Messages cross the bridge as data, one at a time, with no filesystem or network bindings.
    public static func generate(project: LocalProject, in contents: VaultContents) throws -> [Citation] {
        try Task.checkCancellation()
        guard contents.projects?.contains(project) == true else { return [] }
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
                var message: [String: Any] = ["text": record.text, "role": record.role.lowercased()]
                if let date = record.timestamp { message["timestamp"] = date.timeIntervalSince1970 * 1000 }
                let arguments: [Any] = [message, index, ordinal]
                if record.text.utf8.count > 64 * 1024 {
                    guard let steps = builder.invokeMethod("scan", withArguments: arguments)
                    else { throw Failure.invalidResult }
                    while true {
                        try Task.checkCancellation()
                        guard let next = steps.invokeMethod("next", withArguments: []),
                              context.exception == nil, let done = next.forProperty("done") else {
                            throw Failure.invalidResult
                        }
                        if done.toBool() { break }
                    }
                } else {
                    builder.invokeMethod("add", withArguments: arguments)
                    guard context.exception == nil else { throw Failure.invalidResult }
                }
            }
        }
        try Task.checkCancellation()
        guard let results = builder.invokeMethod("finish", withArguments: [])?.toArray() as? [[String: Any]],
              context.exception == nil else { throw Failure.invalidResult }

        var digests: [Int: SHA256Digest] = [:]
        return try results.map { item in
            try Task.checkCancellation()
            guard let index = item["index"] as? Int, contents.records.indices.contains(index),
                  let start = item["start"] as? Int, let end = item["end"] as? Int,
                  let kind = item["kind"] as? String else { throw Failure.invalidResult }
            let record = contents.records[index]
            guard assignments[record.id]?.contains(project.id) == true,
                  start >= 0, end > start, end <= record.text.utf16.count,
                  let range = Range(NSRange(location: start, length: end - start), in: record.text)
            else { throw Failure.invalidResult }
            let digest = digests[index] ?? SHA256.hash(data: Data(record.text.utf8))
            digests[index] = digest
            return Citation(
                recordID: record.id, sourceID: record.sourceID, sourceName: record.sourceName,
                role: record.role, timestamp: record.timestamp, kind: kind, quote: String(record.text[range]),
                project: project, conversationKey: ProjectEvidence.conversationKey(for: record),
                digest: digest, offset: start
            )
        }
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
              SHA256.hash(data: Data(record.text.utf8)) == citation.digest,
              let range = Range(NSRange(location: citation.offset, length: citation.quote.utf16.count), in: record.text),
              record.text[range].utf8.elementsEqual(citation.quote.utf8) else { return nil }
        let conversation = contents.records.filter { ProjectEvidence.conversationKey(for: $0) == citation.conversationKey }
        return Passage(record: record, range: range, conversation: conversation)
    }
}
