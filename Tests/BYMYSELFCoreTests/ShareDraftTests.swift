import BYMYSELFCore
import Foundation
import Testing

@Test func shareDraftSavesASeparateListingAndReviewedDataInPrivateFiles() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    var vault = Vault(folder: folder)
    _ = try vault.create(passphrase: "A local preview passphrase")
    let encrypted = try Data(contentsOf: vault.indexURL)

    var draft = reviewedDraft()
    draft.mode = .subscription
    draft.monthlyUSD = "019.5"
    draft.allowUpdates = true
    draft.question = "Unrelated question must stay out of a subscription listing"
    let export = try draft.export(inVaultDirectory: folder, protection: .plaintext(confirmed: true))
    let listing = try jsonObject(at: export.folder.appending(path: "listing.json"))
    #expect(Set(listing.keys) == ["schema", "dataRelease", "mode", "title", "preview", "allowUpdates", "monthlyUSD"])
    #expect(listing["schema"] as? String == "bymyself-share-v1")
    #expect(listing["dataRelease"] as? String == "sellerApproval")
    #expect(listing["mode"] as? String == "subscription")
    #expect(listing["monthlyUSD"] as? String == "19.50")
    #expect(listing["allowUpdates"] as? Bool == true)
    #expect(listing["preview"] as? String == draft.preview)
    let listingText = try String(contentsOf: export.folder.appending(path: "listing.json"), encoding: .utf8)
    #expect(!listingText.contains(draft.records[0].text))

    let data = try jsonObject(at: export.folder.appending(path: "data.json"))
    #expect(Set(data.keys) == ["schema", "records"])
    let records = try #require(data["records"] as? [[String: String]])
    #expect(records == [["role": "transcript", "text": "Reviewed example context"]])

    let files = FileManager.default
    let drafts = folder.appending(path: "Share Drafts")
    #expect(try files.contentsOfDirectory(atPath: drafts.path) == [export.folder.lastPathComponent])
    #expect(Set(try files.contentsOfDirectory(atPath: export.folder.path)) == ["data.json", "listing.json"])
    for directory in [drafts, export.folder] {
        #expect(try files.attributesOfItem(atPath: directory.path)[.posixPermissions] as? Int == 0o700)
    }
    for privateFile in [export.folder.appending(path: "listing.json"), export.folder.appending(path: "data.json")] {
        #expect(try files.attributesOfItem(atPath: privateFile.path)[.posixPermissions] as? Int == 0o600)
    }
    #expect(try Data(contentsOf: vault.indexURL) == encrypted)
    #expect(try draft.export(inVaultDirectory: folder, protection: .plaintext(confirmed: true)).folder != export.folder)
}

@Test func shareDraftRequiresReviewAndValidTermsBeforeWritingAnything() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    var vault = Vault(folder: folder)
    _ = try vault.create(passphrase: "A local preview passphrase")
    var draft = reviewedDraft()
    draft.reviewed = false
    #expect(throws: (any Error).self) { try draft.export(inVaultDirectory: folder, protection: .plaintext(confirmed: true)) }
    #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path) == ["index.html"])

    draft.reviewed = true
    draft.mode = .subscription
    for invalid in ["$19", "19.", "0", "-19", "1.999", "1e3", "banana"] {
        draft.monthlyUSD = invalid
        #expect(throws: (any Error).self) { try draft.validate() }
    }
    draft.monthlyUSD = "0.50"
    try draft.validate()

    draft.mode = .question
    draft.records = []
    draft.question = "How can I compare two hourly measurements?"
    let export = try draft.export(inVaultDirectory: folder, protection: .plaintext(confirmed: true))
    let listing = try jsonObject(at: export.folder.appending(path: "listing.json"))
    #expect(listing["question"] as? String == draft.question)
    #expect(listing["monthlyUSD"] == nil)
    #expect(listing["allowUpdates"] as? Bool == false)
    let data = try jsonObject(at: export.folder.appending(path: "data.json"))
    #expect((data["records"] as? [[String: String]])?.isEmpty == true)
}

@Test func shareDraftRedactionsSuggestRemovingObviousIdentifiers() {
    let input = #"Use writer@sample.invalid, +1 (204) 555-0198, https://example.invalid/private, /Users/demo/Log.txt, C:\Users\demo\Log.txt or 192.0.2.42. Keep the question."#
    let redacted = ShareDraft.redact(input)
    for removed in ["writer@sample.invalid", "204", "example.invalid", "/Users/demo", #"C:\Users\demo"#, "192.0.2.42"] {
        #expect(!redacted.contains(removed))
    }
    #expect(redacted.contains("Keep the question."))
}

@Test func shareDraftRejectsSymlinksAndPublicDraftDirectories() throws {
    let parent = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: parent) }
    let folder = parent.appending(path: "Vault")
    let outside = parent.appending(path: "Other folder")
    let files = FileManager.default
    var vault = Vault(folder: folder)
    _ = try vault.create(passphrase: "A local preview passphrase")
    try files.createDirectory(at: outside, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])

    let drafts = folder.appending(path: "Share Drafts")
    try files.createSymbolicLink(at: drafts, withDestinationURL: outside)
    #expect(throws: (any Error).self) { try reviewedDraft().export(inVaultDirectory: folder, protection: .plaintext(confirmed: true)) }
    #expect(try files.contentsOfDirectory(atPath: outside.path).isEmpty)
    try files.removeItem(at: drafts)

    try files.createDirectory(at: drafts, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o755])
    #expect(throws: (any Error).self) { try reviewedDraft().export(inVaultDirectory: folder, protection: .plaintext(confirmed: true)) }
    #expect(try files.contentsOfDirectory(atPath: drafts.path).isEmpty)
}

