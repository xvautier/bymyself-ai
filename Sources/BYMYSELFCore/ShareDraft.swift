import CryptoKit
import Darwin
import Foundation

public struct ShareDraftRecord: Identifiable, Sendable {
    public let id = UUID()
    public let role: String
    public var text: String

    public init(role: String, text: String) {
        let normalized = role.lowercased()
        self.role = ["user", "assistant"].contains(normalized) ? normalized : "transcript"
        self.text = text
    }
}

public struct ShareDraftExport: Sendable {
    public let folder: URL
    public let files: [URL]
}

public struct ShareCorrespondence: Identifiable, Codable, Sendable {
    public struct Entry: Codable, Sendable {
        public let alias: String
        public let original: String
    }
    public let id: UUID
    public let title: String
    public let entries: [Entry]
}

public enum ShareProtection: Sendable {
    case encrypted(passphrase: String)
    case plaintext(confirmed: Bool)
}

public struct ShareDraft: Sendable {
    public enum Mode: String, CaseIterable, Identifiable, Sendable {
        case bid, subscription, question

        public var id: String { rawValue }

        public var title: String {
            switch self {
            case .bid: "One-time bids"
            case .subscription: "Monthly access"
            case .question: "Answer a question"
            }
        }
    }

    public var mode: Mode = .bid
    public var title = ""
    public var preview = ""
    public var question = ""
    public var monthlyUSD = "19.00"
    public var allowUpdates = false
    public var records: [ShareDraftRecord] = []
    public var reviewed = false

    public init() {}

    public static func redact(_ text: String) -> String {
        var filter = ShareTextFilter(useAliases: false, terms: [])
        return filter.apply(text)
    }

    /// Produce the exact fields shown for approval. Original terms never enter the recipient payload.
    public func prepareReview(useAliases: Bool, terms: [String]) -> (ShareDraft, ShareCorrespondence?) {
        var copy = self
        copy.reviewed = false
        var filter = ShareTextFilter(useAliases: useAliases, terms: terms)
        copy.title = filter.apply(title)
        copy.preview = filter.apply(preview)
        copy.question = mode == .question ? filter.apply(question) : ""
        copy.records = records.map { ShareDraftRecord(role: $0.role, text: filter.apply($0.text)) }
        let map = filter.entries.isEmpty ? nil : ShareCorrespondence(id: UUID(), title: copy.title, entries: filter.entries)
        return (copy, map)
    }

    public func validate() throws {
        _ = try reviewedMonthlyAmount()
    }

    public mutating func normalizeTermsForReview() throws {
        if let amount = try monthlyAmountValidatingFields() { monthlyUSD = amount }
    }

    public func export(inVaultDirectory vault: URL, protection: ShareProtection) throws -> ShareDraftExport {
        let amount = try reviewedMonthlyAmount()
        let listing = Listing(
            mode: mode.rawValue, title: title, preview: preview, allowUpdates: allowUpdates,
            question: mode == .question ? question : nil, monthlyUSD: amount
        )
        let data = Dataset(records: records.map { ReviewedRecord(role: $0.role, text: $0.text) })
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let files: [(String, Data)]
        switch protection {
        case .encrypted(let passphrase):
            guard passphrase.count >= Vault.minimumPassphraseLength else { throw ShareDraftError.shortPassphrase }
            let payload = try JSONEncoder().encode(Payload(listing: listing, data: data))
            guard payload.count <= Self.maxPayload else { throw ShareDraftError.packageTooLarge }
            let salt = SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) }
            let key = try Vault.deriveKey(passphrase, salt: salt)
            let sealed = try AES.GCM.seal(payload, using: key, authenticating: Data(Self.packageSchema.utf8))
            guard let box = sealed.combined else { throw ShareDraftError.invalidPackage }
            let envelope = Envelope(schema: Self.packageSchema, salt: salt, box: box)
            files = [("share.bymyself.json", try JSONEncoder().encode(envelope))]
        case .plaintext(let confirmed):
            guard confirmed else { throw ShareDraftError.plaintextWarning }
            files = [(Self.listingName, try encoder.encode(listing)), (Self.dataName, try encoder.encode(data))]
        }
        return try Self.writeExport(files, inVaultDirectory: vault)
    }

    public static func readPackage(_ encoded: Data, passphrase: String) throws -> String {
        guard encoded.count <= maxPackageBytes,
              let envelope = try? JSONDecoder().decode(Envelope.self, from: encoded),
              envelope.schema == packageSchema, envelope.salt.count == 16,
              envelope.box.count >= 28, envelope.box.count <= maxPayload + 28 else { throw ShareDraftError.invalidPackage }
        let key = try Vault.deriveKey(passphrase, salt: envelope.salt)
        guard let box = try? AES.GCM.SealedBox(combined: envelope.box),
              let plaintext = try? AES.GCM.open(box, using: key, authenticating: Data(packageSchema.utf8)),
              let payload = try? JSONDecoder().decode(Payload.self, from: plaintext),
              payload.listing.schema == schema, payload.data.schema == schema,
              payload.listing.dataRelease == "sellerApproval" else { throw ShareDraftError.invalidPackage }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return String(decoding: try encoder.encode(payload), as: UTF8.self)
    }

    public static let maxPackageBytes = 96 * 1024 * 1024

}

