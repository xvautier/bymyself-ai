import CryptoKit
import Darwin
import Foundation

public enum SourceKind: String, Codable, CaseIterable, Sendable, Identifiable {
    case codex
    case claudeCode
    case geminiCLI
    case githubCopilotCLI
    case antigravity
    case genericFolder
    case fullImport

    public var id: String { rawValue }

    public static let automaticProviders: [SourceKind] = [.codex, .claudeCode, .geminiCLI, .githubCopilotCLI, .antigravity]

    public var title: String {
        switch self {
        case .codex: "Codex"
        case .claudeCode: "Claude Code"
        case .geminiCLI: "Gemini CLI"
        case .githubCopilotCLI: "GitHub Copilot CLI"
        case .antigravity: "Antigravity"
        case .genericFolder: "Transcript folder"
        case .fullImport: "Full Import"
        }
    }

    public var folderHint: String {
        switch self {
        case .codex: "Choose ~/.codex/sessions or ~/.codex/archived_sessions."
        case .claudeCode: "Choose ~/.claude/projects or one project folder inside it."
        case .geminiCLI: "Choose ~/.gemini/tmp."
        case .githubCopilotCLI: "Choose ~/.copilot/session-state."
        case .antigravity: "Choose brain under ~/.gemini/antigravity, antigravity-cli, or antigravity-ide."
        case .genericFolder: "Choose a folder with TXT, Markdown, or structured JSON and JSONL transcripts."
        case .fullImport: "Choose local folders to detect AI transcripts, structured exports, and plain text."
        }
    }
}

public struct ScanSource: Codable, Sendable, Identifiable, Equatable {
    public let id: UUID
    public var name: String
    public var path: String
    public var bookmark: Data?
    public var kind: SourceKind
    public var isAutomatic: Bool
    public var additionalPaths: [String]

    public init(
        id: UUID = UUID(), name: String, path: String, bookmark: Data? = nil, kind: SourceKind,
        isAutomatic: Bool = false, additionalPaths: [String] = []
    ) {
        self.id = id
        self.name = name
        self.path = path
        self.bookmark = bookmark
        self.kind = kind
        self.isAutomatic = isAutomatic
        self.additionalPaths = additionalPaths
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, path, bookmark, kind, fullImport, transcriptKind, isAutomatic, additionalPaths
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(UUID.self, forKey: .id)
        name = try values.decode(String.self, forKey: .name)
        path = try values.decode(String.self, forKey: .path)
        bookmark = try values.decodeIfPresent(Data.self, forKey: .bookmark)
        let storedKind = try values.decode(SourceKind.self, forKey: .kind)
        let fullImport = try values.decodeIfPresent(Bool.self, forKey: .fullImport) ?? false
        let transcriptKind = try values.decodeIfPresent(String.self, forKey: .transcriptKind).flatMap(SourceKind.init(rawValue:))
        if storedKind == .genericFolder, fullImport {
            kind = .fullImport
        } else if storedKind == .genericFolder, let transcriptKind, SourceKind.automaticProviders.contains(transcriptKind) {
            kind = transcriptKind
        } else {
            kind = storedKind
        }
        isAutomatic = try values.decodeIfPresent(Bool.self, forKey: .isAutomatic) ?? false
        additionalPaths = try values.decodeIfPresent([String].self, forKey: .additionalPaths) ?? []
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(id, forKey: .id)
        try values.encode(name, forKey: .name)
        try values.encode(path, forKey: .path)
        try values.encodeIfPresent(bookmark, forKey: .bookmark)
        // Older readers can open the vault and treat this source as a transcript folder.
        let usesTranscriptKind = kind == .geminiCLI || kind == .githubCopilotCLI
        try values.encode(kind == .fullImport || usesTranscriptKind ? SourceKind.genericFolder : kind, forKey: .kind)
        if kind == .fullImport { try values.encode(true, forKey: .fullImport) }
        if usesTranscriptKind { try values.encode(kind.rawValue, forKey: .transcriptKind) }
        if isAutomatic { try values.encode(true, forKey: .isAutomatic) }
        if !additionalPaths.isEmpty { try values.encode(additionalPaths, forKey: .additionalPaths) }
    }

    public static func authorized(folder: URL, kind: SourceKind) throws -> ScanSource {
        try LocalScanner.withoutCloudDownloads {
            let startedAccess = folder.startAccessingSecurityScopedResource()
            defer { if startedAccess { folder.stopAccessingSecurityScopedResource() } }
            let validated = try LocalScanner.validatedFolder(folder)
            let bookmark = try folder.bookmarkData(options: [.withSecurityScope, .securityScopeAllowOnlyReadAccess])
            return ScanSource(name: validated.lastPathComponent, path: validated.path, bookmark: bookmark, kind: kind)
        }
    }
}

public struct InteractionRecord: Codable, Sendable, Identifiable, Equatable {
    public let id: String
    public let sourceID: UUID
    public let sourceName: String
    public let relativePath: String
    public let role: String
    public let text: String
    public let timestamp: Date?
    /// A leaf folder from the conversation metadata, never a path to follow.
    public let projectHint: String?
    /// Opaque key for explicitly reviewed revisions imported in portable or desktop.
    public let importAnchor: String?

