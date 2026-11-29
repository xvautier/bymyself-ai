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
    public let listing: URL
    public let data: URL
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

    /// Suggest redactions for common identifiers, while keeping the result editable for review.
    public static func redact(_ text: String) -> String {
        redactions.reduce(text) { value, redaction in
            value.replacingOccurrences(of: redaction.pattern, with: redaction.label, options: .regularExpression)
        }
    }

    public func validate() throws {
        _ = try reviewedMonthlyAmount()
    }

    public func export(inVaultDirectory vault: URL) throws -> ShareDraftExport {
        let amount = try reviewedMonthlyAmount()
        let listing = Listing(
            mode: mode.rawValue, title: title, preview: preview, allowUpdates: allowUpdates,
            question: mode == .question ? question : nil, monthlyUSD: amount
        )
        let data = Dataset(records: records.map { ReviewedRecord(role: $0.role, text: $0.text) })
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return try Self.writeExport(
            listing: encoder.encode(listing), data: encoder.encode(data), inVaultDirectory: vault
        )
    }
}

private extension ShareDraft {
    static let schema = "bymyself-share-v1"
    static let draftsName = "Share Drafts"
    static let listingName = "listing.json"
    static let dataName = "data.json"
    static let directoryFlags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC

    static let redactions: [(pattern: String, label: String)] = [
        (#"(?i)\b(?:(?:https?|ftp|file)://|www\.)[^\s<>"'\x60]+"#, "[link removed]"),
        (#"(?i)\b[A-Z0-9._%+\-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b"#, "[email removed]"),
        (#"(?i)(?<![\w/])(?:~/|/(?:Users|home|Volumes|private|tmp|var|Applications|opt|etc|mnt|workspace)/|[a-z]:[\\/]|\\\\)[^\s<>"'\x60]*"#, "[path removed]"),
        (#"(?<![\w])(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?![\w])"#, "[IP address removed]"),
        (#"(?<![\w])(?:\+?[0-9]{1,3}[ .-]?)?(?:\([0-9]{2,4}\)|[0-9]{2,4})[ .-][0-9]{2,4}[ .-][0-9]{3,4}(?![\w])"#, "[phone removed]"),
    ]

    struct Listing: Encodable {
        let schema = ShareDraft.schema
        let dataRelease = "sellerApproval"
        let mode: String
        let title: String
        let preview: String
        let allowUpdates: Bool
        let question: String?
        let monthlyUSD: String?
    }

    struct Dataset: Encodable {
        let schema = ShareDraft.schema
        let records: [ReviewedRecord]
    }

    struct ReviewedRecord: Encodable {
        let role: String
        let text: String
    }

    func reviewedMonthlyAmount() throws -> String? {
        guard reviewed else { throw ShareDraftError.reviewRequired }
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

    static func writeExport(listing: Data, data: Data, inVaultDirectory vault: URL) throws -> ShareDraftExport {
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
                unlinkat(staging, listingName, 0)
                unlinkat(staging, dataName, 0)
            }
        }
        try write(listing, named: listingName, in: staging)
        try write(data, named: dataName, in: staging)
        guard renameatx_np(drafts, temporary, drafts, name, UInt32(RENAME_EXCL)) == 0 else {
            throw fileError()
        }
        published = true

        let result = vault.appendingPathComponent(draftsName, isDirectory: true)
            .appendingPathComponent(name, isDirectory: true)
        return ShareDraftExport(folder: result, listing: result.appendingPathComponent(listingName),
                                data: result.appendingPathComponent(dataName))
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

private enum ShareDraftError: LocalizedError {
    case reviewRequired, missingTitle, missingPreview, missingQuestion, missingRecords, emptyRecord, invalidPrice
    case privateDirectoryRequired, writeFailed

    var errorDescription: String? {
        switch self {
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
