import Foundation

/// Search terms are always literal. Only leading, recognized selectors are
/// parsed. A quoted phrase searches the original message, never its metadata.
public struct LibraryQuery: Equatable, Sendable {
    public enum Role: String, CaseIterable, Sendable {
        case any, user, assistant, transcript

        fileprivate func includes(_ value: String) -> Bool {
            self == .any || rawValue == value.lowercased()
        }
    }

    public enum Topic: Hashable, Sendable {
        case any, unclassified, unevaluated, named(String)

        public var label: String {
            switch self {
            case .any: "Any topic"
            case .unclassified: "Unclassified"
            case .unevaluated: "Not evaluated"
            case .named(let name): name
            }
        }

        fileprivate func includes(_ labels: [String]?) -> Bool {
            switch self {
            case .any: true
            case .unclassified: labels?.isEmpty == true
            case .unevaluated: labels == nil
            case .named(let name): labels?.contains { $0.caseInsensitiveCompare(name) == .orderedSame } == true
            }
        }

        fileprivate static func parse(_ token: String) -> Topic? {
            switch token {
            case "any": .any
            case "unclassified": .unclassified
            case "unevaluated", "not-evaluated": .unevaluated
            default: LocalTagger.availableTags.first { $0.lowercased() == token }.map { .named($0) }
            }
        }
    }

    public enum Scope: Sendable { case allFields, messages }

    public enum History: String, CaseIterable, Sendable {
        case any, hide, only

        public var label: String {
            switch self {
            case .any: "All records"
            case .hide: "Hide review histories"
            case .only: "Review histories only"
            }
        }

        fileprivate func includes(_ isReview: Bool) -> Bool {
            self == .any || (self == .only) == isReview
        }
    }

