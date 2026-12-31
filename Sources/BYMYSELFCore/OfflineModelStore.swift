import CryptoKit
import Darwin
import Foundation

/// A single verified, device-local model shared by classification and narrative generation.
/// Installation, lookup and removal perform synchronous I/O. Run them off the main actor.
public struct OfflineModelStore: Sendable {
    public static let filename = "Qwen2.5-1.5B-Instruct-Q4_K_M.gguf"
    private static let directory = "bymyself.ai Models"
    private static let readFlags = O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC

    public enum Failure: LocalizedError, Equatable {
        case unsupported, damaged, unsafe, noSpace, storage

        public var errorDescription: String? {
            switch self {
            case .unsupported: "The file does not match the verified Qwen2.5 1.5B Instruct Q4_K_M model."
            case .damaged: "The installed model failed verification. Remove it and install a fresh copy."
            case .unsafe: "Use a regular, fully downloaded file outside cloud storage and a private local model folder."
            case .noSpace: "Free at least 1 GiB on this Mac and try installing again."
            case .storage: "Couldn’t access the local model folder. Check disk permissions and try again."
            }
        }
    }

    private let base: URL
    private let size: Int
    private let digest: String
    private let allowClone: Bool

    public init(baseDirectory: URL = .applicationSupportDirectory) {
        self.init(baseDirectory: baseDirectory, size: 986_048_512,
                  digest: "183715c435899236895da3869489cc30ac241476b4971a20285b1a462818a5b4", allowClone: true)
    }

    // Small fixtures can exercise both installation paths without shipping weights in tests.
    init(baseDirectory: URL, size: Int, digest: String, allowClone: Bool) {
        base = baseDirectory
        self.size = size
        self.digest = digest
        self.allowClone = allowClone
    }

    private var destination: URL { base.appending(path: Self.directory).appending(path: Self.filename) }

    public func installedURL() throws -> URL? {
        try withDirectory(create: false) { directory in
            guard let file = try managedFile(directory) else { return nil }
            defer { try? file.close() }
            try verify(file, mismatch: .damaged) { _, _ in }
            return destination
        }
    }

