import BYMYSELFCore
import CryptoKit
import Foundation
import Testing

private struct StoredEnvelope: Decodable {
    let version: Int
    let salt: Data
    let box: Data

    init(document: String) throws {
        let start = try #require(document.range(of: "<template id=\"vault-payload\">"))
        let end = try #require(document.range(of: "</template>", range: start.upperBound..<document.endIndex))
        self = try JSONDecoder().decode(Self.self, from: Data(document[start.upperBound..<end.lowerBound].utf8))
    }
}

@Test func encryptedDatasetRoundTrip() throws {
    let parent = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: parent) }
    let folder = parent.appending(path: "Dataset")
    let passphrase = "données sûres 🔐"
    var vault = Vault(folder: folder)
    var contents = try vault.create(passphrase: passphrase)
    let created = try StoredEnvelope(document: String(contentsOf: vault.indexURL, encoding: .utf8))
    let source = ScanSource(name: "Example agent", path: "/private/example", kind: .genericFolder)
    let text = "A private record with literal markup <img src='https://example.invalid/secret'>"
    let timestamp = Date(timeIntervalSince1970: 1_700_000_000.125)
    let record = InteractionRecord(id: "fixture", sourceID: source.id, sourceName: source.name,
                                   relativePath: "interaction.jsonl", role: "User", text: text, timestamp: timestamp)
    contents.sources = [source]
    contents.records = [record]
    contents.coverWhenInactive = false
    try vault.save(contents)

    let fileManager = FileManager.default
    #expect(try fileManager.contentsOfDirectory(atPath: folder.path) == ["index.html"])
    #expect(try fileManager.attributesOfItem(atPath: folder.path)[.posixPermissions] as? Int == 0o700)
    #expect(try fileManager.attributesOfItem(atPath: vault.indexURL.path)[.posixPermissions] as? Int == 0o600)
    let document = try String(contentsOf: vault.indexURL, encoding: .utf8)
    let saved = try StoredEnvelope(document: document)
    #expect(created.version == 2)
    #expect(saved.version == 2)
    #expect(saved.salt.count == 16)
    #expect(saved.salt == created.salt)
    #expect(saved.box.prefix(12) != created.box.prefix(12))
    for plaintext in [passphrase, source.name, source.path, record.relativePath, record.text] {
        #expect(!document.contains(plaintext))
    }
    for tag in ["script", "style"] {
        let start = try #require(document.range(of: "<\(tag)>"))
        let end = try #require(document.range(of: "</\(tag)>", range: start.upperBound..<document.endIndex))
        let bytes = Data(document[start.upperBound..<end.lowerBound].utf8)
        let hash = Data(SHA256.hash(data: bytes)).base64EncodedString()
        #expect(document.contains("\(tag)-src 'sha256-\(hash)'"))
    }
    let policyStart = try #require(document.range(of: "http-equiv=\"Content-Security-Policy\" content=\""))
    let policyEnd = try #require(document.range(of: "\"", range: policyStart.upperBound..<document.endIndex))
    let policy = document[policyStart.upperBound..<policyEnd.lowerBound]
    #expect(policy.contains("default-src 'none'"))
    #expect(!policy.contains("connect-src") || policy.contains("connect-src 'none'"))
    #expect(policy.contains("'wasm-unsafe-eval'"))
    #expect(!policy.contains("'unsafe-eval'"))

    var restored = Vault(folder: folder)
    #expect(restored.exists)
    #expect(throws: (any Error).self) { try restored.unlock(passphrase: "Incorrect passphrase") }
    let unlocked = try restored.unlock(passphrase: passphrase)
    #expect(unlocked.sources == [source])
    #expect(unlocked.records == [record])
    #expect(!unlocked.coverWhenInactive)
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

