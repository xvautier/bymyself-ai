import CryptoKit
import Foundation
import JavaScriptCore

public struct LocalProject: Codable, Equatable, Identifiable, Sendable {
    public let id: UUID
    public var name: String
    public var description: String

    public init(id: UUID = UUID(), name: String, description: String) {
        self.id = id
        self.name = name
        self.description = description
    }
}

public struct LocalInferenceResult: Sendable {
    public let tags: [String]
    public let projectIDs: [UUID]
    public let inputTokens: Int
}

public struct LocalInferenceEvent: Codable, Equatable, Identifiable, Sendable {
    public let id: UUID
    public let recordID: String
    public let timestamp: Date
    public let inputTokens: Int
    public let tags: [String]
    public let projectNames: [String]
    /// Covers only the consumed bytes. Older events have no input check.
    public let inputFingerprint: String?
    // Legacy evaluations have no engine. A model prompt is never part of the saved event.
    public let engine: String?
    public let outputTokens: Int?
    public let truncated: Bool?
    public let invalidOutput: Bool?
    public let cleaned: Bool?
    public let skipped: Bool?
    public var isQwen: Bool { engine == "qwen" }

    public init(
        id: UUID = UUID(), recordID: String, timestamp: Date = Date(),
        inputTokens: Int, tags: [String], projectNames: [String], inputFingerprint: String? = nil,
        engine: String? = nil, outputTokens: Int? = nil, truncated: Bool? = nil, invalidOutput: Bool? = nil,
        cleaned: Bool? = nil, skipped: Bool? = nil
    ) {
        self.id = id
        self.recordID = recordID
        self.timestamp = timestamp
        self.inputTokens = inputTokens
        self.tags = tags
        self.projectNames = projectNames
        self.inputFingerprint = inputFingerprint
        self.engine = engine
        self.outputTokens = outputTokens
        self.truncated = truncated
        self.invalidOutput = invalidOutput
        self.cleaned = cleaned
        self.skipped = skipped
    }
}

