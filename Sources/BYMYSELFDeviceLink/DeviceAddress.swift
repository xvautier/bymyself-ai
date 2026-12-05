import Darwin
import Foundation

enum DeviceAddress {
    static func manual(_ input: String) -> URL? {
        origin(input, allowsBareHost: true)
    }

    static func advertised(_ input: String) -> URL? {
        origin(input, allowsBareHost: false)
    }

    private static func origin(_ input: String, allowsBareHost: Bool) -> URL? {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf8.count <= 255,
              trimmed.utf8.allSatisfy({ (33...126).contains($0) }),
              !trimmed.contains("\\"), !trimmed.contains("%") else { return nil }

        let address = allowsBareHost && !trimmed.contains("://") ? "https://\(trimmed)" : trimmed
        guard let parts = URLComponents(string: address),
              parts.scheme?.lowercased() == "https",
              let host = parts.host?.lowercased(), isAllowedHost(host, allowsLoopback: allowsBareHost),
              parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil,
              parts.path.isEmpty || parts.path == "/",
              parts.port.map({ (1...65535).contains($0) }) ?? true,
              !address.hasSuffix(":"), !address.hasSuffix(":/") else { return nil }

        var canonical = URLComponents()
        canonical.scheme = "https"
        canonical.host = host
        canonical.port = parts.port == 443 ? nil : parts.port
        canonical.path = "/"
        return canonical.url
    }

    private static func isAllowedHost(_ host: String, allowsLoopback: Bool) -> Bool {
        if host.hasPrefix("["), host.hasSuffix("]") {
            var address = in6_addr()
            guard host.dropFirst().dropLast().withCString({ inet_pton(AF_INET6, $0, &address) }) == 1 else {
                return false
            }
            return withUnsafeBytes(of: &address) {
                $0[0] & 0xfe == 0xfc || (allowsLoopback && $0.dropLast().allSatisfy({ $0 == 0 }) && $0[15] == 1)
            }
        }

        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        if labels.count == 4, labels.allSatisfy({ $0.allSatisfy(\.isASCIIAndNumeric) }) {
            let octets = labels.compactMap { label -> UInt8? in
                guard let value = UInt8(label), label == Substring(String(value)) else { return nil }
                return value
            }
            guard octets.count == 4 else { return false }
            return octets[0] == 10 || (octets[0] == 172 && (16...31).contains(octets[1]))
                || (octets[0] == 192 && octets[1] == 168) || (octets[0] == 169 && octets[1] == 254)
                || (allowsLoopback && octets == [127, 0, 0, 1])
        }

        if host == "localhost" { return allowsLoopback }
        if host.hasSuffix(".localhost") { return false }
        return labels.count >= 2 && host.utf8.count <= 253
            && labels.last?.utf8.first.map({ (97...122).contains($0) }) == true
            && labels.allSatisfy { label in
                !label.isEmpty && label.utf8.count <= 63 && !label.hasPrefix("-") && !label.hasSuffix("-")
                    && label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
            }
    }
}

private extension Character {
    var isASCIIAndNumeric: Bool { isASCII && isNumber }
}
