import Foundation
import JavaScriptCore

/// Read-only analysis of the user's selected projects in one unlocked vault.
/// No generated narrative, inferred project name, or project description is evidence.
public enum ProjectDiscovery {
    public struct Topic: Equatable, Sendable {
        public let label: String
        public let projectCount: Int
        public let conversationCount: Int
        public let sources: [ProjectBrief.Citation]
    }

    public struct Result: Equatable, Sendable {
        public let projectCount: Int
        public let conversationCount: Int
        public let knowledge: [Topic]
        public let expertise: [Topic]
    }

    private enum Failure: Error { case unavailable, invalidEvidence }

    private static func script(_ name: String) throws -> String {
        guard let url = CoreResources.url(forResource: name, withExtension: "js") else { throw Failure.unavailable }
        return try String(contentsOf: url, encoding: .utf8)
    }

    // Use the very same fictional projects as the browser demo. Keep them out of the user's vault.
    public static func sample() -> VaultContents {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        guard let context = JSContext(), let source = try? script("ProjectDiscovery"),
              let json = context.evaluateScript(source + "\nJSON.stringify(ProjectDiscovery.sample())")?.toString(),
              let data = try? decoder.decode(VaultContents.self, from: Data(json.utf8)) else {
            return VaultContents()
        }
        return data
    }

    public static func build(in contents: VaultContents, projectIDs: Set<UUID>) throws -> Result {
        try Task.checkCancellation()
        var seen = Set<UUID>()
        let selected = (contents.projects ?? []).filter { projectIDs.contains($0.id) && seen.insert($0.id).inserted }
        var scoped = contents
        scoped.projects = selected
        let assignments = ProjectEvidence.effectiveProjectAssignments(in: scoped)
        let positions = Dictionary(uniqueKeysWithValues: selected.enumerated().map { ($1.id, $0) })
        var contributors = Set<UUID>()
        var threads: [String: Int] = [:]
        for record in scoped.records {
            try Task.checkCancellation()
            guard let ids = assignments[record.id], !ids.isEmpty else { continue }
            contributors.formUnion(ids)
            let key = ProjectEvidence.conversationKey(for: record)
            if threads[key] == nil { threads[key] = threads.count }
        }
        guard contributors.count >= 2, threads.count >= 2 else {
            return Result(projectCount: contributors.count, conversationCount: threads.count,
                          knowledge: [], expertise: [])
        }

        // Give the shared engine only numeric identities. One message is scanned once,
        // including when its conversation was filed under several selected projects.
        let source = try script("ProjectBriefEngine") + "\n" + script("ProjectDiscoveryEngine")
        guard let context = JSContext(),
              let builder = context.evaluateScript(source + "\nProjectDiscoveryEngine.create()"),
              context.exception == nil else { throw Failure.unavailable }
        for (index, record) in scoped.records.enumerated() {
            try Task.checkCancellation()
            guard let ids = assignments[record.id], !ids.isEmpty,
                  let thread = threads[ProjectEvidence.conversationKey(for: record)] else { continue }
            try autoreleasepool {
                var message: [String: Any] = ["role": record.role.lowercased(), "text": record.text]
                if let date = record.timestamp { message["timestamp"] = date.timeIntervalSince1970 * 1000 }
                let arguments: [Any] = [message, index, thread, ids.compactMap { positions[$0] }]
                _ = try ProjectBrief.scan(builder, arguments, large: record.text.utf8.count > 64 * 1024)
            }
        }
        try Task.checkCancellation()
        guard let result = builder.invokeMethod("summary", withArguments: [])?.toDictionary(),
              context.exception == nil else { throw Failure.invalidEvidence }

        // Revalidate every source against the selected projects. Reuse the existing
        // fingerprint/range check for navigation, regardless of which view opened it.
        var digests: [Int: String] = [:]
        func topics(_ name: String, practiceOnly: Bool) throws -> [Topic] {
            guard let groups = result[name] as? [[String: Any]] else { throw Failure.invalidEvidence }
            return try groups.compactMap { group in
                guard let label = group["label"] as? String,
                      let hits = group["sources"] as? [[String: Any]] else { throw Failure.invalidEvidence }
                let sources = try hits.map { item -> ProjectBrief.Citation in
                    try Task.checkCancellation()
                    guard let index = item["index"] as? Int, scoped.records.indices.contains(index),
                          let project = item["project"] as? Int, selected.indices.contains(project)
                    else { throw Failure.invalidEvidence }
                    let record = scoped.records[index]
                    guard assignments[record.id]?.contains(selected[project].id) == true,
                          !practiceOnly || (record.role.lowercased() == "user" && item["kind"] as? String == "practice")
                    else { throw Failure.invalidEvidence }
                    let digest = digests[index] ?? ProjectBrief.fingerprint(record.text)
                    digests[index] = digest
                    return try ProjectBrief.citation(item, record: record, project: selected[project], digest: digest)
                }
                let count = Set(sources.map(\.conversationKey)).count
                let projectCount = Set(sources.map(\.project.id)).count
                guard count >= 2, projectCount >= 2 else { return nil }
                return Topic(label: label, projectCount: projectCount, conversationCount: count, sources: sources)
            }
        }
        return try Result(projectCount: contributors.count, conversationCount: threads.count,
                          knowledge: topics("knowledge", practiceOnly: false), expertise: topics("expertise", practiceOnly: true))
    }
}
