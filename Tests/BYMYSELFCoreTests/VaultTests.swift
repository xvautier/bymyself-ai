import BYMYSELFCore
import CryptoKit
import Foundation
import Testing

@Test func encryptedDatasetRoundTrip() throws {
    let parent = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: parent) }
    let folder = parent.appending(path: "Dataset")
    let passphrase = "données sûres 🔐"
    var vault = Vault(folder: folder)
    var contents = try vault.create(passphrase: passphrase)
    let source = ScanSource(name: "Example agent", path: "/private/example", kind: .genericFolder)
    let text = "A private record with literal markup <img src='https://example.invalid/secret'>"
    let timestamp = Date(timeIntervalSince1970: 1_700_000_000.125)
    let record = InteractionRecord(id: "fixture", sourceID: source.id, sourceName: source.name,
                                   relativePath: "interaction.jsonl", role: "User", text: text, timestamp: timestamp)
    contents.sources = [source]
    contents.records = [record]
    contents.coverWhenInactive = false
    contents.reviewedSourceSuggestions = ["provider:codex", "context:documents"]
    try vault.save(contents)

    let fileManager = FileManager.default
    #expect(try fileManager.contentsOfDirectory(atPath: folder.path) == ["index.html"])
    #expect(try fileManager.attributesOfItem(atPath: folder.path)[.posixPermissions] as? Int == 0o700)
    #expect(try fileManager.attributesOfItem(atPath: vault.indexURL.path)[.posixPermissions] as? Int == 0o600)
    let document = try String(contentsOf: vault.indexURL, encoding: .utf8)
    for plaintext in [passphrase, source.name, source.path, record.relativePath, record.text] {
        #expect(!document.contains(plaintext))
    }
    #expect(document.contains("const ProjectBriefEngine"))
    #expect(document.contains("function ProjectBriefView"))
    #expect(document.contains("const ProjectNarrative"))
    #expect(document.contains("const ProjectDiscoveryEngine"))
    #expect(document.contains("function ProjectDiscoveryView"))
    #expect(document.contains("const ProjectDiscovery ="))
    #expect(document.contains("const NarrativeModel"))
    #expect(!document.contains("{{NARRATIVE_KERNEL}}"))
    #expect(document.contains("'wasm-unsafe-eval'"))
    #expect(!document.contains("'unsafe-eval'"))
    #expect(document.contains("connect-src 'none'"))
    #expect(!document.contains("{{PROJECT_BRIEF"))
    for tag in ["script", "style"] {
        let start = try #require(document.range(of: "<\(tag)>"))
        let end = try #require(document.range(of: "</\(tag)>", range: start.upperBound..<document.endIndex))
        let bytes = Data(document[start.upperBound..<end.lowerBound].utf8)
        let hash = Data(SHA256.hash(data: bytes)).base64EncodedString()
        #expect(document.contains("\(tag)-src 'sha256-\(hash)'"))
    }

    var restored = Vault(folder: folder)
    #expect(restored.exists)
    #expect(throws: (any Error).self) { try restored.unlock(passphrase: "Incorrect passphrase") }
    let unlocked = try restored.unlock(passphrase: passphrase)
    #expect(unlocked.sources == [source])
    #expect(unlocked.records == [record])
    #expect(!unlocked.coverWhenInactive)
    #expect(unlocked.reviewedSourceSuggestions == contents.reviewedSourceSuggestions)
    restored.lock()
    #expect(throws: (any Error).self) { try restored.save(unlocked) }

    try fileManager.setAttributes([.posixPermissions: 0o644], ofItemAtPath: vault.indexURL.path)
    #expect(throws: (any Error).self) { try restored.unlock(passphrase: passphrase) }
    try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: vault.indexURL.path)

    var tampered = document
    let boxStart = try #require(tampered.range(of: "\"box\":\""))
    let nonceStart = boxStart.upperBound
    let replacement = tampered[nonceStart] == "A" ? "B" : "A"
    tampered.replaceSubrange(nonceStart...nonceStart, with: replacement)
    try tampered.write(to: vault.indexURL, atomically: false, encoding: .utf8)
    #expect(throws: (any Error).self) { try restored.unlock(passphrase: passphrase) }
}

