import Foundation

public enum ProjectEvidence {
    public static let pageSize = 12

    public enum Origin: String, Codable, Sendable {
        case inferred, included, excluded, unmatched
    }

    public struct Row: Codable, Sendable {
        public let recordIndex: Int
        public let title: String
        public let source: String
        public let preview: String
        public let messageCount: Int
        public let matched: Bool
        public let origin: Origin
        public let reasons: [String]
        public let score: Double?
    }

    public struct Snapshot: Codable, Sendable {
        public let name: String
        public let description: String
        public let totalMatches: Int
        public let totalConversations: Int
        public let filteredCount: Int
        public let page: Int
        public let totalPages: Int
        public let rows: [Row]
    }

    public static func conversationKey(for record: InteractionRecord) -> String {
        let sourceKey = record.sourceID.uuidString.lowercased()
        if record.relativePath.isEmpty { return sourceKey + ":record:" + record.id }
        return sourceKey + ":path:" + record.relativePath
    }

    @discardableResult
    public static func setDecision(
        _ decision: Bool?, projectID: UUID, record: InteractionRecord, in contents: inout VaultContents
    ) -> Bool {
        let key = conversationKey(for: record)
        guard contents.projects?.contains(where: { $0.id == projectID }) == true,
              contents.records.contains(where: { $0.id == record.id && conversationKey(for: $0) == key }) else {
            return false
        }
        let projectKey = projectID.uuidString.lowercased()
        var overrides = contents.projectEvidenceOverrides ?? [:]
        var decisions = overrides[projectKey] ?? [:]
        guard decisions[key] != decision else { return false }
        decisions[key] = decision
        overrides[projectKey] = decisions.isEmpty ? nil : decisions
        contents.projectEvidenceOverrides = overrides.isEmpty ? nil : overrides
        return true
    }

    public static func removeDecisions(forProject projectID: UUID, in contents: inout VaultContents) {
        let overrides = contents.projectEvidenceOverrides?.filter { $0.key != projectID.uuidString.lowercased() }
        contents.projectEvidenceOverrides = overrides?.isEmpty == false ? overrides : nil
    }

    public static func removeDecisions(forSource sourceID: UUID, in contents: inout VaultContents) {
        let prefix = sourceID.uuidString.lowercased() + ":"
        let overrides = contents.projectEvidenceOverrides?.compactMapValues { decisions in
            let remaining = decisions.filter { !$0.key.hasPrefix(prefix) }
            return remaining.isEmpty ? nil : remaining
        }
        contents.projectEvidenceOverrides = overrides?.isEmpty == false ? overrides : nil
    }

    public static func effectiveProjectIDs(
        for record: InteractionRecord, in contents: VaultContents, inferredAssignments: [String: [UUID]]? = nil
    ) -> [UUID] {
        guard let projects = contents.projects, !projects.isEmpty,
              let saved = contents.records.first(where: { $0.id == record.id }) else { return [] }
        let key = conversationKey(for: saved)
        let inferred = inferredAssignments ?? contents.recordProjects ?? [:]
        var matches = Set<UUID>()
        if !inferred.isEmpty {
            for message in contents.conversation(containing: saved) {
                matches.formUnion(inferred[message.id] ?? [])
            }
        }
        return projects.compactMap { project in
            let decision = contents.projectEvidenceOverrides?[project.id.uuidString.lowercased()]?[key]
            return (decision ?? matches.contains(project.id)) ? project.id : nil
        }
    }

