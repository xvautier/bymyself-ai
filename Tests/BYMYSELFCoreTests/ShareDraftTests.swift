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
    let export = try draft.export(inVaultDirectory: folder)
    let listing = try jsonObject(at: export.listing)
    #expect(Set(listing.keys) == ["schema", "dataRelease", "mode", "title", "preview", "allowUpdates", "monthlyUSD"])
    #expect(listing["schema"] as? String == "bymyself-share-v1")
    #expect(listing["dataRelease"] as? String == "sellerApproval")
    #expect(listing["mode"] as? String == "subscription")
    #expect(listing["monthlyUSD"] as? String == "19.50")
    #expect(listing["allowUpdates"] as? Bool == true)
    #expect(listing["preview"] as? String == draft.preview)
    let listingText = try String(contentsOf: export.listing, encoding: .utf8)
    #expect(!listingText.contains(draft.records[0].text))

    let data = try jsonObject(at: export.data)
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
    for privateFile in [export.listing, export.data] {
        #expect(try files.attributesOfItem(atPath: privateFile.path)[.posixPermissions] as? Int == 0o600)
    }
    #expect(try Data(contentsOf: vault.indexURL) == encrypted)
    #expect(try draft.export(inVaultDirectory: folder).folder != export.folder)
}

@Test func shareDraftRequiresReviewAndValidTermsBeforeWritingAnything() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    var vault = Vault(folder: folder)
    _ = try vault.create(passphrase: "A local preview passphrase")
    var draft = reviewedDraft()
    draft.reviewed = false
    #expect(throws: (any Error).self) { try draft.export(inVaultDirectory: folder) }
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
    let export = try draft.export(inVaultDirectory: folder)
    let listing = try jsonObject(at: export.listing)
    #expect(listing["question"] as? String == draft.question)
    #expect(listing["monthlyUSD"] == nil)
    #expect(listing["allowUpdates"] as? Bool == false)
    let data = try jsonObject(at: export.data)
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
    #expect(throws: (any Error).self) { try reviewedDraft().export(inVaultDirectory: folder) }
    #expect(try files.contentsOfDirectory(atPath: outside.path).isEmpty)
    try files.removeItem(at: drafts)

    try files.createDirectory(at: drafts, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o755])
    #expect(throws: (any Error).self) { try reviewedDraft().export(inVaultDirectory: folder) }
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