@Test func staleVaultSessionCannotReplaceNewerData() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let passphrase = "An example passphrase"
    var first = Vault(folder: folder)
    var firstContents = try first.create(passphrase: passphrase)
    var second = Vault(folder: folder)
    #expect(throws: (any Error).self) { try second.create(passphrase: passphrase) }
    let staleContents = try second.unlock(passphrase: passphrase)
    firstContents.coverWhenInactive = false
    try first.save(firstContents)
    #expect(throws: (any Error).self) { try second.save(staleContents) }
    #expect(try !second.unlock(passphrase: passphrase).coverWhenInactive)
}

@Test func legacyVaultOpensAndKeepsItsDataWhenSavedWithTheNewBrand() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let files = FileManager.default
    try files.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    var vault = Vault(folder: folder)
    let oldDocument = """
        <!doctype html><title>Coompose Vault</title>
        <template id="vault-payload">{"version":1,"salt":"AAECAwQFBgcICQoLDA0ODw==","box":"KCkqKywtLi8wMTIz1n5XKrGu/fGkH95mVZoe0Nz+Xx2saiB/rJRoYSXg+sK3UwkZwvxU0tmGrVhgWu7/pS59duj/e98oe/06twlSc1qGSfLi"}</template>
        """
    try oldDocument.write(to: vault.indexURL, atomically: true, encoding: .utf8)
    try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: vault.indexURL.path)

    let contents = try vault.unlock(passphrase: "Legacy fixture passphrase")
    #expect(!contents.coverWhenInactive)
    #expect(contents.donationHiddenUntil == nil)
    #expect(try String(contentsOf: vault.indexURL, encoding: .utf8) == oldDocument)
    try vault.save(contents)
    #expect(try String(contentsOf: vault.indexURL, encoding: .utf8).contains("bymyself.ai · Your Professional Dataset"))
    #expect(try !vault.unlock(passphrase: "Legacy fixture passphrase").coverWhenInactive)
}

@Test func unusedLegacyPreferenceRoundTripsAcrossVaultSessions() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let passphrase = "An example passphrase"
    let nextReminder = Date(timeIntervalSinceReferenceDate: 800_000_000)
    var vault = Vault(folder: folder)
    var contents = try vault.create(passphrase: passphrase)
    contents.donationHiddenUntil = nextReminder
    try vault.save(contents)
    vault.lock()

    var reopened = Vault(folder: folder)
    let saved = try reopened.unlock(passphrase: passphrase)
    #expect(saved.donationHiddenUntil == nextReminder)
    #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path) == ["index.html"])
}

@Test func vaultRejectsAccessGrantsOutsideThePOSIXMode() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let passphrase = "An example passphrase"
    var vault = Vault(folder: folder)
    _ = try vault.create(passphrase: passphrase)
    vault.lock()

    func chmod(_ arguments: [String]) throws {
        let command = Process()
        command.executableURL = URL(fileURLWithPath: "/bin/chmod")
        command.arguments = arguments
        try command.run()
        command.waitUntilExit()
        try #require(command.terminationStatus == 0)
    }

    let fileManager = FileManager.default
    try chmod(["+a", "everyone allow read", vault.indexURL.path])
    #expect(try fileManager.attributesOfItem(atPath: vault.indexURL.path)[.posixPermissions] as? Int == 0o600)
    #expect(throws: (any Error).self) { try vault.unlock(passphrase: passphrase) }
    try chmod(["-N", vault.indexURL.path])

    try chmod(["+a", "everyone allow list,search", folder.path])
    #expect(try fileManager.attributesOfItem(atPath: folder.path)[.posixPermissions] as? Int == 0o700)
    #expect(throws: (any Error).self) { try vault.unlock(passphrase: passphrase) }
    try chmod(["-N", folder.path])
    #expect(try vault.unlock(passphrase: passphrase).records.isEmpty)
}