    /// Every message shares its conversation's effective project membership.
    public static func effectiveProjectAssignments(
        in contents: VaultContents, inferredAssignments: [String: [UUID]]? = nil
    ) -> [String: [UUID]] {
        let projectIDs = (contents.projects ?? []).map(\.id)
        guard !projectIDs.isEmpty else { return [:] }
        let order = Dictionary(projectIDs.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        let inferred = inferredAssignments ?? contents.recordProjects ?? [:]
        var keys: [String] = []
        keys.reserveCapacity(contents.records.count)
        var matches: [String: Set<UUID>] = [:]
        for record in contents.records {
            let key = conversationKey(for: record)
            keys.append(key)
            let projectIDs = (inferred[record.id] ?? []).filter { order[$0] != nil }
            if !projectIDs.isEmpty { matches[key, default: []].formUnion(projectIDs) }
        }
        for projectID in projectIDs {
            for (key, decision) in contents.projectEvidenceOverrides?[projectID.uuidString.lowercased()] ?? [:] {
                if decision {
                    matches[key, default: []].insert(projectID)
                } else {
                    matches[key]?.remove(projectID)
                }
            }
        }
        let sorted = matches.mapValues { ids in ids.sorted { order[$0, default: 0] < order[$1, default: 0] } }
        var result: [String: [UUID]] = [:]
        for (record, key) in zip(contents.records, keys) {
            if let ids = sorted[key], !ids.isEmpty { result[record.id] = ids }
        }
        return result
    }

    public static func snapshot(
        project: LocalProject, in contents: VaultContents, page: Int,
        showingAll: Bool = false, query: String = "", inferredAssignments: [String: [UUID]]? = nil,
        includeMatchReasons: Bool = true
    ) -> Snapshot {
        let inferred = inferredAssignments ?? contents.recordProjects ?? [:]
        let decisions = contents.projectEvidenceOverrides?[project.id.uuidString.lowercased()] ?? [:]
        let query = String(query.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
        var groups: [Group] = []
        var positions: [String: Int] = [:]
        for (index, record) in contents.records.enumerated() {
            let key = conversationKey(for: record)
            let groupIndex = positions[key] ?? groups.count
            if groupIndex == groups.count {
                positions[key] = groupIndex
                groups.append(Group(firstIndex: index, decision: decisions[key], matchesQuery: query.isEmpty))
            }
            groups[groupIndex].count += 1
            if groups[groupIndex].userIndex == nil, record.role.lowercased() == "user" {
                groups[groupIndex].userIndex = index
            }
            if groups[groupIndex].inferredIndex == nil, inferred[record.id]?.contains(project.id) == true {
                groups[groupIndex].inferredIndex = index
            }
            if !groups[groupIndex].matchesQuery {
                let options: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]
                groups[groupIndex].matchesQuery = fileName(for: record)?.range(of: query, options: options) != nil
                    || record.sourceName.range(of: query, options: options) != nil
                    || record.text.range(of: query, options: options) != nil
            }
        }
        let totalMatches = groups.reduce(0) { $0 + ($1.matched ? 1 : 0) }
        let filtered = groups.filter { $0.matchesQuery && (showingAll || $0.matched) }
        let totalPages = max(1, (filtered.count + pageSize - 1) / pageSize)
        let selectedPage = min(max(0, page), totalPages - 1)
        let pageStart = selectedPage * pageSize
        let tagger = includeMatchReasons ? LocalTagger(projects: [project]) : nil
        let rows = filtered[pageStart..<min(pageStart + pageSize, filtered.count)].map { group in
            let origin = group.origin
            let recordIndex = (origin == .inferred ? group.inferredIndex : nil) ?? group.userIndex ?? group.firstIndex
            let record = contents.records[recordIndex]
            let reason = origin == .inferred ? tagger?.projectEvidenceReason(for: record.text) : nil
            return Row(
                recordIndex: recordIndex, title: conversationTitle(for: record), source: sourceTitle(for: record),
                preview: preview(record.text), messageCount: group.count, matched: group.matched, origin: origin,
                reasons: reason?.terms ?? [], score: reason?.score
            )
        }
        return Snapshot(
            name: project.name, description: project.description, totalMatches: totalMatches,
            totalConversations: groups.count, filteredCount: filtered.count, page: selectedPage,
            totalPages: totalPages, rows: rows
        )
    }

    static func conversationTitle(for record: InteractionRecord) -> String {
        if let filename = fileName(for: record) { return clipped(filename, limit: 96) }
        let source = sourceTitle(for: record)
        return source.isEmpty ? "Saved conversation" : source
    }

    private static func fileName(for record: InteractionRecord) -> String? {
        let filename = record.relativePath.split { $0 == "/" || $0 == "\\" }.last?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return filename.flatMap { $0.isEmpty ? nil : $0 }
    }

    private static func sourceTitle(for record: InteractionRecord) -> String {
        clipped(record.sourceName.trimmingCharacters(in: .whitespacesAndNewlines), limit: 96)
    }

    private static func clipped(_ text: String, limit: Int) -> String {
        let prefix = text.prefix(limit + 1)
        return prefix.count <= limit ? String(prefix) : String(prefix.prefix(limit)) + "…"
    }

    private static func preview(_ text: String) -> String {
        let limit = 280
        var result = ""
        var count = 0
        var pendingSpace = false
        for character in text {
            if character.isWhitespace {
                pendingSpace = count > 0
                continue
            }
            if pendingSpace, count < limit {
                result.append(" ")
                count += 1
            }
            if count == limit { return result + "…" }
            result.append(character)
            count += 1
            pendingSpace = false
        }
        return result
    }

    private struct Group {
        let firstIndex: Int
        let decision: Bool?
        var matchesQuery: Bool
        var count = 0
        var userIndex: Int?
        var inferredIndex: Int?

        var matched: Bool { decision ?? (inferredIndex != nil) }

        var origin: Origin {
            switch decision {
            case true?: .included
            case false?: .excluded
            case nil: inferredIndex == nil ? .unmatched : .inferred
            }
        }
    }
}
