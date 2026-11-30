import Foundation
import ReleaseUpdates
import Testing

@Test func macOSUpdateUsesTheAvailableReviewedPlatformRelease() throws {
    let manifest = try updateManifest()
    #expect(ReleaseUpdates.availableMacOSVersion(manifest: manifest, installedVersion: "0.3.2") == "0.3.10")
    #expect(ReleaseUpdates.availableMacOSVersion(manifest: manifest, installedVersion: "0.3.10") == nil)
    #expect(ReleaseUpdates.availableMacOSVersion(manifest: manifest, installedVersion: "0.4.0") == nil)
    #expect(ReleaseUpdates.availableMacOSVersion(manifest: try updateManifest(status: "ready"), installedVersion: "0.3.9") == "0.3.10")
    #expect(ReleaseUpdates.availableMacOSVersion(manifest: try updateManifest(artifact: "/releases/0.3.10/bymyself.ai-macOS.dmg"), installedVersion: "0.3.9") == "0.3.10")
}

@Test func macOSUpdateRejectsUnverifiedOrUnavailableOffers() throws {
    for manifest in try [
        updateManifest(status: "unavailable"),
        updateManifest(distribution: "portable"),
        updateManifest(artifact: "https://example.net/releases/0.3.10/macOS.zip"),
        updateManifest(artifact: "/releases/0.3.10/../macOS.zip"),
        updateManifest(artifact: "https://github.com/xvautier/bymyself-ai/releases/download/v0.4.0/macOS.zip"),
        updateManifest(checksum: "invalid"),
        updateManifest(offerVersion: "0.3.010"),
        updateManifest(offerVersion: "0.3.11"),
        updateManifest(reviewVersion: "0.3.11"),
        updateManifest(reviewURL: "https://github.com/another/project/releases/tag/v0.3.10"),
        Data(repeating: 0, count: ReleaseUpdates.maximumManifestBytes + 1),
    ] {
        #expect(ReleaseUpdates.availableMacOSVersion(manifest: manifest, installedVersion: "0.3.9") == nil)
    }
}

@Test func updateReviewLinkAcceptsOnlyCanonicalVersions() {
    #expect(ReleaseUpdates.reviewURL(version: "1.10.0")?.absoluteString == "https://bymyself.ai/#download-macos-1.10.0")
    #expect(ReleaseUpdates.isNewer(version: "1.10.0", than: "1.9.15"))
    for badVersion in ["v1.0.0", "01.0.0", "1.0.0\n", "1.0.0-beta", "1.0.0#https://example.net"] {
        #expect(ReleaseUpdates.reviewURL(version: badVersion) == nil)
        #expect(!ReleaseUpdates.isNewer(version: badVersion, than: "1.0.0"))
        #expect(!ReleaseUpdates.isNewer(version: "1.1.0", than: badVersion))
    }
}

private func updateManifest(
    status: String = "available",
    distribution: String? = nil,
    artifact: String = "https://github.com/xvautier/bymyself-ai/releases/download/v0.3.10/bymyself.ai-macOS.zip",
    checksum: String = String(repeating: "a", count: 64),
    offerVersion: String = "0.3.10",
    reviewVersion: String = "0.3.10",
    reviewURL: String = "https://github.com/xvautier/bymyself-ai/releases/tag/v0.3.10"
) throws -> Data {
    let repository = "https://github.com/xvautier/bymyself-ai"
    var macOS = ["status": status, "version": offerVersion, "url": artifact, "sha256": checksum]
    macOS["distribution"] = distribution
    let pinned = repository + "/tree/" + String(repeating: "0", count: 40)
    return try JSONSerialization.data(withJSONObject: [
        "platforms": [
            "macos": macOS,
            "windows": ["status": "available", "version": "0.4.0"],
        ],
        "review": [
            "version": "0.4.0", "repository": repository, "toRevision": pinned,
            "releaseNotes": repository + "/releases/tag/v0.4.0",
        ],
        "reviews": [
            "0.3.10": [
                "version": reviewVersion, "repository": repository, "toRevision": pinned,
                "releaseNotes": reviewURL,
            ],
        ],
    ])
}
