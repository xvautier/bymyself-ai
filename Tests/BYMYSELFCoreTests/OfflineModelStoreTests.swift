@testable import BYMYSELFCore
import CryptoKit
import Foundation
import Testing
import os

private struct InstallerFixture {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    let bytes = Data("GGUF test fixture".utf8)
    var source: URL { root.appending(path: "source.gguf") }
    var directory: URL { root.appending(path: "bymyself.ai Models", directoryHint: .isDirectory) }
    var installed: URL { directory.appending(path: OfflineModelStore.filename) }

    init() throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try bytes.write(to: source)
    }

    func store(clone: Bool = true) -> OfflineModelStore {
        OfflineModelStore(baseDirectory: root, size: bytes.count,
                          digest: SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined(),
                          allowClone: clone)
    }

    func cleanUp() { try? FileManager.default.removeItem(at: root) }
}

@Test(arguments: [true, false])
func offlineModelInstallPersistsAcrossLaunchesAndKeepsSource(clone: Bool) throws {
    let fixture = try InstallerFixture()
    defer { fixture.cleanUp() }
    let store = fixture.store(clone: clone)
    let fm = FileManager.default
    #expect(try store.installedURL() == nil)
    #expect(!fm.fileExists(atPath: fixture.directory.path))
    let last = OSAllocatedUnfairLock(initialState: (0, 0))
    let output = try store.install(from: fixture.source) { done, total in last.withLock { $0 = (done, total) } }
    let (done, total) = last.withLock { $0 }
    #expect(done == total && total >= fixture.bytes.count)
    #expect(output.path == fixture.installed.path)
    #expect(try Data(contentsOf: output) == fixture.bytes)
    #expect(try fm.attributesOfItem(atPath: output.path)[.posixPermissions] as? Int == 0o600)
    #expect(try fm.attributesOfItem(atPath: fixture.directory.path)[.posixPermissions] as? Int == 0o700)
    #expect(try fixture.store().installedURL() == output)
    let other = fixture.directory.appending(path: "unrelated")
    try fixture.bytes.write(to: other)
    try Data("Different original".utf8).write(to: fixture.source)
    #expect(try store.install(from: fixture.source) == output)
    #expect(try Data(contentsOf: output) == fixture.bytes)
    try store.remove()
    try store.remove()
    #expect(try store.installedURL() == nil)
    #expect(try Data(contentsOf: other) == fixture.bytes)
    #expect(try Data(contentsOf: fixture.source) == Data("Different original".utf8))
}

@Test func offlineModelRejectsTamperingAndRequiresExplicitRepair() throws {
    let fixture = try InstallerFixture()
    defer { fixture.cleanUp() }
    let store = fixture.store()
    let altered = Data(repeating: 0, count: fixture.bytes.count)
    #expect(throws: OfflineModelStore.Failure.unsupported) {
        try OfflineModelStore(baseDirectory: fixture.root).install(from: fixture.source)
    }
    try altered.write(to: fixture.source)
    #expect(throws: OfflineModelStore.Failure.unsupported) { try store.install(from: fixture.source) }
    #expect(try FileManager.default.contentsOfDirectory(atPath: fixture.directory.path).isEmpty)
    try fixture.bytes.write(to: fixture.source)
    let installed = try store.install(from: fixture.source)
    try altered.write(to: installed)
    #expect(throws: OfflineModelStore.Failure.damaged) { try store.installedURL() }
    #expect(throws: OfflineModelStore.Failure.damaged) { try store.install(from: fixture.source) }
    #expect(try Data(contentsOf: installed) == altered)
    try store.remove()
    #expect(try store.install(from: fixture.source) == installed)
}

@Test func offlineModelRefusesCloudPathsAndUnsafeLinks() throws {
    let fixture = try InstallerFixture()
    defer { fixture.cleanUp() }
    let store = fixture.store()
    let fm = FileManager.default
    let link = fixture.root.appending(path: "alias")
    try fm.createSymbolicLink(at: link, withDestinationURL: fixture.source)
    #expect(throws: OfflineModelStore.Failure.unsafe) { try store.install(from: link) }
    let cloud = fixture.root.appending(path: "Library/CloudStorage/model.gguf")
    #expect(throws: OfflineModelStore.Failure.unsafe) { try store.install(from: cloud) }
    try fm.createSymbolicLink(at: fixture.installed, withDestinationURL: fixture.source)
    #expect(throws: OfflineModelStore.Failure.unsafe) { try store.installedURL() }
    #expect(throws: OfflineModelStore.Failure.unsafe) { try store.remove() }
    try fm.removeItem(at: fixture.installed)
    try fm.linkItem(at: fixture.source, to: fixture.installed)
    #expect(throws: OfflineModelStore.Failure.unsafe) { try store.remove() }
    #expect(try Data(contentsOf: fixture.source) == fixture.bytes)
    try fm.removeItem(at: fixture.directory)
    try fm.createSymbolicLink(at: fixture.directory, withDestinationURL: fixture.root)
    #expect(throws: OfflineModelStore.Failure.unsafe) { try store.install(from: fixture.source) }
    #expect(!fm.fileExists(atPath: fixture.root.appending(path: OfflineModelStore.filename).path))
}

@Test(arguments: [true, false])
func offlineModelCancellationDoesNotPublishPartialFiles(clone: Bool) async throws {
    let fixture = try InstallerFixture()
    defer { fixture.cleanUp() }
    let store = fixture.store(clone: clone)
    let task = Task.detached {
        try store.install(from: fixture.source) { _, _ in
            withUnsafeCurrentTask { $0?.cancel() }
        }
    }
    await #expect(throws: CancellationError.self) { try await task.value }
    #expect(try store.installedURL() == nil)
    #expect(try FileManager.default.contentsOfDirectory(atPath: fixture.directory.path).isEmpty)
}