/// A small text classifier trained on bundled synthetic examples, once per app process.
public struct LocalTagger: Sendable {
    private static let model: Model? = {
        guard let url = CoreResources.url(forResource: "LocalTagger", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let corpus = try? JSONDecoder().decode(Corpus.self, from: data) else { return nil }
        return Model(corpus: corpus)
    }()

    public static var isAvailable: Bool { model != nil }
    public static var availableTags: [String] { model?.labels ?? [] }

    /// The task contract for this statistical classifier. Inference uses its fitted weights.
    public static var taskInstruction: String { model?.corpus.instruction ?? "" }

    // Reuse the exact on-device Qwen request projection without loading
    // model weights. Each tagger owns a lazy, serialized context for its run.
    // Arguments are passed as data. No conversation is evaluated as code.
    private final class InputProjection: @unchecked Sendable {
        private static let program: String? = {
            guard let file = CoreResources.url(forResource: "ProjectNarrative", withExtension: "js"),
                  let script = try? String(contentsOf: file, encoding: .utf8) else { return nil }
            return script + "\nProjectNarrative.classificationInput"
        }()
        private let lock = NSLock()
        private var transform: JSValue?

        func input(_ text: String) -> (text: String, cleaned: Bool) {
            // Avoid entering JavaScriptCore for ordinary input.
            let first = text.drop(while: { $0.isWhitespace || $0 == "\u{feff}" })
            guard first.hasPrefix("<") || first.hasPrefix("#") || first.hasPrefix(">>>") ||
                    first.prefix(40).lowercased().hasPrefix("the following is the codex agent ") else {
                return (text, false)
            }
            return lock.withLock {
                autoreleasepool {
                    if transform == nil, let program = Self.program, let context = JSContext() {
                        transform = context.evaluateScript(program)
                    }
                    guard let transform, let result = transform.call(withArguments: [text]),
                          transform.context.exception == nil, let body = result.forProperty("text"), body.isString,
                          let value = body.toString() else {
                        // Do not classify a policy envelope as the request.
                        self.transform = nil
                        return ("", true)
                    }
                    return (value, result.forProperty("cleaned")?.toBool() == true)
                }
            }
        }
    }

    private let projection = InputProjection()
    private let projectProfiles: [ProjectProfile]

    public init(projects: [LocalProject] = []) {
        guard !projects.isEmpty, let model = Self.model else {
            projectProfiles = []
            return
        }
        projectProfiles = projects.compactMap { project in
            ProjectProfile(project: project, counts: model.tokenize(project.name + " " + project.description).counts)
        }
    }

    public func tags(for text: String) -> [String] {
        guard let model = Self.model else { return [] }
        return model.tags(for: model.tokenize(projection.input(text).text).counts)
    }

    public func evaluate(_ text: String) -> LocalInferenceResult {
        evaluateInput(projection.input(text).text)
    }

    private func evaluateInput(_ text: String) -> LocalInferenceResult {
        guard let model = Self.model else {
            return LocalInferenceResult(tags: [], projectIDs: [], inputTokens: 0)
        }
        let terms = model.tokenize(text)
        return LocalInferenceResult(
            tags: model.tags(for: terms.counts),
            projectIDs: matchingProjects(terms.counts),
            inputTokens: terms.inputTokens
        )
    }

    /// Preserve the evaluation even when the model abstains, without copying text into history.
    public func event(for record: InteractionRecord, timestamp: Date = Date()) -> LocalInferenceEvent {
        let input = projection.input(record.text)
        let result = evaluateInput(input.text)
        let fingerprint = Self.model.map { $0.fingerprint(input.text) }
        return LocalInferenceEvent(recordID: record.id, timestamp: timestamp, inputTokens: result.inputTokens,
                                   tags: result.tags, projectNames: [], inputFingerprint: fingerprint,
                                   cleaned: input.cleaned ? true : nil)
    }

    public struct InputReview: Sendable {
        public let text: String
        public let byteCount: Int
        public let truncated: Bool
        public let matchedTerms: [String]
        public let minimumDistinctTerms: Int
    }

    /// Check the original input before displaying it. The term list uses today's vocabulary.
    /// Never rerun classification to infer the historical result.
    public static func review(_ event: LocalInferenceEvent, in record: InteractionRecord) -> InputReview? {
        guard !event.isQwen, let model, record.id == event.recordID, let fingerprint = event.inputFingerprint else {
            return nil
        }
        // Earlier events fingerprinted the original prefix. Never reinterpret
        // that historic input as a cleaned request after an upgrade.
        let text: String
        if event.cleaned == true {
            let projected = InputProjection().input(record.text)
            guard projected.cleaned else { return nil }
            text = projected.text
        } else { text = record.text }
        guard model.fingerprint(text) == fingerprint else { return nil }
        let terms = model.tokenize(text).counts.keys.filter { word in
            guard let entry = model.terms[word] else { return false }
            return event.tags.isEmpty || entry.affinities.contains { event.tags.contains(model.labels[$0.topic]) }
        }.sorted()
        // An input cutoff can land inside a UTF-8 scalar. The classifier treats non-ASCII
        // bytes as separators, so display only complete scalars while keeping the exact byte count.
        let bytes = text.utf8.prefix(model.corpus.maximumInputBytes)
        var printable = bytes
        while let last = printable.last, last >= 128, String(bytes: printable, encoding: .utf8) == nil {
            printable = printable.dropLast()
        }
        return InputReview(text: String(decoding: printable, as: UTF8.self), byteCount: bytes.count,
                           truncated: bytes.endIndex != text.utf8.endIndex, matchedTerms: terms,
                           minimumDistinctTerms: model.corpus.minimumDistinctTerms)
    }

    /// Describes the terms behind a saved match without assigning tags or projects.
    func projectEvidenceReason(for text: String) -> (terms: [String], score: Double?) {
        guard let model = Self.model, let project = projectProfiles.first else { return ([], nil) }
        let counts = model.tokenize(text).counts
        let terms = project.weights.compactMap { term, weight -> (String, Double)? in
            guard let count = counts[term] else { return nil }
            return (term, weight * sqrt(Double(count)))
        }.sorted { first, second in
            first.1 == second.1 ? first.0 < second.0 : first.1 > second.1
        }.prefix(6).map { String($0.0.prefix(48)) }
        guard !terms.isEmpty else { return ([], nil) }
        let score = project.similarity(to: counts, length: sqrt(Double(counts.values.reduce(0, +)))).score
        return (terms, min(score, 1))
    }
}

private extension LocalTagger {
    struct Corpus: Decodable, Sendable {
        struct Topic: Decodable, Sendable {
            let label: String
            let examples: [String]
        }

        let instruction: String
        let maximumInputBytes: Int
        let maximumTags: Int
        let maximumTermFrequency: Int
        let minimumSimilarity: Double
        let relativeSimilarity: Double
        let minimumDistinctTerms: Int
        let stopWords: [String]
        let classes: [Topic]
    }

    struct Affinity: Sendable {
        let topic: Int
        let weight: Double
    }

    struct Term: Sendable {
        let inverseFrequency: Double
        var affinities: [Affinity] = []
    }

    struct TokenizedText {
        var counts: [String: Int] = [:]
        var inputTokens = 0
    }

    struct ProjectProfile: Sendable {
        let id: UUID
        let weights: [(term: String, value: Double)]
        let length: Double

        init?(project: LocalProject, counts: [String: Int]) {
            guard !counts.isEmpty else { return nil }
            id = project.id
            weights = counts.sorted { $0.key < $1.key }.map { ($0.key, sqrt(Double($0.value))) }
            length = sqrt(Double(counts.values.reduce(0, +)))
        }

        func similarity(to counts: [String: Int], length evidenceLength: Double) -> (overlap: Int, score: Double) {
            var overlap = 0
            var dot: Double = 0
            for (term, weight) in weights {
                guard let count = counts[term] else { continue }
                overlap += 1
                dot += sqrt(Double(count)) * weight
            }
            return (overlap, dot / (evidenceLength * length))
        }
    }

