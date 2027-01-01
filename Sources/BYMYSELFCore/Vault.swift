import CommonCrypto
import CryptoKit
import Darwin
import Foundation

public struct VaultContents: Codable, Sendable {
    public var sources: [ScanSource]
    public var records: [InteractionRecord]
    public var coverWhenInactive: Bool
    // Preserve the legacy preference when opening and saving older vaults.
    public var donationHiddenUntil: Date?
    public var localInferenceEnabled: Bool?
    public var recordTags: [String: [String]]?
    /// The latest applied Qwen result or explicit no-message skip for this record.
    public var recordTagEngines: [String: String]?

    /// A missing key uses the recorded model result. An empty list is an
    /// explicit decision to keep a message unclassified.
    public var manualTopics: [String: [String]]?

    public func topics(for record: InteractionRecord) -> [String]? {
        manualTopics?[record.id] ?? recordTags?[record.id]
    }

    public var effectiveTopicMap: [String: [String]] {
        guard let manualTopics, !manualTopics.isEmpty else { return recordTags ?? [:] }
        return (recordTags ?? [:]).merging(manualTopics) { _, correction in correction }
    }

    // The record may have been refreshed while the editor was open. Corrections
    // change the display without rewriting evidence or evaluations.
    @discardableResult
    public mutating func setManualTopics(_ topics: [String]?, for record: InteractionRecord) -> Bool {
        guard let stored = records.first(where: { $0.id == record.id }),
              stored == record, stored.text.utf8.elementsEqual(record.text.utf8) else { return false }
        if let topics {
            guard topics.count <= 3, Set(topics).count == topics.count,
                  topics.allSatisfy(LocalTagger.availableTags.contains) else { return false }
            if manualTopics == nil { manualTopics = [:] }
            manualTopics?[record.id] = topics
        } else {
            manualTopics?.removeValue(forKey: record.id)
            if manualTopics?.isEmpty == true { manualTopics = nil }
        }
        return true
    }

    public mutating func discardTopicResults(forID id: String) {
        recordTags?.removeValue(forKey: id)
        recordTagEngines?.removeValue(forKey: id)
        manualTopics?.removeValue(forKey: id)
        if manualTopics?.isEmpty == true { manualTopics = nil }
    }

    public func classificationRecords(qwen: Bool, recheck: Bool = false) -> [InteractionRecord] {
        records.filter { record in
            guard manualTopics?[record.id] == nil else { return false }
            return recheck || (qwen ? needsQwen(record) : recordTags?[record.id] == nil)
        }
    }

    public func needsQwen(_ record: InteractionRecord) -> Bool {
        if manualTopics?[record.id] != nil { return false }
        if recordTagEngines?[record.id] == "qwen-skipped" { return false }
        return recordTagEngines?[record.id] != "qwen" || recordTags?[record.id] == nil
    }

    public mutating func applyQwen(_ event: LocalInferenceEvent) {
        guard event.isQwen, manualTopics?[event.recordID] == nil else { return }
        if inferenceEvents == nil { inferenceEvents = [] }
        inferenceEvents?.append(event)
        guard event.invalidOutput != true else { return }
        if recordTagEngines == nil { recordTagEngines = [:] }
        if event.skipped == true {
            recordTagEngines?[event.recordID] = "qwen-skipped"
            return
        }
        if recordTags == nil { recordTags = [:] }
        recordTags?[event.recordID] = event.tags
        recordTagEngines?[event.recordID] = "qwen"
        localInferenceEnabled = true
    }

    public var projectMatching: [String: ProjectMatch.State]?
    public var projects: [LocalProject]?
    public var recordProjects: [String: [UUID]]?
    public var inferenceEvents: [LocalInferenceEvent]?
    public var continuity: Continuity.State?
    public var projectBriefCache: [String: ProjectBrief.Cache]?
    public var projectEvidenceOverrides: [String: [String: Bool]]?
    public var historyFingerprints: [String]?
    public var shareCorrespondences: [ShareCorrespondence]?
    public var reviewedSourceSuggestions: [String]?

    public init(
        sources: [ScanSource] = [],
        records: [InteractionRecord] = [],
        coverWhenInactive: Bool = true,
        donationHiddenUntil: Date? = nil,
        localInferenceEnabled: Bool? = nil,
        recordTags: [String: [String]]? = nil,
        manualTopics: [String: [String]]? = nil,
        projects: [LocalProject]? = nil,
        recordProjects: [String: [UUID]]? = nil,
        inferenceEvents: [LocalInferenceEvent]? = nil,
        projectEvidenceOverrides: [String: [String: Bool]]? = nil,
        reviewedSourceSuggestions: [String]? = nil
    ) {
        self.sources = sources
        self.records = records
        self.coverWhenInactive = coverWhenInactive
        self.donationHiddenUntil = donationHiddenUntil
        self.localInferenceEnabled = localInferenceEnabled
        self.recordTags = recordTags
        self.manualTopics = manualTopics
        self.projects = projects
        self.recordProjects = recordProjects
        self.inferenceEvents = inferenceEvents
        self.projectEvidenceOverrides = projectEvidenceOverrides
        self.reviewedSourceSuggestions = reviewedSourceSuggestions
    }
}