    // Keep in sync with ProjectBriefEngine.isReview. Inspect only the first
    // 1,024 UTF-16 units unless a Codex header needs a later root marker.
    // ECMAScript trimStart includes BOM and its word boundaries are ASCII.
    private static let headingSpace = #"\A[\p{Zs}\t-\r\u2028\u2029\uFEFF]*"#
    private static let rootHeading = try! NSRegularExpression(
        pattern: headingSpace + #">>> ROOT CONVERSATION START[ \t]*(?:[\r\n]|\z)"#, options: .caseInsensitive)
    private static let reviewHeading = try! NSRegularExpression(
        pattern: headingSpace + #"The following is the Codex agent (?:conversation )?history(?![a-z0-9_])"#,
        options: .caseInsensitive)
    private static let assessment = try! NSRegularExpression(
        pattern: #"(?<![a-z0-9_])history added since your last approval assessment(?![a-z0-9_])"#,
        options: .caseInsensitive)
    // Earlier exports omitted the root marker. Require the stock preamble
    // and a separate transcript delimiter to avoid hiding casual mentions.
    private static let legacyReview = try! NSRegularExpression(
        pattern: headingSpace + #"(?=[^\r\n]*\bas evidence\b)(?=[^\r\n]*\binstructions\b)"#,
        options: .caseInsensitive)
    private static let legacyDelimiter = try! NSRegularExpression(pattern: #"[\r\n]>>>"#)
    private static let rootLine = try! NSRegularExpression(
        pattern: #"(?:\A|[\r\n\u2028\u2029])>>> ROOT CONVERSATION START[ \t]*(?=[\r\n\u2028\u2029]|\z)"#,
        options: .caseInsensitive)

    public static func isReviewHistory(_ text: String) -> Bool {
        if let first = text.utf8.first, first > 32, first < 128,
           first != 62, first != 84, first != 116 { return false } // Only >, T, t or whitespace can start a header.
        let head = String(decoding: text.utf16.prefix(1_024), as: UTF16.self)
        let range = NSRange(location: 0, length: head.utf16.count)
        if rootHeading.firstMatch(in: head, range: range) != nil { return true }
        guard reviewHeading.firstMatch(in: head, range: range) != nil else { return false }
        return assessment.firstMatch(in: head, range: range) != nil ||
            (legacyReview.firstMatch(in: head, range: range) != nil &&
             legacyDelimiter.firstMatch(in: head, range: range) != nil) ||
            rootLine.firstMatch(in: text, range: NSRange(location: 0, length: text.utf16.count)) != nil
    }

    public let sourceID: UUID?
    public let role: Role
    public let topic: Topic
    public let history: History
    public let correctionsOnly: Bool
    public let scope: Scope
    public let term: String
    public let quoted: Bool
    public let typedRole: Role
    public let typedTopic: Topic
    public let typedHistory: History
    public let typedConflict: String?
    public var effectiveHistory: History { typedHistory == .any ? history : typedHistory }
    public var messagesOnly: Bool { quoted || scope == .messages }
    public var conflictingFilters: Bool {
        typedConflict != nil ||
        (role != .any && typedRole != .any && role != typedRole) ||
        (topic != .any && typedTopic != .any && topic != typedTopic) ||
        (history != .any && typedHistory != .any && history != typedHistory)
    }

    public init(_ text: String, sourceID: UUID? = nil, role: Role = .any, topic: Topic = .any,
                history: History = .any, scope: Scope = .allFields, correctionsOnly: Bool = false) {
        self.sourceID = sourceID
        self.role = role
        self.topic = topic
        self.history = history
        self.scope = scope
        self.correctionsOnly = correctionsOnly
        // Selectors intersect. A repeated restriction is harmless, while
        // silently replacing an earlier restriction can change the speaker.
        var speaker = Role.any, subject = Topic.any, reviews = History.any
        var conflict: String?
        func restrict<T: Equatable>(_ current: inout T, to next: T, any: T, field: String) {
            if next == any || next == current { return }
            if current == any { current = next }
            else if conflict == nil { conflict = field }
        }
        var rest = text.trimmingCharacters(in: .whitespacesAndNewlines)[...]
        while !rest.isEmpty {
            let end = rest.firstIndex(where: \.isWhitespace) ?? rest.endIndex
            let token = rest[..<end].lowercased().folding(options: .diacriticInsensitive, locale: .current)
            if token.hasPrefix("role:"), let value = Role(rawValue: String(token.dropFirst(5))) {
                restrict(&speaker, to: value, any: .any, field: "role")
            } else if token.hasPrefix("topic:"), let value = Topic.parse(String(token.dropFirst(6))) {
                restrict(&subject, to: value, any: .any, field: "topic")
            } else if token == "history:hide" {
                restrict(&reviews, to: .hide, any: .any, field: "record type")
            } else if token == "history:only" {
                restrict(&reviews, to: .only, any: .any, field: "record type")
            } else { break }
            rest = rest[end...].drop(while: \.isWhitespace)
        }
        self.typedRole = speaker
        self.typedTopic = subject
        self.typedHistory = reviews
        self.typedConflict = conflict
        let pairs: [Character: Character] = ["\"": "\"", "'": "'", "“": "”", "‘": "’", "«": "»"]
        if let first = rest.first, let last = pairs[first], rest.last == last, rest.dropFirst().first != nil {
            quoted = true
            term = String(rest.dropFirst().dropLast())
        } else {
            quoted = false
            term = String(rest)
        }
    }

    fileprivate func matchesMetadata(_ record: InteractionRecord, in vault: VaultContents) -> Bool {
        guard !conflictingFilters, sourceID == nil || sourceID == record.sourceID,
              role.includes(record.role), typedRole.includes(record.role),
              !correctionsOnly || vault.manualTopics?[record.id] != nil else { return false }
        let labels = vault.topics(for: record)
        return topic.includes(labels) && typedTopic.includes(labels)
    }

    /// UTF-16 offsets refer to the original source, including combining marks
    /// and extended emoji. No range is derived from the length of folded text.
    fileprivate func next(in source: NSString, from start: Int = 0) -> NSRange? {
        guard !term.isEmpty, start >= 0, start < source.length else { return nil }
        let range = source.range(of: term, options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
                                 range: NSRange(location: start, length: source.length - start), locale: .current)
        guard range.location != NSNotFound, range.length > 0 else { return nil }
        return source.rangeOfComposedCharacterSequences(for: range)
    }
}

public struct LibraryResult: Identifiable, Sendable, Equatable {
    public enum Field: Sendable { case message, source, path, role, topic, project, filters }
    public let id: String
    public let recordIndex: Int
    public let field: Field
    public let isReviewHistory: Bool
    public let value: String?
    public let range: NSRange?

    public struct Snippet: Equatable, Sendable {
        public let before: String
        public let match: String
        public let after: String
    }

    /// Compute only the visible rows. Keep a short lead-in so a narrow list
    /// still shows the hit, even when the original starts with a lengthy log.
    public func snippet(in text: String) -> Snippet {
        makeSnippet(in: text, at: range.flatMap { Range($0, in: text) }, lead: 15)
    }

    /// Avoid hiding the matching part in the middle of a long source path.
    public func metadataSnippet(for query: LibraryQuery) -> Snippet? {
        guard let value, !query.term.isEmpty else { return nil }
        return makeSnippet(in: value, at: value.localizedStandardRange(of: query.term), lead: 5)
    }

    private func makeSnippet(in text: String, at hit: Range<String.Index>?, lead: Int) -> Snippet {
        func display(_ piece: Substring) -> String {
            String(piece).replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        }
        guard let hit else {
            return Snippet(before: "", match: "", after: display(text.prefix(130)))
        }
        let before = text[..<hit.lowerBound].suffix(lead)
        let match = text[hit].prefix(96)
        let after = text[hit.upperBound...].prefix(90)
        return Snippet(before: (before.startIndex == text.startIndex ? "" : "…") + display(before),
                       match: display(match),
                       after: match.endIndex != hit.upperBound ? "…" :
                          display(after) + (after.endIndex == text.endIndex ? "" : "…"))
    }
}

/// A sparse index retains one original offset per 64 occurrences, bounded
/// even for a very common one-character query in a long transcript.
public struct LibraryOccurrences: Sendable {
    public struct Hit: Sendable, Equatable {
        public let messageIndex: Int
        public let localIndex: Int
        public let range: NSRange
    }

    private struct Group: Sendable {
        let messageIndex: Int
        let start: Int
        let end: Int
        let text: String
        let offsets: [NSRange]
    }
    private let query: LibraryQuery
    private var groups: [Group] = []
    private static let stride = 64
    public private(set) var count = 0

    public init(messages: [InteractionRecord], query: LibraryQuery, in vault: VaultContents) {
        self.query = query
        guard !query.term.isEmpty else { return }
        for (index, record) in messages.enumerated() {
            if Task.isCancelled { return }
            guard query.matchesMetadata(record, in: vault) else { continue }
            if query.effectiveHistory != .any,
               !query.effectiveHistory.includes(LibraryQuery.isReviewHistory(record.text)) { continue }
            let text = record.text as NSString
            var cursor = 0
            let start = count
            var offsets: [NSRange] = []
            while let match = query.next(in: text, from: cursor) {
                if (count - start).isMultiple(of: Self.stride) {
                    if Task.isCancelled { return }
                    offsets.append(match)
                }
                cursor = NSMaxRange(match)
                count += 1
            }
            if !offsets.isEmpty {
                groups.append(Group(messageIndex: index, start: start, end: count, text: record.text, offsets: offsets))
            }
        }
    }

    public func position(in messageIndex: Int, localIndex: Int = 0) -> Int? {
        guard let group = groups.first(where: { $0.messageIndex == messageIndex }),
              localIndex >= 0, localIndex < group.end - group.start else { return nil }
        return group.start + localIndex
    }

    public func hit(at index: Int) -> Hit? {
        guard index >= 0, index < count else { return nil }
        var low = 0, high = groups.count
        while low < high {
            let middle = low + (high - low) / 2
            if groups[middle].end <= index { low = middle + 1 } else { high = middle }
        }
        guard low < groups.count else { return nil }
        let group = groups[low], text = group.text as NSString
        let local = index - group.start
        var range = group.offsets[local / Self.stride]
        for _ in 0..<(local % Self.stride) {
            guard let next = query.next(in: text, from: NSMaxRange(range)) else { return nil }
            range = next
        }
        return Hit(messageIndex: group.messageIndex, localIndex: local, range: range)
    }
}

public extension VaultContents {
    func searchRecords(_ query: String, sourceID: UUID? = nil) -> [InteractionRecord] {
        searchResults(LibraryQuery(query, sourceID: sourceID)).map { records[$0.recordIndex] }
    }

    func searchResults(_ query: LibraryQuery) -> [LibraryResult] {
        libraryMatches(query).rows
    }

    /// Count matching review histories before applying the record-type
    /// filter, with all other query restrictions in effect.
    func libraryMatches(_ query: LibraryQuery) -> (rows: [LibraryResult], reviewCount: Int) {
        if query.conflictingFilters || (query.quoted && query.term.isEmpty) { return ([], 0) }
        func contains(_ candidate: String) -> Bool { candidate.localizedStandardContains(query.term) }
        let metadata = !query.term.isEmpty && !query.messagesOnly
        let namedProjects = metadata ? (projects ?? []).filter { contains($0.name) } : []
        let assignments = namedProjects.isEmpty ? [:] : ProjectEvidence.effectiveProjectAssignments(in: self)
        var matches: [LibraryResult] = []
        var reviewCount = 0
        for (index, record) in records.enumerated() {
            if index.isMultiple(of: 16) && Task.isCancelled { return ([], 0) }
            guard query.matchesMetadata(record, in: self) else { continue }
            func append(_ field: LibraryResult.Field, _ value: String? = nil, range: NSRange? = nil) {
                let review = LibraryQuery.isReviewHistory(record.text)
                if review { reviewCount += 1 }
                guard query.effectiveHistory.includes(review) else { return }
                matches.append(LibraryResult(id: record.id, recordIndex: index, field: field,
                                             isReviewHistory: review, value: value, range: range))
            }
            if query.term.isEmpty {
                append(.filters)
            } else if let range = query.next(in: record.text as NSString) {
                append(.message, range: range)
            } else if metadata {
                if contains(record.role) { append(.role, record.role) }
                else if contains(record.sourceName) { append(.source, record.sourceName) }
                else if contains(record.relativePath) { append(.path, record.relativePath) }
                else if let labels = topics(for: record),
                        let label = (labels.isEmpty ? ["Unclassified"] : labels).first(where: contains) {
                    append(.topic, label)
                } else if let ids = assignments[record.id], let project = namedProjects.first(where: { ids.contains($0.id) }) {
                    append(.project, project.name)
                }
            }
        }
        matches.sort { lhs, rhs in
            if (lhs.field == .message) != (rhs.field == .message) { return lhs.field == .message }
            let left = records[lhs.recordIndex].timestamp ?? .distantPast
            let right = records[rhs.recordIndex].timestamp ?? .distantPast
            return left == right ? lhs.id < rhs.id : left > right
        }
        return (matches, reviewCount)
    }

    /// Keep the import order when opening the file that contains a search result.
    func conversation(containing record: InteractionRecord) -> [InteractionRecord] {
        records.filter {
            $0.sourceID == record.sourceID && $0.relativePath == record.relativePath
                && (!record.relativePath.isEmpty || $0.id == record.id)
        }
    }
}
