import CryptoKit
import Foundation

enum VaultReader {
    private static func text(_ name: String, _ ext: String) throws -> String {
        guard let url = CoreResources.url(forResource: name, withExtension: ext) else { throw VaultError.format }
        return try String(contentsOf: url, encoding: .utf8)
    }

    /// Assemble trusted bundled assets before inserting any ciphertext. The CSP allows exactly
    /// these bytes, including when the saved reader is opened directly from disk.
    static func template() throws -> String {
        var reader = try text("Vault", "html")
        let scripts = ["ProjectMembership", "ProjectBriefEngine", "ProjectBrief", "NarrativeModel",
                       "ProjectNarrative", "ProjectDiscoveryEngine", "ProjectDiscovery",
                       "ModelActivity", "DatasetSearch", "ProjectBriefView", "ProjectDiscoveryView",
                       "ContinuityEngine", "Continuity", "ContinuityView", "ProjectMatch", "ProjectMatchView"]
        let program = try scripts.map { try text($0, "js") }.joined(separator: "\n")
        guard let kernel = CoreResources.url(forResource: "NarrativeKernel", withExtension: "wasm"),
              program.contains("{{NARRATIVE_KERNEL}}") else { throw VaultError.format }
        let js = try program.replacingOccurrences(of: "{{NARRATIVE_KERNEL}}", with: Data(contentsOf: kernel).base64EncodedString())
        let css = try text("ProjectBrief", "css") + "\n" + text("Continuity", "css")
        for (tag, slot, content) in [("script", "PROJECT_BRIEF", js), ("style", "PROJECT_BRIEF_STYLE", css)] {
            let marker = "/* {{\(slot)}} */"
            let hashSlot = "{{VAULT_\(tag.uppercased())_HASH}}"
            guard reader.contains(marker), reader.contains(hashSlot),
                  !content.lowercased().contains("</\(tag)") else { throw VaultError.format }
            reader = reader.replacingOccurrences(of: marker, with: content)
            guard let start = reader.range(of: "<\(tag)>"),
                  let end = reader.range(of: "</\(tag)>", range: start.upperBound..<reader.endIndex)
            else { throw VaultError.format }
            let bytes = Data(reader[start.upperBound..<end.lowerBound].utf8)
            let hash = Data(SHA256.hash(data: bytes)).base64EncodedString()
            reader = reader.replacingOccurrences(of: hashSlot, with: hash)
        }
        return reader
    }
}