enum CoreResources {
    static func url(forResource name: String, withExtension extensionName: String) -> URL? {
        let packagedResources = Bundle.main.url(forResource: "BYMYSELF_BYMYSELFCore", withExtension: "bundle")
            .flatMap { Bundle(url: $0) }
        return packagedResources?.url(forResource: name, withExtension: extensionName)
            ?? Bundle.module.url(forResource: name, withExtension: extensionName)
    }
}

public struct Vault {
    public static let minimumPassphraseLength = 12

    public let folder: URL
    private var session: Session?

    public init(folder: URL) {
        self.folder = folder
    }

    public var indexURL: URL { folder.appendingPathComponent(Self.indexName) }

    public var exists: Bool {
        var info = stat()
        return lstat(indexURL.path, &info) == 0
    }

    public mutating func create(passphrase: String) throws -> VaultContents {
        guard passphrase.count >= Self.minimumPassphraseLength else { throw VaultError.shortPassphrase }
        try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]
        )
        let salt = SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) }
        let key = try Self.deriveKey(passphrase, salt: salt)
        let contents = VaultContents()
        let document = try Self.makeDocument(contents, salt: salt, key: key)
        try withDirectory { directory in
            try Self.withWriteLock(directory) {
                try Self.write(document, in: directory, creating: true)
            }
        }
        session = Session(salt: salt, key: key, revision: SHA256.hash(data: document))
        return contents
    }

    public mutating func unlock(passphrase: String) throws -> VaultContents {
        lock()
        let document = try withDirectory { try Self.read(in: $0) }
        let envelope = try Self.readEnvelope(from: document)
        let key = try Self.deriveKey(passphrase, salt: envelope.salt)
        let plaintext: Data
        do {
            let box = try AES.GCM.SealedBox(combined: envelope.box)
            plaintext = try AES.GCM.open(box, using: key, authenticating: Self.context)
        } catch {
            throw VaultError.authentication
        }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        let contents = try decoder.decode(VaultContents.self, from: plaintext)
        session = Session(salt: envelope.salt, key: key, revision: SHA256.hash(data: document))
        return contents
    }

    public mutating func save(_ contents: VaultContents) throws {
        guard let session else { throw VaultError.locked }
        let document = try Self.makeDocument(contents, salt: session.salt, key: session.key)
        try withDirectory { directory in
            try Self.withWriteLock(directory) {
                let current = try Self.read(in: directory)
                guard SHA256.hash(data: current) == session.revision else { throw VaultError.changed }
                try Self.write(document, in: directory, creating: false)
            }
        }
        self.session?.revision = SHA256.hash(data: document)
    }

    public func checkRecipientPassphrase(_ passphrase: String) throws {
        guard let session else { throw VaultError.locked }
        guard try Self.deriveKey(passphrase, salt: session.salt) != session.key else {
            throw ShareDraftError.vaultPassphrase
        }
    }

    public mutating func lock() { session = nil }
}

extension Vault {
    static func deriveKey(_ passphrase: String, salt: Data) throws -> SymmetricKey {
        let password = passphrase.utf8CString
        let length = 32
        var key = Data(count: length)
        defer { key.resetBytes(in: key.indices) }
        let result = password.withUnsafeBufferPointer { passwordBytes in
            salt.withUnsafeBytes { saltBytes in
                key.withUnsafeMutableBytes { keyBytes in
                    CCKeyDerivationPBKDF(
                        CCPBKDFAlgorithm(kCCPBKDF2), passwordBytes.baseAddress, passwordBytes.count - 1,
                        saltBytes.bindMemory(to: UInt8.self).baseAddress, saltBytes.count,
                        CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), rounds,
                        keyBytes.bindMemory(to: UInt8.self).baseAddress, length
                    )
                }
            }
        }
        guard result == kCCSuccess else { throw VaultError.encryption }
        return SymmetricKey(data: key)
    }
}

private extension Vault {
    static let indexName = "index.html"
    static let marker = "<template id=\"vault-payload\">"
    // This is part of the original authenticated encryption format shared with previously saved vaults.
    static let context = Data("Coompose vault format 1".utf8)
    static let rounds: UInt32 = 600_000

    struct Session {
        let salt: Data
        let key: SymmetricKey
        var revision: SHA256Digest
    }

