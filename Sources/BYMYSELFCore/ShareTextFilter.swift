import Foundation

/// Rules are applied to original text, so a custom term never changes a generated alias.
struct ShareTextFilter {
    private struct Rule {
        let expression: NSRegularExpression
        let label: String
        let secret: Bool
    }

    private static let rules: [Rule] = [
        (#"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|\z)"#, "secret", true),
        (#"(?i)\b(?:bearer\s+|(?:api[._ -]?(?:key|token)|(?:access|auth|refresh|session|security)[._ -]?token|password|passwd|passphrase|(?:client[._ -]?)?secret)["']?\s*[:=]\s*)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"?|'(?:\\[^\r\n]|[^'\\\r\n])*'?|“[^”\r\n]*”?|‘[^’\r\n]*’?|\x60[^\x60\r\n]*\x60?|[^\s"',;}\x60“‘]+)"#, "secret", true),
        (#"\b(?:sk-[a-zA-Z0-9_-]{8,}|gh[pousr]_[a-zA-Z0-9_]{8,}|github_pat_[a-zA-Z0-9_]{8,}|xox[baprs]-[a-zA-Z0-9-]{8,}|AKIA[A-Z0-9]{16})\b"#, "secret", true),
        (#"(?i)\b(?:(?:https?|ftp|file)://|www\.)[^\s<>"'\x60]+"#, "link", false),
        (#"(?i)\b[A-Z0-9._%+\-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b"#, "email", false),
        (#"(?i)(?<![\w/])(?:~/|/(?:Users|home|Volumes|private|tmp|var|Applications|opt|etc|mnt|workspace)/|[a-z]:[\\/]|\\\\)[^\s<>"'\x60]*"#, "path", false),
        (#"(?<![\w])(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?![\w])"#, "IP address", false),
        (#"(?<![\w])(?:\+?[0-9]{1,3}[ .-]?)?(?:\([0-9]{2,4}\)|[0-9]{2,4})[ .-][0-9]{2,4}[ .-][0-9]{3,4}(?![\w])"#, "phone", false),
    ].map { Rule(expression: try! NSRegularExpression(pattern: $0.0), label: $0.1, secret: $0.2) }

    private let rules: [Rule]
    private let useAliases: Bool
    private let prefix = UUID().uuidString.prefix(8)
    private var aliases: [String: String] = [:]
    private(set) var entries: [ShareCorrespondence.Entry] = []

    init(useAliases: Bool, terms: [String]) {
        self.useAliases = useAliases
        let custom = Set(terms.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })
        rules = Self.rules + custom.compactMap { term in
            guard let expression = try? NSRegularExpression(pattern: NSRegularExpression.escapedPattern(for: term),
                                                           options: .caseInsensitive) else { return nil }
            return Rule(expression: expression, label: "term", secret: false)
        }
    }

    mutating func apply(_ text: String) -> String {
        struct Hit {
            var range: NSRange
            let label: String
            var secret: Bool
        }
        let source = text as NSString
        let all = NSRange(location: 0, length: source.length)
        var hits: [Hit] = []
        for rule in rules {
            for match in rule.expression.matches(in: text, range: all) {
                hits.append(Hit(range: match.range, label: rule.label, secret: rule.secret))
            }
        }
        hits.sort { left, right in
            if left.range.location == right.range.location { return left.range.length > right.range.length }
            return left.range.location < right.range.location
        }
        guard !hits.isEmpty else { return text }
        var merged: [Hit] = []
        for hit in hits {
            if let previous = merged.last, hit.range.location < NSMaxRange(previous.range) {
                let last = merged.count - 1
                merged[last].range = NSUnionRange(previous.range, hit.range)
                merged[last].secret = previous.secret || hit.secret
            } else {
                merged.append(hit)
            }
        }
        var result = ""
        var offset = 0
        for hit in merged {
            result += source.substring(with: NSRange(location: offset, length: hit.range.location - offset))
            if useAliases && !hit.secret {
                let original = source.substring(with: hit.range)
                if let alias = aliases[original] {
                    result += alias
                } else {
                    let alias = "[ID-\(prefix)-\(entries.count + 1)]"
                    aliases[original] = alias
                    entries.append(.init(alias: alias, original: original))
                    result += alias
                }
            } else {
                result += "[\(hit.secret ? "secret" : hit.label) removed]"
            }
            offset = NSMaxRange(hit.range)
        }
        result += source.substring(from: offset)
        return result
    }
}