    /// Publish only after reading back and checking the entire staged file. The original
    /// GGUF and any previously installed model are never opened for writing.
    public func install(from source: URL, progress: @Sendable (Int, Int) -> Void = { _, _ in }) throws -> URL {
        guard let result = try withDirectory(create: true, action: { directory -> URL? in
            if let file = try managedFile(directory) {
                defer { try? file.close() }
                try verify(file, mismatch: .damaged, progress: progress)
                return destination
            }
            try Self.checkPath(source)
            let scoped = source.startAccessingSecurityScopedResource()
            defer { if scoped { source.stopAccessingSecurityScopedResource() } }
            let fd = open(source.path, Self.readFlags)
            guard fd >= 0 else { throw Failure.unsafe }
            defer { close(fd) }
            let input = try Self.localInfo(fd, kind: S_IFREG)
            guard input.st_size == size else { throw Failure.unsupported }
            try Task.checkCancellation()

            let name = ".install-\(UUID().uuidString)"
            let cloned = allowClone && fclonefileat(fd, directory, name, UInt32(CLONE_NOOWNERCOPY)) == 0
            let stagedFD: Int32
            if cloned {
                stagedFD = openat(directory, name, Self.readFlags)
                if stagedFD < 0 { unlinkat(directory, name, 0); throw Failure.storage }
            } else {
                var volume = statfs()
                guard fstatfs(directory, &volume) == 0 else { throw Failure.storage }
                let required = UInt64(size) + 32 * 1_048_576
                let block = UInt64(max(volume.f_bsize, 1))
                guard volume.f_bavail >= (required + block - 1) / block else { throw Failure.noSpace }
                stagedFD = openat(directory, name, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
                guard stagedFD >= 0 else { throw Self.ioFailure() }
            }
            defer { unlinkat(directory, name, 0) }
            let staged = FileHandle(fileDescriptor: stagedFD, closeOnDealloc: true)
            defer { try? staged.close() }
            let info = try Self.localInfo(stagedFD, kind: S_IFREG)
            guard info.st_uid == geteuid(), info.st_nlink == 1, fchmod(stagedFD, 0o600) == 0 else { throw Failure.unsafe }
            try Self.requirePrivate(stagedFD, kind: S_IFREG)
            if !cloned {
                let reader = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
                try stream(reader, mismatch: .unsupported) { chunk, count in
                    try staged.write(contentsOf: chunk)
                    progress(count, 2 * size)
                }
                try staged.synchronize()
                try staged.seek(toOffset: 0)
            }
            try verify(staged, mismatch: .unsupported) { count, total in
                progress(cloned ? count : size + count, cloned ? total : 2 * total)
            }
            try Task.checkCancellation()
            guard renameatx_np(directory, name, directory, Self.filename, UInt32(RENAME_EXCL)) == 0
            else { throw Self.ioFailure() }
            return destination
        }) else { throw Failure.storage }
        return result
    }

    /// A damaged payload can still be removed explicitly. Never follow links or remove a folder.
    public func remove() throws {
        _ = try withDirectory(create: false) { directory -> Void? in
            guard let file = try managedFile(directory) else { return nil }
            defer { try? file.close() }
            try Task.checkCancellation()
            guard unlinkat(directory, Self.filename, 0) == 0 else { throw Self.ioFailure() }
            return ()
        }
    }

    private func withDirectory<T>(create: Bool, action: (Int32) throws -> T?) throws -> T? {
        try Task.checkCancellation()
        try Self.checkPath(base)
        return try LocalScanner.withoutCloudDownloads {
            if create {
                try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
            }
            let parent = open(base.path, Self.readFlags | O_DIRECTORY)
            if parent < 0 && !create && errno == ENOENT { return nil }
            guard parent >= 0 else { throw Self.ioFailure() }
            defer { close(parent) }
            _ = try Self.localInfo(parent, kind: S_IFDIR)
            if create && mkdirat(parent, Self.directory, 0o700) != 0 && errno != EEXIST {
                throw Self.ioFailure()
            }
            let fd = openat(parent, Self.directory, Self.readFlags | O_DIRECTORY)
            if fd < 0 && !create && errno == ENOENT { return nil }
            guard fd >= 0 else { throw Self.ioFailure() }
            defer { close(fd) }
            try Self.requirePrivate(fd, kind: S_IFDIR)
            guard flock(fd, LOCK_EX) == 0 else { throw Failure.storage }
            defer { flock(fd, LOCK_UN) }
            try Task.checkCancellation()
            return try action(fd)
        }
    }

    private func managedFile(_ directory: Int32) throws -> FileHandle? {
        let fd = openat(directory, Self.filename, Self.readFlags)
        if fd < 0 && errno == ENOENT { return nil }
        guard fd >= 0 else { throw Self.ioFailure() }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        try Self.requirePrivate(fd, kind: S_IFREG)
        return file
    }

    private func verify(_ file: FileHandle, mismatch: Failure, progress: @Sendable (Int, Int) -> Void) throws {
        var hash = SHA256()
        try stream(file, mismatch: mismatch) { data, count in
            hash.update(data: data)
            progress(count, size)
        }
        guard hash.finalize().map({ String(format: "%02x", $0) }).joined() == digest else { throw mismatch }
    }

    private func stream(_ file: FileHandle, mismatch: Failure, consume: (Data, Int) throws -> Void) throws {
        let before = try Self.localInfo(file.fileDescriptor, kind: S_IFREG)
        guard before.st_size == size else { throw mismatch }
        var total = 0
        while total < size {
            try Task.checkCancellation()
            try autoreleasepool {
                guard let bytes = try file.read(upToCount: min(4 * 1_048_576, size - total)), !bytes.isEmpty
                else { throw mismatch }
                total += bytes.count
                try consume(bytes, total)
            }
        }
        try Task.checkCancellation()
        let after = try Self.localInfo(file.fileDescriptor, kind: S_IFREG)
        guard after.st_size == before.st_size, after.st_mtimespec.tv_sec == before.st_mtimespec.tv_sec,
              after.st_mtimespec.tv_nsec == before.st_mtimespec.tv_nsec else { throw mismatch }
    }

    private static func checkPath(_ url: URL) throws {
        guard url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost",
              !LocalScanner.isCloudStorage(url.standardizedFileURL) else { throw Failure.unsafe }
    }

    private static func localInfo(_ fd: Int32, kind: mode_t) throws -> stat {
        var info = stat()
        var volume = statfs()
        var path = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == kind, info.st_flags & UInt32(SF_DATALESS) == 0,
              fstatfs(fd, &volume) == 0, volume.f_flags & UInt32(MNT_LOCAL) != 0,
              fcntl(fd, F_GETPATH, &path) == 0,
              !LocalScanner.isCloudStorage(URL(fileURLWithFileSystemRepresentation: path, isDirectory: false, relativeTo: nil))
        else { throw Failure.unsafe }
        return info
    }

    private static func requirePrivate(_ fd: Int32, kind: mode_t) throws {
        let info = try localInfo(fd, kind: kind)
        guard info.st_uid == geteuid(), info.st_mode & 0o077 == 0, kind == S_IFDIR || info.st_nlink == 1
        else { throw Failure.unsafe }
        if let acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED) {
            acl_free(UnsafeMutableRawPointer(acl))
            throw Failure.unsafe
        }
        guard errno == ENOENT || errno == ENOTSUP else { throw Failure.storage }
    }

    private static func ioFailure() -> Failure {
        switch errno {
        case ELOOP, ENOTDIR: .unsafe
        case ENOSPC, EDQUOT: .noSpace
        default: .storage
        }
    }
}
