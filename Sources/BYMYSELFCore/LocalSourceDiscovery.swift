import Darwin
import Foundation

public struct SuggestedContextFolder: Identifiable, Sendable, Equatable {
    public let id: String
    public let title: String
    public let url: URL
}

extension LocalScanner {
    public static func discover(
        _ kind: SourceKind,
        home: URL? = nil,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) throws -> [ScanSource] {
        // The app sandbox redirects the usual home-directory APIs to the app container.
        guard let home = home ?? accountHome() else { return [] }
        return try withoutCloudDownloads {
            try Task.checkCancellation()
            let localPaths = sourceDirectories(kind, home: home, environment: environment)
                .lazy
                .map { directories in
                    directories.compactMap { candidate -> String? in
                        guard !hasSymlinkBelowHome(candidate, home: home),
                              let folder = try? validatedFolder(candidate) else { return nil }
                        let fd = open(folder.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
                        guard fd >= 0 else { return nil }
                        close(fd)
                        return folder.path
                    }
                }
                .first { !$0.isEmpty }
            guard let localPaths, let primary = localPaths.first else { return [] }
            return [ScanSource(
                name: kind.title, path: primary, kind: kind, isAutomatic: true,
                additionalPaths: Array(localPaths.dropFirst())
            )]
        }
    }

    public static func suggestedContextFolders(home: URL? = nil) throws -> [SuggestedContextFolder] {
        guard let home = home ?? accountHome() else { return [] }
        return try withoutCloudDownloads {
            try Task.checkCancellation()
            let candidates = [(id: "documents", title: "Documents"), (id: "desktop", title: "Desktop")]
            return candidates.compactMap { candidate in
                let folder = home.appending(path: candidate.title, directoryHint: .isDirectory)
                var info = stat()
                guard lstat(folder.path, &info) == 0,
                      info.st_mode & S_IFMT == S_IFDIR,
                      info.st_flags & UInt32(SF_DATALESS) == 0,
                      let localFolder = try? validatedFolder(folder),
                      let values = try? folder.resourceValues(forKeys: [.isUbiquitousItemKey]),
                      values.isUbiquitousItem != true else { return nil }
                return SuggestedContextFolder(id: candidate.id, title: candidate.title, url: localFolder)
            }
        }
    }

    private static func accountHome() -> URL? {
        let suggested = sysconf(_SC_GETPW_R_SIZE_MAX)
        var buffer = [CChar](repeating: 0, count: suggested > 0 ? suggested : 16_384)
        var account = passwd()
        var result: UnsafeMutablePointer<passwd>?
        return buffer.withUnsafeMutableBufferPointer { bytes in
            guard getpwuid_r(getuid(), &account, bytes.baseAddress, bytes.count, &result) == 0,
                  result != nil, let directory = account.pw_dir else { return nil }
            return URL(fileURLWithPath: String(cString: directory), isDirectory: true)
        }
    }

    private static func hasSymlinkBelowHome(_ folder: URL, home: URL) -> Bool {
        let homeParts = home.standardizedFileURL.pathComponents
        var current = folder.standardizedFileURL
        while current.pathComponents.count > homeParts.count, current.pathComponents.starts(with: homeParts) {
            var status = stat()
            if lstat(current.path, &status) == 0, status.st_mode & S_IFMT == S_IFLNK { return true }
            current.deleteLastPathComponent()
        }
        return false
    }

    private static func sourceDirectories(_ kind: SourceKind, home: URL, environment: [String: String]) -> [[URL]] {
        func locations(relativeTo parent: URL, _ paths: [String]) -> [URL] {
            paths.map { parent.appending(path: $0, directoryHint: .isDirectory) }
        }

        func configured(_ key: String, defaultDirectory: URL, paths: [String], folder: String? = nil) -> [[URL]] {
            var directories: [[URL]] = []
            if let value = environment[key], value.hasPrefix("/") {
                var override = URL(fileURLWithPath: value, isDirectory: true)
                if let folder { override.append(path: folder, directoryHint: .isDirectory) }
                directories.append(locations(relativeTo: override, paths))
            }
            directories.append(locations(relativeTo: defaultDirectory, paths))
            return directories
        }

        let gemini = home.appending(path: ".gemini", directoryHint: .isDirectory)
        switch kind {
        case .codex:
            return configured(
                "CODEX_HOME", defaultDirectory: home.appending(path: ".codex", directoryHint: .isDirectory),
                paths: ["sessions", "archived_sessions"]
            )
        case .claudeCode:
            return configured(
                "CLAUDE_CONFIG_DIR", defaultDirectory: home.appending(path: ".claude", directoryHint: .isDirectory),
                paths: ["projects"]
            )
        case .geminiCLI:
            return configured("GEMINI_CLI_HOME", defaultDirectory: gemini, paths: ["tmp"], folder: ".gemini")
        case .githubCopilotCLI:
            return configured(
                "COPILOT_HOME", defaultDirectory: home.appending(path: ".copilot", directoryHint: .isDirectory),
                paths: ["session-state"]
            )
        case .antigravity:
            return [locations(relativeTo: gemini, ["antigravity/brain", "antigravity-cli/brain", "antigravity-ide/brain"])]
        case .genericFolder, .fullImport:
            return []
        }
    }
}