@Test func legacyVaultUnlockIsReadOnlyAndFirstSaveUpgradesItsEncryption() throws {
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

    #expect(throws: (any Error).self) { try vault.unlock(passphrase: "Incorrect passphrase") }
    #expect(try String(contentsOf: vault.indexURL, encoding: .utf8) == oldDocument)
    let contents = try vault.unlock(passphrase: "Legacy fixture passphrase")
    #expect(!contents.coverWhenInactive)
    #expect(contents.isDonationReminderDue(at: .now))
    #expect(try String(contentsOf: vault.indexURL, encoding: .utf8) == oldDocument)

    var stale = Vault(folder: folder)
    let staleContents = try stale.unlock(passphrase: "Legacy fixture passphrase")
    try vault.save(contents)
    let upgradedDocument = try String(contentsOf: vault.indexURL, encoding: .utf8)
    let upgraded = try StoredEnvelope(document: upgradedDocument)
    #expect(upgradedDocument.contains("bymyself.ai · Your Professional Dataset"))
    #expect(upgraded.version == 2)
    #expect(upgraded.salt != (try StoredEnvelope(document: oldDocument)).salt)
    #expect(throws: (any Error).self) { try stale.save(staleContents) }
    #expect(try String(contentsOf: vault.indexURL, encoding: .utf8) == upgradedDocument)
    #expect(try !vault.unlock(passphrase: "Legacy fixture passphrase").coverWhenInactive)
}

@Test func vaultOpensIndependentArgon2idAndAESGCMFixture() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let files = FileManager.default
    try files.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    var vault = Vault(folder: folder)
    // Derived with Node's Argon2id and AES-GCM using fixed synthetic inputs.
    let fixture = """
        <template id="vault-payload">{"version":2,"salt":"AAECAwQFBgcICQoLDA0ODw==","box":"KCkqKywtLi8wMTIz9Hq6e4CemlXc7/iA4po2I7wfep1Qp8mbtjLersUvXkbRJHEwxWBakgJgrNmFIMfShTvdOtl7LE9QGkyMBUblR/q28l2F+zIn1MzHv7en7731eI1bny/2bR6CoPuIhFwO2XM="}</template>
        """
    try fixture.write(to: vault.indexURL, atomically: true, encoding: .utf8)
    try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: vault.indexURL.path)

    let contents = try vault.unlock(passphrase: "Contexte indépendant 🔐")
    #expect(!contents.coverWhenInactive)
    #expect(contents.localInferenceEnabled == true)
    #expect(try String(contentsOf: vault.indexURL, encoding: .utf8) == fixture)

    let relabeled = fixture.replacingOccurrences(of: "\"version\":2", with: "\"version\":1")
    try relabeled.write(to: vault.indexURL, atomically: false, encoding: .utf8)
    #expect(throws: (any Error).self) { try vault.unlock(passphrase: "Contexte indépendant 🔐") }
    #expect(try String(contentsOf: vault.indexURL, encoding: .utf8) == relabeled)
}

@Test func donationReminderWaitsOneCalendarMonthAcrossVaultSessions() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let passphrase = "An example passphrase"
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(secondsFromGMT: 0))
    let openedAt = try #require(calendar.date(from: DateComponents(year: 2026, month: 1, day: 31, hour: 12)))
    let nextReminder = try #require(calendar.date(from: DateComponents(year: 2026, month: 2, day: 28, hour: 12)))

    var vault = Vault(folder: folder)
    var contents = try vault.create(passphrase: passphrase)
    #expect(contents.isDonationReminderDue(at: openedAt))
    contents.postponeDonationReminder(from: openedAt, calendar: calendar)
    try vault.save(contents)
    vault.lock()

    var reopened = Vault(folder: folder)
    let saved = try reopened.unlock(passphrase: passphrase)
    #expect(saved.donationHiddenUntil == nextReminder)
    #expect(!saved.isDonationReminderDue(at: nextReminder.addingTimeInterval(-1)))
    #expect(saved.isDonationReminderDue(at: nextReminder))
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