private extension ShareDraft {
    static let schema = "bymyself-share-v1"
    static let draftsName = "Share Drafts"
    static let listingName = "listing.json"
    static let dataName = "data.json"
    static let directoryFlags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC

    static let packageSchema = "bymyself-share-encrypted-v1"
    static let maxPayload = 64 * 1024 * 1024

    struct Envelope: Codable {
        let schema: String
        let salt: Data
        let box: Data
    }

    struct Payload: Codable {
        let listing: Listing
        let data: Dataset
    }

    struct Listing: Codable {
        var schema = ShareDraft.schema
        var dataRelease = "sellerApproval"
        let mode: String
        let title: String
        let preview: String
        let allowUpdates: Bool
        let question: String?
        let monthlyUSD: String?
    }

    struct Dataset: Codable {
        var schema = ShareDraft.schema
        let records: [ReviewedRecord]
    }

    struct ReviewedRecord: Codable {
        let role: String
        let text: String
    }

    func reviewedMonthlyAmount() throws -> String? {
        guard reviewed else { throw ShareDraftError.reviewRequired }
        return try monthlyAmountValidatingFields()
    }

    func monthlyAmountValidatingFields() throws -> String? {
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw ShareDraftError.missingTitle
        }
        guard !preview.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw ShareDraftError.missingPreview
        }
        if mode == .question {
            guard !question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                throw ShareDraftError.missingQuestion
            }
        } else if records.isEmpty {
            throw ShareDraftError.missingRecords
        }
        guard records.allSatisfy({ !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else {
            throw ShareDraftError.emptyRecord
        }
        guard mode == .subscription else { return nil }

        let amount = monthlyUSD.trimmingCharacters(in: .whitespacesAndNewlines)
        guard amount.range(of: #"\A[0-9]+(?:\.[0-9]{1,2})?\z"#, options: .regularExpression) != nil else {
            throw ShareDraftError.invalidPrice
        }
        let parts = amount.split(separator: ".")
        let dollars = parts[0].drop(while: { $0 == "0" })
        let fraction = parts.count == 2 ? String(parts[1]).padding(toLength: 2, withPad: "0", startingAt: 0) : "00"
        guard !dollars.isEmpty || fraction != "00" else { throw ShareDraftError.invalidPrice }
        return "\(dollars.isEmpty ? "0" : String(dollars)).\(fraction)"
    }

    static func writeExport(_ files: [(String, Data)], inVaultDirectory vault: URL) throws -> ShareDraftExport {
        guard vault.isFileURL else { throw ShareDraftError.privateDirectoryRequired }
        let vaultDescriptor = open(vault.path, directoryFlags)
        guard vaultDescriptor >= 0 else { throw fileError() }
        defer { close(vaultDescriptor) }
        try requirePrivate(vaultDescriptor, kind: S_IFDIR)
        try requireLocal(vaultDescriptor)

        let index = openat(vaultDescriptor, "index.html", O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
        guard index >= 0 else { throw fileError() }
        defer { close(index) }
        try requirePrivate(index, kind: S_IFREG)

        if mkdirat(vaultDescriptor, draftsName, 0o700) != 0 && errno != EEXIST { throw fileError() }
        let drafts = openat(vaultDescriptor, draftsName, directoryFlags)
        guard drafts >= 0 else { throw fileError() }
        defer { close(drafts) }
        try requirePrivate(drafts, kind: S_IFDIR)
        try requireLocal(drafts)

        let draftID = UUID().uuidString
        let temporary = ".staged-\(draftID)"
        let name = "Draft \(draftID)"
        guard mkdirat(drafts, temporary, 0o700) == 0 else { throw fileError() }
        defer { unlinkat(drafts, temporary, AT_REMOVEDIR) }
        let staging = openat(drafts, temporary, directoryFlags)
        guard staging >= 0 else { throw fileError() }
        defer { close(staging) }
        try requirePrivate(staging, kind: S_IFDIR)

        var published = false
        defer {
            if !published {
                for (filename, _) in files { unlinkat(staging, filename, 0) }
            }
        }
        for (filename, bytes) in files { try write(bytes, named: filename, in: staging) }
        try Task.checkCancellation()
        guard renameatx_np(drafts, temporary, drafts, name, UInt32(RENAME_EXCL)) == 0 else {
            throw fileError()
        }
        published = true

        let result = vault.appendingPathComponent(draftsName, isDirectory: true)
            .appendingPathComponent(name, isDirectory: true)
        return ShareDraftExport(folder: result, files: files.map { result.appendingPathComponent($0.0) })
    }

    static func write(_ data: Data, named name: String, in directory: Int32) throws {
        let descriptor = openat(directory, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, mode_t(0o600))
        guard descriptor >= 0 else { throw fileError() }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        try requirePrivate(descriptor, kind: S_IFREG)
        try handle.write(contentsOf: data)
        try handle.synchronize()
        try handle.close()
    }

    static func requirePrivate(_ descriptor: Int32, kind: mode_t) throws {
        var info = stat()
        guard fstat(descriptor, &info) == 0 else { throw fileError() }
        guard info.st_mode & S_IFMT == kind, info.st_uid == geteuid(), info.st_mode & 0o077 == 0 else {
            throw ShareDraftError.privateDirectoryRequired
        }
        if let acl = acl_get_fd_np(descriptor, ACL_TYPE_EXTENDED) {
            acl_free(UnsafeMutableRawPointer(acl))
            throw ShareDraftError.privateDirectoryRequired
        }
        guard errno == ENOENT || errno == ENOTSUP else { throw fileError() }
    }

    static func requireLocal(_ descriptor: Int32) throws {
        var volume = statfs()
        guard fstatfs(descriptor, &volume) == 0, volume.f_flags & UInt32(MNT_LOCAL) != 0 else {
            throw ShareDraftError.privateDirectoryRequired
        }
    }

    static func fileError() -> ShareDraftError {
        errno == ELOOP || errno == ENOTDIR ? .privateDirectoryRequired : .writeFailed
    }
}

enum ShareDraftError: LocalizedError {
    case reviewRequired, missingTitle, missingPreview, missingQuestion, missingRecords, emptyRecord, invalidPrice
    case shortPassphrase, vaultPassphrase, invalidPackage, packageTooLarge, plaintextWarning
    case privateDirectoryRequired, writeFailed

    var errorDescription: String? {
        switch self {
        case .shortPassphrase: "Use a separate recipient passphrase of at least 12 characters."
        case .vaultPassphrase: "Choose a recipient passphrase different from your vault passphrase."
        case .invalidPackage: "The passphrase is incorrect or the encrypted sharing package is invalid."
        case .packageTooLarge: "Choose fewer records for this sharing package."
        case .plaintextWarning: "Confirm that you want to save unencrypted files outside the vault."
        case .reviewRequired: "Review and approve the exact text before saving."
        case .missingTitle: "Add a title for the listing."
        case .missingPreview: "Add a preview for the listing."
        case .missingQuestion: "Write the question you want answered."
        case .missingRecords: "Choose at least one reviewed record for this offer."
        case .emptyRecord: "Enter reviewed text for each selected record, or remove the empty records."
        case .invalidPrice: "Enter a positive monthly price in USD with up to two decimal places."
        case .privateDirectoryRequired: "The draft needs a private, local vault folder."
        case .writeFailed: "The local draft could not be saved. Check that your vault folder is writable."
        }
    }
}