    public init(
        id: String, sourceID: UUID, sourceName: String, relativePath: String, role: String, text: String,
        timestamp: Date?, projectHint: String? = nil, importAnchor: String? = nil
    ) {
        self.id = id
        self.sourceID = sourceID
        self.sourceName = sourceName
        self.relativePath = relativePath
        self.role = role
        self.text = text
        self.timestamp = timestamp
        self.projectHint = projectHint
        self.importAnchor = importAnchor
    }
}

public struct ScanResult: Sendable {
    public let records: [InteractionRecord]
    public let warnings: [String]
}

public enum ScanSourceError: LocalizedError {
    case unavailableFolder
    case lostAuthorization
    case nonLocalFolder
    case offlineReadUnavailable

    public var errorDescription: String? {
        switch self {
        case .unavailableFolder: "The selected folder is unavailable."
        case .lostAuthorization: "Mac access to this folder expired. Choose the folder again to resume scanning."
        case .nonLocalFolder: "Choose a folder on a local volume outside cloud storage."
        case .offlineReadUnavailable: "macOS could not enable offline-only folder access."
        }
    }
}

public enum LocalScanner {
    private static let entryLimit = 50_000
    private static let depthLimit = 24
    private static let recordLimit = 10_000
    private static let textLimit = 20 * 1_024 * 1_024
    private static let sourceReadLimit = 256 * 1_024 * 1_024
    private static let fileReadLimit = 96 * 1_024 * 1_024
    private static let lineLimit = 4 * 1_024 * 1_024
    private static let maximumWarnings = 20

    public static func scan(_ source: ScanSource, excludingFolder: URL? = nil) throws -> ScanResult {
        try withoutCloudDownloads {
            var budget = ScanBudget()
            var records: [InteractionRecord] = []
            var warnings: [String] = []
            var readable = false
            var firstError: Error?
            let additionalPaths = source.isAutomatic && source.bookmark == nil ? source.additionalPaths : []
            for path in [source.path] + additionalPaths {
                if budget.exhausted { break }
                do {
                    let result = try scanLocal(source, path: path, excludingFolder: excludingFolder, budget: &budget)
                    records.append(contentsOf: result.records)
                    warnings.append(contentsOf: result.warnings)
                    readable = true
                } catch is CancellationError {
                    throw CancellationError()
                } catch {
                    firstError = firstError ?? error
                    warnings.append("Could not read \(URL(fileURLWithPath: path).lastPathComponent).")
                }
            }
            if !readable, let firstError { throw firstError }
            if budget.exhausted {
                warnings.append(source.isAutomatic
                    ? "This history exceeds the scan size limit. Some conversations were skipped."
                    : "This scan reached its size limit. Choose a smaller folder to import more.")
            }
            return ScanResult(records: records, warnings: warnings)
        }
    }

    private struct ScanBudget {
        var entryCount = 0
        var recordIDs: Set<String> = []
        var textRemaining = textLimit
        var bytesRemaining = sourceReadLimit

        var exhausted: Bool {
            entryCount >= entryLimit || recordIDs.count >= recordLimit || textRemaining <= 0 || bytesRemaining <= 0
        }
    }

    static func withoutCloudDownloads<T>(_ work: () throws -> T) throws -> T {
        // Dataless File Provider directories can otherwise materialize during enumeration.
        let ioType = IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES
        let scope = IOPOL_SCOPE_THREAD
        let previous = getiopolicy_np(ioType, scope)
        guard previous >= 0, setiopolicy_np(ioType, scope, IOPOL_MATERIALIZE_DATALESS_FILES_OFF) == 0 else {
            throw ScanSourceError.offlineReadUnavailable
        }
        defer { setiopolicy_np(ioType, scope, previous) }
        return try work()
    }