    struct Envelope: Codable {
        let version: Int
        let salt: Data
        let box: Data
    }

    static func makeDocument(_ contents: VaultContents, salt: Data, key: SymmetricKey) throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        var prepared = contents
        prepared.pruneBriefCache()
        var plaintext = try encoder.encode(prepared)
        // Keep the existing portable size budget available to the owner's records.
        if prepared.projectBriefCache != nil, plaintext.count > 64 * 1024 * 1024 {
            prepared.projectBriefCache = nil
            plaintext = try encoder.encode(prepared)
        }
        let sealed = try AES.GCM.seal(plaintext, using: key, authenticating: context)
        guard let box = sealed.combined else { throw VaultError.encryption }
        let envelope = try encoder.encode(Envelope(version: 1, salt: salt, box: box))
        let template = try VaultReader.template()
        guard let slot = template.range(of: marker + "</template>") else { throw VaultError.format }
        return Data(template.replacingCharacters(in: slot, with: marker + String(decoding: envelope, as: UTF8.self) + "</template>").utf8)
    }

    static func readEnvelope(from document: Data) throws -> Envelope {
        guard let start = document.range(of: Data(marker.utf8)),
              let end = document.range(of: Data("</template>".utf8), in: start.upperBound..<document.endIndex),
              let envelope = try? JSONDecoder().decode(Envelope.self, from: document[start.upperBound..<end.lowerBound]),
              envelope.version == 1, envelope.salt.count == 16, envelope.box.count >= 28 else {
            throw VaultError.format
        }
        return envelope
    }

    func withDirectory<Result>(_ action: (Int32) throws -> Result) throws -> Result {
        let directory = open(folder.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard directory >= 0 else { throw Self.fileError() }
        defer { close(directory) }
        try Self.requirePrivate(directory, kind: S_IFDIR)
        return try action(directory)
    }

    static func withWriteLock(_ directory: Int32, _ action: () throws -> Void) throws {
        while flock(directory, LOCK_EX) != 0 {
            if errno != EINTR { throw fileError() }
        }
        defer { flock(directory, LOCK_UN) }
        try action()
    }

    static func requirePrivate(_ descriptor: Int32, kind: mode_t) throws {
        var info = stat()
        guard fstat(descriptor, &info) == 0 else { throw fileError() }
        guard info.st_mode & S_IFMT == kind, info.st_uid == geteuid(), info.st_mode & 0o077 == 0 else {
            throw VaultError.permissions
        }
        if let acl = acl_get_fd_np(descriptor, ACL_TYPE_EXTENDED) {
            acl_free(UnsafeMutableRawPointer(acl))
            throw VaultError.permissions
        }
        // Darwin reports ENOENT when the file has no ACL and ENOTSUP on volumes without ACLs.
        guard errno == ENOENT || errno == ENOTSUP else { throw fileError() }
    }

    static func read(in directory: Int32) throws -> Data {
        let descriptor = openat(directory, indexName, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
        guard descriptor >= 0 else { throw fileError() }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        try requirePrivate(descriptor, kind: S_IFREG)
        return try handle.readToEnd() ?? Data()
    }

    static func write(_ document: Data, in directory: Int32, creating: Bool) throws {
        let temporary = ".index-\(UUID().uuidString).html"
        let descriptor = openat(directory, temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, mode_t(0o600))
        guard descriptor >= 0 else { throw fileError() }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        defer { unlinkat(directory, temporary, 0) }
        try requirePrivate(descriptor, kind: S_IFREG)
        try handle.write(contentsOf: document)
        try handle.synchronize()
        try handle.close()
        if creating {
            guard renameatx_np(directory, temporary, directory, indexName, UInt32(RENAME_EXCL)) == 0 else {
                if errno == EEXIST { throw VaultError.exists }
                throw fileError()
            }
        } else if renameat(directory, temporary, directory, indexName) != 0 {
            throw fileError()
        }
    }

    static func fileError() -> Error {
        if errno == ELOOP { return VaultError.permissions }
        return POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }
}

enum VaultError: LocalizedError {
    case shortPassphrase, exists, locked, format, authentication, encryption, permissions, changed

    var errorDescription: String? {
        switch self {
        case .shortPassphrase: "Use a passphrase with at least \(Vault.minimumPassphraseLength) characters."
        case .exists: "A dataset already exists in this folder."
        case .locked: "Unlock the dataset before making changes."
        case .format: "This file is not a supported bymyself.ai dataset."
        case .authentication: "The passphrase is incorrect or the dataset file is damaged."
        case .encryption: "The dataset could not be encrypted."
        case .permissions: "The dataset folder and index must be owned by you and private to your macOS account."
        case .changed: "The dataset changed while it was open. Lock and unlock it to reload the latest version."
        }
    }
}