private func reviewedDraft() -> ShareDraft {
    var draft = ShareDraft()
    draft.title = "Measurement examples"
    draft.preview = "Two non-identifying examples of working with measurements."
    draft.records = [ShareDraftRecord(role: "private source name", text: "Reviewed example context")]
    draft.reviewed = true
    return draft
}

private func jsonObject(at url: URL) throws -> [String: Any] {
    try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
}

@Test func shareDraftSeparatesPrivateAliasesFromEncryptedRecipientPackage() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let owner = "Separate owner passphrase"
    let recipient = "Unique recipient passphrase"
    var vault = Vault(folder: folder)
    var contents = try vault.create(passphrase: owner)
    #expect(throws: (any Error).self) { try vault.checkRecipientPassphrase(owner) }
    try vault.checkRecipientPassphrase(recipient)

    var source = reviewedDraft()
    source.title = "Cedar Project"
    source.preview = "Use demo@sample.invalid about Cedar Project"
    source.mode = .question
    source.question = "Cedar Project?"
    source.records = [.init(role: "assistant", text: "Cedar Project and demo@sample.invalid, api_key=private-fixture")]
    let (prepared, privateTable) = source.prepareReview(useAliases: true, terms: ["Cedar Project"])
    let table = try #require(privateTable)
    #expect(table.entries.count == 2)
    #expect(Set(table.entries.map(\.original)) == ["Cedar Project", "demo@sample.invalid"])
    let alias = try #require(table.entries.first(where: { $0.original == "Cedar Project" })?.alias)
    #expect(prepared.title == alias)
    #expect(prepared.question == alias + "?")
    #expect(prepared.records[0].text.contains(alias))
    #expect(prepared.records[0].text.contains("[secret removed]"))
    #expect(source.title == "Cedar Project")
    #expect(!prepared.reviewed)
    let protection = ShareProtection.encrypted(passphrase: recipient)
    #expect(throws: (any Error).self) { try prepared.export(inVaultDirectory: folder, protection: protection) }
    var reviewed = prepared
    reviewed.reviewed = true
    #expect(throws: (any Error).self) { try reviewed.export(inVaultDirectory: folder, protection: .plaintext(confirmed: false)) }
    #expect(throws: (any Error).self) { try reviewed.export(inVaultDirectory: folder, protection: .encrypted(passphrase: "short")) }
    let fingerprint = String(repeating: "a", count: 64)
    contents.historyFingerprints = [fingerprint]
    contents.shareCorrespondences = [table]
    try vault.save(contents)
    vault.lock()
    #expect(try !String(contentsOf: vault.indexURL, encoding: .utf8).contains("Cedar Project"))
    let reopened = try vault.unlock(passphrase: owner)
    #expect(reopened.shareCorrespondences?.first?.entries.first?.original == "Cedar Project")
    #expect(reopened.historyFingerprints == [fingerprint])

    let exported = try reviewed.export(inVaultDirectory: folder, protection: protection)
    let file = try #require(exported.files.first)
    #expect(try FileManager.default.contentsOfDirectory(atPath: exported.folder.path) == ["share.bymyself.json"])
    let encrypted = try Data(contentsOf: file)
    #expect(!String(decoding: encrypted, as: UTF8.self).contains(alias))
    let json = try ShareDraft.readPackage(encrypted, passphrase: recipient)
    #expect(json.contains(alias))
    for excluded in ["Cedar Project", "demo@sample.invalid", "private-fixture", "shareCorrespondences", "original"] {
        #expect(!json.contains(excluded))
    }
    #expect(throws: (any Error).self) { try ShareDraft.readPackage(encrypted, passphrase: owner) }
    var envelope = try jsonObject(at: file)
    let encodedBox = try #require(envelope["box"] as? String)
    var box = try #require(Data(base64Encoded: encodedBox))
    box[box.count - 1] ^= 1
    envelope["box"] = box.base64EncodedString()
    let altered = try JSONSerialization.data(withJSONObject: envelope)
    #expect(throws: (any Error).self) { try ShareDraft.readPackage(altered, passphrase: recipient) }
}

@Test func shareDraftReadsIndependentPBKDF2AESGCMFixture() throws {
    // Generated with Node crypto using fixed salt/nonce exclusively for this interoperability vector.
    let fixture = #"{"schema":"bymyself-share-encrypted-v1","salt":"AQEBAQEBAQEBAQEBAQEBAQ==","box":"AgICAgICAgICAgIC7ueRZE9FIODdD+D+XfH0DK053XutnuQUBOH9u8LMmDOPXKwKVuEd/ikr+BLbnD1du75xH+pu5LSid2A4wQ3MpR8UgqIGPdFpBNcQeBLk4+M7+9+mRFi7af+Pat5Vj7u0uHaRJUFq24vFNs+5a3JZtBdAqzzpEgfCqSzGpEK65/r6UAvHBbbVX3WFekmbSz4j5j3JG5AM9tSS4nrYdyBgIOlGtbtcqQuXP6TgcFszw3EjOvyWdGQ2Bu4sr0WmflAd1x/AMWV7FYcdMZR6enktTui5Q5gZKopfYAHlglyrup8G6QcnOz3Vnl40NqG11PY/2x5dDzoBroSAD4em8+SQOC1HMWg="}"#
    let decoded = try ShareDraft.readPackage(Data(fixture.utf8), passphrase: "sample fixture passphrase")
    #expect(decoded.contains("Shared reference"))
}