    private static func scanLocal(
        _ source: ScanSource, path: String, excludingFolder: URL?, budget: inout ScanBudget
    ) throws -> ScanResult {
        let folder: URL
        if let bookmark = source.bookmark {
            var stale = false
            guard let resolved = try? URL(
                resolvingBookmarkData: bookmark, options: [.withSecurityScope, .withoutUI, .withoutMounting],
                relativeTo: nil, bookmarkDataIsStale: &stale
            ), !stale, resolved.startAccessingSecurityScopedResource() else {
                throw ScanSourceError.lostAuthorization
            }
            folder = resolved
        } else {
            // Explicit path sources let local callers use the scanner without an app-sandbox bookmark.
            folder = URL(fileURLWithPath: path, isDirectory: true)
        }
        defer { if source.bookmark != nil { folder.stopAccessingSecurityScopedResource() } }

        try Task.checkCancellation()
        let root = try validatedFolder(folder)
        let excludedParts = excludingFolder.map { location in
            let url = location.standardizedFileURL
            guard let canonical = realpath(url.path, nil) else { return url.pathComponents }
            defer { free(canonical) }
            return URL(fileURLWithPath: String(cString: canonical), isDirectory: true).pathComponents
        }
        if let excludedParts, root.pathComponents.starts(with: excludedParts) {
            return ScanResult(records: [], warnings: [])
        }
        let rootFD = open(root.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard rootFD >= 0 else { throw ScanSourceError.unavailableFolder }
        defer { close(rootFD) }

        var rootStat = stat()
        var volume = statfs()
        guard fstat(rootFD, &rootStat) == 0 else { throw ScanSourceError.unavailableFolder }
        guard fstatfs(rootFD, &volume) == 0, volume.f_flags & UInt32(MNT_LOCAL) != 0 else {
            throw ScanSourceError.nonLocalFolder
        }

        let keys: Set<URLResourceKey> = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey,
            .isHiddenKey, .isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey, .volumeIsLocalKey]
        var warnings: [String] = []
        var omittedWarnings = 0
        func warn(_ message: String) {
            if warnings.count < maximumWarnings {
                warnings.append(message)
            } else {
                omittedWarnings += 1
            }
        }

        guard let entries = FileManager.default.enumerator(
            at: root, includingPropertiesForKeys: Array(keys), options: [.skipsPackageDescendants],
            errorHandler: { url, _ in
                warn("Could not read \(url.lastPathComponent).")
                return true
            }
        ) else { throw ScanSourceError.unavailableFolder }

        let rootParts = root.pathComponents
        let dates = ScanDates()
        var records: [InteractionRecord] = []
        let includesRoot = source.isAutomatic && (source.kind == .codex || source.kind == .antigravity)
        let rootName = source.kind == .antigravity ? root.deletingLastPathComponent().lastPathComponent : root.lastPathComponent

        for case let entry as URL in entries {
            try Task.checkCancellation()
            if budget.exhausted { break }
            budget.entryCount += 1

            let entryParts = entry.pathComponents
            guard entryParts.starts(with: rootParts), entryParts.count > rootParts.count else {
                entries.skipDescendants()
                continue
            }
            if let excludedParts, entryParts.starts(with: excludedParts) {
                entries.skipDescendants()
                continue
            }
            let parts = Array(entryParts.dropFirst(rootParts.count))
            let relative = (includesRoot ? [rootName] + parts : parts).joined(separator: "/")
            guard let properties = try? entry.resourceValues(forKeys: keys) else {
                warn("Could not inspect \(relative).")
                entries.skipDescendants()
                continue
            }
            if properties.isSymbolicLink == true || isCloudStorage(entry)
                || (source.kind == .fullImport && properties.isDirectory == true && properties.volumeIsLocal != true) {
                entries.skipDescendants()
                continue
            }
            if parts.count > depthLimit {
                warn("Skipped \(relative) because it exceeds the maximum folder depth.")
                entries.skipDescendants()
                continue
            }
            let hidden = properties.isHidden == true || entry.lastPathComponent.hasPrefix(".")
            let kind: SourceKind
            if source.kind == .fullImport {
                guard let detected = fullImportKind(entryParts, isDirectory: properties.isDirectory == true, hidden: hidden) else {
                    entries.skipDescendants()
                    continue
                }
                kind = detected
            } else if hidden, !(source.kind == .antigravity && entry.lastPathComponent == ".system_generated") {
                entries.skipDescendants()
                continue
            } else {
                kind = source.kind
            }
            if source.isAutomatic || source.kind == .geminiCLI || source.kind == .githubCopilotCLI {
                guard isTranscriptPath(parts, kind: kind, isDirectory: properties.isDirectory == true) else {
                    entries.skipDescendants()
                    continue
                }
            }
            guard properties.isRegularFile == true, matches(parts, kind: kind) else { continue }
            if kind == .geminiCLI, entry.pathExtension.lowercased() == "json" {
                let current = entry.deletingPathExtension().appendingPathExtension("jsonl")
                if let currentProperties = try? current.resourceValues(forKeys: keys),
                   currentProperties.isRegularFile == true, currentProperties.isSymbolicLink != true {
                    continue
                }
            }
            if properties.isUbiquitousItem == true, properties.ubiquitousItemDownloadingStatus != .current {
                warn("Skipped \(relative) because the file is not available offline.")
                continue
            }

            let file: FileHandle
            do {
                file = try openRegularFile(parts, rootFD: rootFD, device: rootStat.st_dev)
            } catch {
                warn("Could not open \(relative) as a local file.")
                continue
            }

            do {
                defer { try? file.close() }
                let remainingRecords = recordLimit - budget.recordIDs.count
                let outcome = try read(
                    file, kind: kind, extension: entry.pathExtension.lowercased(), dates: dates,
                    textLimit: budget.textRemaining, recordLimit: remainingRecords, bytesRemaining: &budget.bytesRemaining
                )
                if outcome.limited { warn("Part of \(relative) exceeded the scan limits.") }
                if outcome.invalidLines > 0 { warn("Skipped \(outcome.invalidLines) unreadable lines in \(relative).") }

                for message in outcome.messages {
                    // Codex moves these globally named files between active and archived sessions.
                    let identityPath: String
                    if message.equivalentCodexFormat != nil && entry.lastPathComponent.hasPrefix("rollout-") {
                        identityPath = entry.lastPathComponent
                    } else if kind == .geminiCLI {
                        // Gemini keeps the same session filename and message IDs when migrating JSON to JSONL.
                        identityPath = (relative as NSString).deletingPathExtension
                    } else {
                        identityPath = relative
                    }
                    let identity = "\(source.id.uuidString)\u{0}\(identityPath)\u{0}\(message.key)"
                    let id = SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
                    guard budget.recordIDs.insert(id).inserted else { continue }
                    budget.textRemaining -= message.text.utf8.count
                    records.append(InteractionRecord(
                        id: id, sourceID: source.id, sourceName: source.name, relativePath: relative,
                        role: message.role, text: message.text, timestamp: message.timestamp,
                        projectHint: outcome.projectHint
                    ))
                }
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                warn("Could not read \(relative) as a transcript.")
            }
        }

        if omittedWarnings > 0 { warnings.append("\(omittedWarnings) additional files or folders were skipped.") }
        return ScanResult(records: records, warnings: warnings)
    }