    func matchingProjects(_ counts: [String: Int]) -> [UUID] {
        guard !projectProfiles.isEmpty, !counts.isEmpty else { return [] }
        let evidenceLength = sqrt(Double(counts.values.reduce(0, +)))
        var scores: [(index: Int, score: Double)] = []
        for (index, project) in projectProfiles.enumerated() {
            let (overlap, score) = project.similarity(to: counts, length: evidenceLength)
            if overlap >= min(2, project.weights.count), score >= 0.20 {
                scores.append((index, score))
            }
        }
        guard let best = scores.map({ $0.score }).max() else { return [] }
        return scores.filter { $0.score >= 0.65 * best }.sorted {
            $0.score == $1.score ? $0.index < $1.index : $0.score > $1.score
        }.prefix(3).map { projectProfiles[$0.index].id }
    }

    struct Model: Sendable {
        let corpus: Corpus
        let labels: [String]
        let stopWords: Set<String>
        let terms: [String: Term]

        init?(corpus: Corpus) {
            guard !corpus.classes.isEmpty, corpus.maximumInputBytes > 0, corpus.maximumTags > 0,
                  corpus.maximumTermFrequency > 0, corpus.minimumDistinctTerms > 0,
                  (0...1).contains(corpus.minimumSimilarity), (0...1).contains(corpus.relativeSimilarity) else {
                return nil
            }
            let ignored = Set(corpus.stopWords)
            let counts = corpus.classes.map { topic in
                LocalTagger.tokenize(
                    in: topic.examples.joined(separator: " "), stopWords: ignored,
                    maximumBytes: corpus.maximumInputBytes, maximumFrequency: corpus.maximumTermFrequency
                ).counts
            }
            var frequencies: [String: Int] = [:]
            for topic in counts {
                for word in topic.keys { frequencies[word, default: 0] += 1 }
            }
            guard !frequencies.isEmpty else { return nil }
            let topicCount = Double(corpus.classes.count)
            var vocabulary = frequencies.mapValues { frequency in
                Term(inverseFrequency: log(1 + topicCount / Double(frequency)))
            }
            for (topic, counts) in counts.enumerated() {
                let vector = counts.keys.sorted().compactMap { word -> (String, Double)? in
                    guard let term = vocabulary[word], let count = counts[word] else { return nil }
                    return (word, sqrt(Double(count)) * term.inverseFrequency)
                }
                let length = sqrt(vector.reduce(0) { $0 + $1.1 * $1.1 })
                guard length > 0 else { return nil }
                for (word, weight) in vector {
                    vocabulary[word]?.affinities.append(Affinity(topic: topic, weight: weight / length))
                }
            }
            self.corpus = corpus
            self.labels = corpus.classes.map(\.label)
            self.stopWords = ignored
            self.terms = vocabulary
        }

        func tokenize(_ text: String) -> TokenizedText {
            LocalTagger.tokenize(
                in: text, stopWords: stopWords, maximumBytes: corpus.maximumInputBytes,
                maximumFrequency: corpus.maximumTermFrequency
            )
        }

        func fingerprint(_ text: String) -> String {
            let prefix = Data(text.utf8.prefix(corpus.maximumInputBytes))
            return Data(SHA256.hash(data: prefix)).base64EncodedString()
        }

        func tags(for counts: [String: Int]) -> [String] {
            var scores = [Double](repeating: 0, count: labels.count)
            var matches = [Int](repeating: 0, count: labels.count)
            var squaredLength: Double = 0
            for word in counts.keys.sorted() {
                guard let term = terms[word], let count = counts[word] else { continue }
                let weight = sqrt(Double(count)) * term.inverseFrequency
                squaredLength += weight * weight
                for affinity in term.affinities {
                    scores[affinity.topic] += weight * affinity.weight
                    matches[affinity.topic] += 1
                }
            }

            let length = sqrt(squaredLength)
            guard length > 0 else { return [] }
            let eligible = labels.indices.filter { matches[$0] >= corpus.minimumDistinctTerms }
            guard let best = eligible.map({ scores[$0] }).max() else { return [] }
            let threshold = max(corpus.minimumSimilarity * length, corpus.relativeSimilarity * best)
            return eligible.filter { scores[$0] >= threshold }.sorted {
                scores[$0] == scores[$1] ? $0 < $1 : scores[$0] > scores[$1]
            }.prefix(corpus.maximumTags).map { labels[$0] }
        }
    }

    static func tokenize(
        in text: String, stopWords: Set<String>, maximumBytes: Int, maximumFrequency: Int
    ) -> TokenizedText {
        var result = TokenizedText()
        var bytes: [UInt8] = []
        func finishWord() {
            defer { bytes.removeAll(keepingCapacity: true) }
            guard bytes.count >= 2 else { return }
            let word = String(decoding: bytes, as: UTF8.self)
            guard !stopWords.contains(word) else { return }
            result.inputTokens += 1
            if result.counts[word, default: 0] < maximumFrequency {
                result.counts[word, default: 0] += 1
            }
        }
        for byte in text.utf8.prefix(maximumBytes) {
            switch byte {
            case 65...90: bytes.append(byte + 32)
            case 97...122, 48...57: bytes.append(byte)
            default: finishWord()
            }
        }
        finishWord()
        return result
    }
}
