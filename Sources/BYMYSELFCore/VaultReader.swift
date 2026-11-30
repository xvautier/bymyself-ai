import CryptoKit
import Foundation

enum VaultReader {
    static func template() throws -> String {
        guard let readerURL = CoreResources.url(forResource: "Vault", withExtension: "html"),
              let loaderURL = CoreResources.url(forResource: "VaultKDF", withExtension: "js"),
              let moduleURL = CoreResources.url(forResource: "VaultKDF", withExtension: "wasm") else {
            throw VaultError.format
        }
        let reader = try String(contentsOf: readerURL, encoding: .utf8)
        let loader = try String(contentsOf: loaderURL, encoding: .utf8)
        let module = try Data(contentsOf: moduleURL)
        let sourceSlot = "/* {{VAULT_KDF}} */"
        let moduleSlot = "{{ARGON2_WASM}}"
        let hashSlot = "{{VAULT_SCRIPT_HASH}}"
        guard reader.contains(sourceSlot), reader.contains(hashSlot), loader.contains(moduleSlot),
              !loader.lowercased().contains("</script") else {
            throw VaultError.format
        }
        let scriptLoader = loader.replacingOccurrences(of: moduleSlot, with: module.base64EncodedString())
        let assembled = reader.replacingOccurrences(of: sourceSlot, with: scriptLoader)
        guard let scriptStart = assembled.range(of: "<script>"),
              let scriptEnd = assembled.range(of: "</script>", range: scriptStart.upperBound..<assembled.endIndex) else {
            throw VaultError.format
        }
        let script = assembled[scriptStart.upperBound..<scriptEnd.lowerBound]
        let hash = Data(SHA256.hash(data: Data(script.utf8))).base64EncodedString()
        return assembled.replacingOccurrences(of: hashSlot, with: hash)
    }
}