    static func validatedFolder(_ folder: URL) throws -> URL {
        let root = folder.standardizedFileURL
        if isCloudStorage(root) { throw ScanSourceError.nonLocalFolder }
        guard root.isFileURL,
              let properties = try? root.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey, .volumeIsLocalKey]),
              properties.isDirectory == true, properties.isSymbolicLink != true else {
            throw ScanSourceError.unavailableFolder
        }
        guard let resolved = realpath(root.path, nil) else { throw ScanSourceError.unavailableFolder }
        defer { free(resolved) }
        let canonicalRoot = URL(fileURLWithPath: String(cString: resolved), isDirectory: true)
        guard properties.volumeIsLocal == true, !isCloudStorage(canonicalRoot) else {
            throw ScanSourceError.nonLocalFolder
        }
        return canonicalRoot
    }

    static func isCloudStorage(_ url: URL) -> Bool {
        let parts = url.pathComponents
        return zip(parts, parts.dropFirst()).contains { parent, child in
            parent.lowercased() == "library" && ["cloudstorage", "mobile documents"].contains(child.lowercased())
        }
    }

    private static func fullImportKind(_ path: [String], isDirectory: Bool, hidden: Bool) -> SourceKind? {
        guard let index = path.firstIndex(where: { [".codex", ".claude", ".gemini", ".copilot", ".system_generated"].contains($0) }) else {
            return hidden ? nil : .fullImport
        }
        let descendants = path.suffix(from: index + 1)
        switch path[index] {
        case ".codex":
            if descendants.isEmpty { return isDirectory ? .codex : nil }
            guard let first = descendants.first, ["sessions", "archived_sessions"].contains(first) else { return nil }
            return hidden ? nil : .codex
        case ".claude":
            if descendants.isEmpty { return isDirectory ? .claudeCode : nil }
            guard descendants.first == "projects" else { return nil }
            return hidden ? nil : .claudeCode
        case ".gemini":
            if descendants.isEmpty { return isDirectory ? .antigravity : nil }
            if descendants.first == "tmp" {
                let sessionPath = Array(descendants.dropFirst())
                return !hidden && (sessionPath.isEmpty ? isDirectory :
                    isTranscriptPath(sessionPath, kind: .geminiCLI, isDirectory: isDirectory)) ? .geminiCLI : nil
            }
            guard let agent = descendants.first, ["antigravity", "antigravity-cli", "antigravity-ide"].contains(agent) else {
                return nil
            }
            let agentPath = descendants.dropFirst()
            if agentPath.isEmpty { return isDirectory && !hidden ? .antigravity : nil }
            guard agentPath.first == "brain" else { return nil }
            if let generated = agentPath.firstIndex(of: ".system_generated") {
                return antigravityLogScope(agentPath.suffix(from: generated + 1), isDirectory: isDirectory, hidden: hidden)
            }
            return isDirectory && !hidden ? .antigravity : nil
        case ".copilot":
            if descendants.isEmpty { return isDirectory ? .githubCopilotCLI : nil }
            guard descendants.first == "session-state", !hidden else { return nil }
            let sessionPath = Array(descendants.dropFirst())
            return (sessionPath.isEmpty ? isDirectory :
                isTranscriptPath(sessionPath, kind: .githubCopilotCLI, isDirectory: isDirectory)) ? .githubCopilotCLI : nil
        default:
            return antigravityLogScope(descendants, isDirectory: isDirectory, hidden: hidden)
        }
    }

    private static func antigravityLogScope(_ path: ArraySlice<String>, isDirectory: Bool, hidden: Bool) -> SourceKind? {
        if path.isEmpty { return isDirectory ? .antigravity : nil }
        if hidden { return nil }
        if isDirectory { return path.elementsEqual(["logs"]) ? .antigravity : nil }
        return path.elementsEqual(["logs", "transcript.jsonl"]) ? .antigravity : nil
    }

    private static func matches(_ parts: [String], kind: SourceKind) -> Bool {
        guard let filename = parts.last else { return false }
        let ext = (filename as NSString).pathExtension.lowercased()
        switch kind {
        case .codex:
            return ext == "jsonl" && filename.hasPrefix("rollout-")
        case .claudeCode:
            return ext == "jsonl"
        case .geminiCLI:
            return filename.hasPrefix("session-") && ["json", "jsonl"].contains(ext)
        case .githubCopilotCLI:
            return filename == "events.jsonl"
        case .antigravity:
            return filename == "transcript.jsonl"
        case .genericFolder, .fullImport:
            return ["txt", "md", "markdown", "json", "jsonl"].contains(ext)
        }
    }

    private static func isTranscriptPath(_ parts: [String], kind: SourceKind, isDirectory: Bool) -> Bool {
        switch kind {
        case .codex, .fullImport, .genericFolder:
            return true
        case .claudeCode:
            return isDirectory ? parts.count == 1 : parts.count == 2 && !parts[1].hasPrefix("agent-")
        case .githubCopilotCLI:
            return parts.count == (isDirectory ? 1 : 2)
        case .geminiCLI:
            if isDirectory { return parts.count == 1 || (parts.count == 2 && parts[1] == "chats") }
            return parts.count == 3 && parts[1] == "chats"
        case .antigravity:
            switch parts.count {
            case 1: return isDirectory
            case 2: return isDirectory && parts[1] == ".system_generated"
            case 3: return isDirectory && parts[1] == ".system_generated" && parts[2] == "logs"
            case 4: return !isDirectory && parts[1] == ".system_generated" && parts[2] == "logs"
            default: return false
            }
        }
    }

    private static func openRegularFile(_ parts: [String], rootFD: Int32, device: dev_t) throws -> FileHandle {
        guard let filename = parts.last else { throw ScanSourceError.unavailableFolder }
        var parent = rootFD
        defer { if parent != rootFD { close(parent) } }
        // Resolve each component against the already opened directory without following symlinks.
        for component in parts.dropLast() {
            let directory = openat(parent, component, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            guard directory >= 0 else { throw ScanSourceError.unavailableFolder }
            if parent != rootFD { close(parent) }
            parent = directory
            var attributes = stat()
            guard fstat(parent, &attributes) == 0, attributes.st_dev == device else {
                throw ScanSourceError.unavailableFolder
            }
        }

        let fd = openat(parent, filename, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else { throw ScanSourceError.unavailableFolder }
        var attributes = stat()
        guard fstat(fd, &attributes) == 0, attributes.st_mode & S_IFMT == S_IFREG, attributes.st_dev == device else {
            close(fd)
            throw ScanSourceError.unavailableFolder
        }
        return FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }
}

private final class ScanDates {
    private let fractional = ISO8601DateFormatter()
    private let plain = ISO8601DateFormatter()

    init() {
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    }

    func parse(_ value: Any?) -> Date? {
        guard let value = value as? String else { return nil }
        return fractional.date(from: value) ?? plain.date(from: value)
    }
}

private struct ParsedMessage {
    let role: String
    let text: String
    let timestamp: Date?
    let key: String
    var equivalentCodexFormat: String?
}

private struct FileOutcome {
    var projectHint: String?
    // Temporary parser state only. Distinct folders with the same basename
    // are still separate workspaces. Never persist either full path.
    var observedWorkspace: String?
    var mixedWorkspace = false

    mutating func observeProject(_ row: [String: Any]) {
        guard !mixedWorkspace, !LocalScanner.isMetadata(row) else { return }
        let payload = row["payload"] as? [String: Any]
        let context = row["context"] as? [String: Any]
        let message = row["message"] as? [String: Any]
        for value in [row["cwd"], payload?["cwd"], context?["cwd"], message?["cwd"]] {
            guard let location = value as? String, !location.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            guard location.utf8.count <= 4096 else {
                mixedWorkspace = true
                projectHint = nil
                return
            }
            let parts = location.split { $0 == "/" || $0 == "\\" }
            guard let last = parts.last else { continue }
            let path = parts.joined(separator: "/")
            if let observedWorkspace, observedWorkspace != path {
                mixedWorkspace = true
                projectHint = nil
                return
            }
            observedWorkspace = path
            guard !last.hasPrefix("."), last.utf16.count <= 80,
                  !["users", "home", "tmp", "desktop", "documents", "downloads", "projects", "dev"].contains(last.lowercased()),
                  !(parts.count >= 2 && ["users", "home"].contains(parts[parts.count - 2].lowercased())),
                  !(last.count == 2 && last.hasSuffix(":")),
                  !last.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else { continue }
            projectHint = String(last)
        }
    }

    var messages: [ParsedMessage] = []
    var invalidLines = 0
    var limited = false
}

private struct GeminiSession {
    struct Message {
        let role: String?
        let timestamp: Date?
        let displayContent: String?
        let hasDisplayContent: Bool
        var text: String?

        init(_ row: [String: Any], dates: ScanDates) {
            let forwarded = row["message"] != nil ? LocalScanner.authorMessage(row) : nil
            let actor = row["type"] as? String == "gemini" ? "assistant" :
                forwarded?.role ?? LocalScanner.humanRole(row["role"]) ?? LocalScanner.humanRole(row["type"])
            role = LocalScanner.isMetadata(row) ? nil : actor
            timestamp = dates.parse(row["timestamp"])
            hasDisplayContent = role == "user" && row["displayContent"] != nil
            displayContent = hasDisplayContent ? Self.readText(row["displayContent"]) : nil
            text = role.flatMap { _ in Self.readText(row["content"] ?? row["text"] ?? forwarded?.text) }
        }

        func parsed(id: String) -> ParsedMessage? {
            guard let role, let text = hasDisplayContent ? displayContent : text else { return nil }
            return ParsedMessage(role: role, text: text, timestamp: timestamp, key: id)
        }

        static func readText(_ value: Any?) -> String? {
            guard let value else { return nil }
            let parts = (value as? [Any] ?? [value]).compactMap { part -> String? in
                let block = part as? [String: Any]
                guard block?["thought"] as? Bool != true, block.map({ !LocalScanner.isMetadata($0) }) ?? true,
                      let text = LocalScanner.cleanText((part as? String) ?? block?["text"] as? String) else {
                    return nil
                }
                let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.hasPrefix("<session_context>"), !trimmed.hasPrefix("<hook_context>") else {
                    return nil
                }
                return text
            }
            return LocalScanner.cleanText(parts.joined(separator: "\n\n"))
        }
    }

    private var byID: [String: Message] = [:]
    private var order: [String] = []
    private(set) var isSubagent = false
    var count: Int { byID.count }
    var messages: [ParsedMessage] { order.compactMap { byID[$0]?.parsed(id: $0) } }

    mutating func apply(_ row: [String: Any], dates: ScanDates, number: Int) {
        if let rewind = row["$rewindTo"] as? String {
            let index = order.firstIndex(of: rewind) ?? 0
            for id in order[index...] { byID.removeValue(forKey: id) }
            order.removeSubrange(index...)
        } else if let patch = row["$patch"] as? [String: Any] {
            update(patch)
            for updateRow in patch["updates"] as? [[String: Any]] ?? [] { update(updateRow) }
            if let ids = patch["removeIds"] as? [String] {
                let removed = Set(ids)
                for id in removed { byID.removeValue(forKey: id) }
                order.removeAll { removed.contains($0) }
            }
            if let ids = patch["orderIds"] as? [String] {
                var moved: Set<String> = []
                let tail = ids.filter { byID[$0] != nil && moved.insert($0).inserted }
                order.removeAll { moved.contains($0) }
                order.append(contentsOf: tail)
            }
        } else if let metadata = row["$set"] as? [String: Any] {
            if let kind = metadata["kind"] as? String { isSubagent = kind == "subagent" }
            if let rows = metadata["messages"] as? [[String: Any]] {
                byID.removeAll()
                order.removeAll()
                for message in rows { add(message, dates: dates) }
            }
        } else if row["sessionId"] is String, row["projectHash"] is String {
            if let kind = row["kind"] as? String { isSubagent = kind == "subagent" }
            if let rows = row["messages"] as? [[String: Any]] {
                for message in rows { add(message, dates: dates) }
            } else if row["role"] != nil || row["type"] != nil {
                // A Gemini event may repeat session fields on each row.
                add(row, dates: dates, number: number)
            }
        } else {
            add(row, dates: dates, number: number)
        }
    }

    private mutating func add(_ row: [String: Any], dates: ScanDates, number: Int? = nil) {
        // Anonymous records can still carry visible text. Keep their original
        // row position as the stable fallback and prefer explicit IDs.
        let id = row["id"] as? String ?? String(number ?? order.count + 1)
        if byID[id] == nil { order.append(id) }
        byID[id] = Message(row, dates: dates)
    }

    private mutating func update(_ patch: [String: Any]) {
        guard let id = patch["id"] as? String, let content = patch["content"], byID[id] != nil else { return }
        byID[id]?.text = Message.readText(content)
    }
}

private extension LocalScanner {
    static func read(
        _ file: FileHandle, kind: SourceKind, extension ext: String, dates: ScanDates,
        textLimit: Int, recordLimit: Int, bytesRemaining: inout Int
    ) throws -> FileOutcome {
        var outcome = FileOutcome()
        var textRemaining = textLimit
        var previousCodex: (number: Int, index: Int)?

        func append(_ message: ParsedMessage, number: Int) -> Bool {
            // Pair only adjacent visible copies. An intervening exchange
            // means the user may be saying the same thing again intentionally.
            if let format = message.equivalentCodexFormat, let last = previousCodex, number - last.number <= 12 {
                let previous = outcome.messages[last.index]
                let closeInTime: Bool
                if let before = previous.timestamp, let after = message.timestamp {
                    closeInTime = abs(after.timeIntervalSince(before)) <= 5
                } else { closeInTime = true }
                if closeInTime && previous.equivalentCodexFormat != format && previous.role == message.role &&
                    previous.text.utf8.elementsEqual(message.text.utf8) {
                    previousCodex = nil
                    return true
                }
            }
            previousCodex = message.equivalentCodexFormat == nil ? nil : (number, outcome.messages.count)
            let size = message.text.utf8.count
            guard outcome.messages.count < recordLimit, size <= textRemaining else {
                outcome.limited = true
                return false
            }
            textRemaining -= size
            outcome.messages.append(message)
            return true
        }

        if ext != "jsonl" {
            let allowed = min(kind == .geminiCLI ? fileReadLimit : lineLimit, bytesRemaining)
            let data = try file.read(upToCount: allowed + 1) ?? Data()
            bytesRemaining = max(0, bytesRemaining - data.count)
            guard data.count <= allowed else { return FileOutcome(limited: true) }
            if ext == "json" {
                let document = try JSONSerialization.jsonObject(with: data)
                let object = document as? [String: Any]
                let scannedKind = kind == .fullImport && object?["sessionId"] is String
                    && object?["projectHash"] is String ? .geminiCLI : kind
                if scannedKind == .geminiCLI, object?["kind"] as? String == "subagent" { return outcome }
                let rows = document as? [[String: Any]] ?? object?["messages"] as? [[String: Any]]
                    ?? object?["conversation"] as? [[String: Any]]
                if let object, rows != nil { outcome.observeProject(object) }
                for (index, row) in (rows ?? object.map { [$0] } ?? []).enumerated() {
                    try Task.checkCancellation()
                    let number = index + 1
                    let message = parse(row, kind: scannedKind, number: number, dates: dates)
                    if isWorkspaceHeader(row) { previousCodex = nil }
                    if message != nil || isWorkspaceHeader(row) { outcome.observeProject(row) }
                    guard let message else { continue }
                    if !append(message, number: number) { break }
                }
                return outcome
            }

            if kind == .fullImport && data.contains(where: { $0 < 32 && $0 != 9 && $0 != 10 && $0 != 13 }) {
                return FileOutcome(invalidLines: 1)
            }
            guard let text = String(data: data, encoding: .utf8) else { return FileOutcome(invalidLines: 1) }
            guard text.utf8.count <= textLimit else { return FileOutcome(limited: true) }
            let messages = cleanText(text).map {
                [ParsedMessage(role: "transcript", text: $0, timestamp: nil, key: "document")]
            } ?? []
            return FileOutcome(messages: messages)
        }

        var fileRemaining = fileReadLimit
        var ordinal = 0
        var line = Data()
        var overlong = false
        var endOfFile = false
        var geminiSession = kind == .geminiCLI ? GeminiSession() : nil

        func consumeLine() -> Bool {
            ordinal += 1
            defer { line.removeAll(keepingCapacity: true); overlong = false }
            if overlong {
                outcome.limited = true
                return true
            }
            guard line.contains(where: { $0 != 9 && $0 != 13 && $0 != 32 }) else { return true }
            guard let row = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] else {
                outcome.invalidLines += 1
                return true
            }
            if geminiSession == nil, kind == .fullImport, outcome.messages.isEmpty,
               row["sessionId"] is String, row["projectHash"] is String, row["payload"] == nil,
               row["message"] == nil { geminiSession = GeminiSession() }
            if geminiSession != nil {
                if row["projectHash"] is String || humanRole(row["type"]) != nil || row["type"] as? String == "gemini" {
                    outcome.observeProject(row)
                }
                geminiSession?.apply(row, dates: dates, number: ordinal)
                if (geminiSession?.count ?? 0) > entryLimit {
                    outcome.limited = true
                    return false
                }
                return true
            }
            let message = parse(row, kind: kind, number: ordinal, dates: dates)
            if isWorkspaceHeader(row) { previousCodex = nil }
            if message != nil || isWorkspaceHeader(row) { outcome.observeProject(row) }
            guard let message else { return true }
            return append(message, number: ordinal)
        }

        readLoop: while bytesRemaining > 0 && fileRemaining > 0 {
            try Task.checkCancellation()
            let allowance = min(64 * 1_024, bytesRemaining, fileRemaining)
            let chunk = try file.read(upToCount: allowance) ?? Data()
            if chunk.isEmpty {
                endOfFile = true
                break
            }
            bytesRemaining -= chunk.count
            fileRemaining -= chunk.count
            var remainder = chunk[...]
            while !remainder.isEmpty {
                let separator = remainder.firstIndex(of: 10)
                let next = remainder[..<(separator ?? remainder.endIndex)]
                if !overlong {
                    if line.count + next.count <= lineLimit {
                        line.append(next)
                    } else {
                        overlong = true
                        line.removeAll(keepingCapacity: true)
                    }
                }
                guard let separator else { break }
                guard consumeLine() else { break readLoop }
                remainder = remainder[remainder.index(after: separator)...]
            }
        }
        if endOfFile, !line.isEmpty || overlong {
            _ = consumeLine()
        } else if bytesRemaining == 0 || fileRemaining == 0 {
            outcome.limited = true
        }
        // A later rewind or patch can change any earlier Gemini message. Import only a complete replay.
        if let geminiSession, endOfFile, !outcome.limited, !geminiSession.isSubagent {
            for (number, message) in geminiSession.messages.enumerated() {
                if !append(message, number: number) { break }
            }
        }
        return outcome
    }

    static func isWorkspaceHeader(_ row: [String: Any]) -> Bool {
        guard let kind = row["type"] as? String else { return false }
        return kind == "session_meta" || kind == "turn_context"
    }

    static func parse(_ row: [String: Any], kind: SourceKind, number: Int, dates: ScanDates) -> ParsedMessage? {
        guard !isMetadata(row) else { return nil }
        let type = row["type"] as? String
        let timestamp = dates.parse(row["timestamp"] ?? row["created_at"] ?? row["at"])
        switch kind {
        case .codex:
            guard let payload = row["payload"] as? [String: Any], let payloadType = payload["type"] as? String else {
                return nil
            }
            if type == "event_msg", let role = ["user_message": "user", "agent_message": "assistant"][payloadType],
               let text = cleanText(payload["message"] as? String), !isCodexContext(text, role: role) {
                return ParsedMessage(role: role, text: text, timestamp: timestamp, key: String(number),
                                     equivalentCodexFormat: "event")
            }
            if type == "response_item", payloadType == "message", let role = humanRole(payload["role"]),
               let text = contentText(payload["content"]), !isCodexContext(text, role: role) {
                return ParsedMessage(role: role, text: text, timestamp: timestamp, key: String(number),
                                     equivalentCodexFormat: "response")
            }
            return nil
        case .claudeCode:
            guard let (role, text) = authorMessage(row) else { return nil }
            return ParsedMessage(role: role, text: text, timestamp: timestamp, key: row["uuid"] as? String ?? String(number))
        case .geminiCLI:
            return GeminiSession.Message(row, dates: dates).parsed(id: row["id"] as? String ?? String(number))
        case .githubCopilotCLI:
            guard row["agentId"] as? String == nil,
                  let role = ["user.message": "user", "assistant.message": "assistant"][type ?? ""],
                  let data = row["data"] as? [String: Any], let text = cleanText(data["content"] as? String) else {
                return nil
            }
            return ParsedMessage(role: role, text: text, timestamp: timestamp, key: row["id"] as? String ?? String(number))
        case .antigravity:
            guard let role = ["USER_INPUT": "user", "PLANNER_RESPONSE": "assistant"][type ?? ""],
                  row["status"] as? String != "CLEARED", let content = cleanText(row["content"] as? String) else { return nil }
            if role == "user", let origin = row["source"] as? String, origin != "USER_EXPLICIT" { return nil }
            let reportedStep = row["step_index"] as? Int ?? row["step"] as? Int
            let key = reportedStep.map { "step-\($0)" } ?? String(number)
            let text = role == "user" ? antigravityPrompt(content) : content
            return cleanText(text).map { ParsedMessage(role: role, text: $0, timestamp: timestamp, key: key) }
        case .genericFolder:
            return parseGeneric(row, number: number, dates: dates)
        case .fullImport:
            return parse(row, kind: automaticFormat(row, type: type), number: number, dates: dates)
        }
    }

    static func automaticFormat(_ row: [String: Any], type: String?) -> SourceKind {
        switch type ?? "" {
        case "event_msg", "response_item", "session_meta", "turn_context", "compacted":
            return .codex
        case "USER_INPUT", "PLANNER_RESPONSE", "RUN_COMMAND":
            return .antigravity
        case "user.message", "assistant.message":
            return .githubCopilotCLI
        case "gemini":
            return .geminiCLI
        default:
            if humanRole(type) != nil && row["message"] is [String: Any] {
                return .claudeCode
            }
            return .genericFolder
        }
    }

    static func isMetadata(_ row: [String: Any]) -> Bool {
        if row["isMeta"] as? Bool == true || row["isCompactSummary"] as? Bool == true { return true }
        for value in [row["type"], row["role"]] {
            switch (value as? String)?.lowercased() {
            case "progress", "summary", "queue-operation", "file-history-snapshot", "last-prompt", "system",
                 "developer", "tool", "tool_result", "tool_use", "function_call", "function_call_output",
                 "thinking", "assistant.message_delta", "run_command": return true
            default: continue
            }
        }
        return false
    }

    static func authorMessage(_ row: [String: Any]) -> (role: String, text: String)? {
        var message = row
        var role: String?
        // Progress and tool records can carry a nested copy of a real message.
        // A forwarded assistant quotation must not become a user decision.
        for _ in 0..<5 {
            guard !isMetadata(message) else { return nil }
            for marker in [message["role"], message["sender"], message["type"]] {
                if role != "assistant", let speaker = humanRole(marker) { role = speaker }
            }
            if let nested = message["message"] as? [String: Any] {
                message = nested
                continue
            }
            guard let role, let text = contentText(message["content"] ?? message["text"] ?? message["message"]) else { return nil }
            return (role, text)
        }
        return nil
    }

    static func parseGeneric(_ row: [String: Any], number: Int, dates: ScanDates) -> ParsedMessage? {
        guard let (role, text) = authorMessage(row) else { return nil }
        let timestamp = dates.parse(row["timestamp"] ?? row["created_at"] ?? row["createdAt"])
        return ParsedMessage(role: role, text: text, timestamp: timestamp, key: row["id"] as? String ?? String(number))
    }

    static func humanRole(_ value: Any?) -> String? {
        switch (value as? String)?.lowercased() {
        case "user", "human": "user"
        case "assistant", "agent", "model": "assistant"
        default: nil
        }
    }

    static func contentText(_ value: Any?) -> String? {
        if let text = value as? String { return cleanText(text) }
        guard let blocks = value as? [[String: Any]] else { return nil }
        let text = blocks.compactMap { block -> String? in
            guard let type = block["type"] as? String, ["text", "input_text", "output_text"].contains(type) else {
                return nil
            }
            return cleanText(block["text"] as? String)
        }.joined(separator: "\n\n")
        return cleanText(text)
    }

    static func cleanText(_ text: String?) -> String? {
        guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return text
    }

    static func isCodexContext(_ text: String, role: String) -> Bool {
        guard role == "user" else { return false }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return (trimmed.hasPrefix("<environment_context>") && trimmed.hasSuffix("</environment_context>"))
            || (trimmed.hasPrefix("# AGENTS.md instructions") && trimmed.contains("<INSTRUCTIONS>")
                && (!trimmed.contains("</INSTRUCTIONS>") || trimmed.hasSuffix("</INSTRUCTIONS>")))
    }

    static func antigravityPrompt(_ content: String) -> String {
        let opening = "<USER_REQUEST>"
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix(opening), let closing = trimmed.range(of: "</USER_REQUEST>") else { return content }
        let start = trimmed.index(trimmed.startIndex, offsetBy: opening.count)
        return trimmed[start..<closing.lowerBound].trimmingCharacters(in: .newlines)
    }
}
