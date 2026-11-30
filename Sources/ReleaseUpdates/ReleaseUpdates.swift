import Foundation

@objc(BYMYSELFReleaseCheckProtocol)
public protocol ReleaseCheckProtocol {
    func checkForUpdate(installedVersion: String, reply: @escaping @Sendable (String?) -> Void)
}

public enum ReleaseUpdates {
    public static let serviceName = "com.coompose.vault.release-check"
    public static let manifestURL = URL(string: "https://bymyself.ai/releases.json")!
    public static let maximumManifestBytes = 1_048_576

    private static let origin = "https://bymyself.ai"
    private static let repository = "https://github.com/xvautier/bymyself-ai"

    public static func reviewURL(version: String) -> URL? {
        guard versionComponents(version) != nil else { return nil }
        return URL(string: origin + "/#download-macos-" + version)
    }

    public static func isNewer(version: String, than installedVersion: String) -> Bool {
        guard let current = versionComponents(installedVersion),
              let candidate = versionComponents(version) else { return false }
        return current.lexicographicallyPrecedes(candidate)
    }

    public static func availableMacOSVersion(manifest data: Data, installedVersion: String) -> String? {
        guard data.count <= maximumManifestBytes,
              let manifest = try? JSONDecoder().decode(Manifest.self, from: data),
              let release = manifest.platforms.macos, ["available", "ready"].contains(release.status),
              let version = release.version, isNewer(version: version, than: installedVersion),
              release.distribution == nil,
              let checksum = release.sha256, checksum.wholeMatch(of: #/[a-f0-9]{64}/#) != nil,
              let artifact = release.url, isMacOSArtifact(artifact, version: version),
              let review = manifest.reviews?[version] ?? manifest.review,
              isOfficialReview(review, version: version) else { return nil }
        return version
    }

    private static func versionComponents(_ value: String) -> [Int]? {
        guard value.utf8.count <= 32,
              value.wholeMatch(of: #/(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)/#) != nil else {
            return nil
        }
        let components = value.split(separator: ".").compactMap { Int($0) }
        return components.count == 3 ? components : nil
    }

    private static func isMacOSArtifact(_ artifact: String, version: String) -> Bool {
        let path = "/releases/" + version + "/"
        let prefixes = [
            path, origin + path, repository + "/releases/download/v" + version + "/",
            repository + "/releases/download/" + version + "/",
        ]
        guard let prefix = prefixes.first(where: { artifact.hasPrefix($0) }) else { return false }
        let filename = artifact.dropFirst(prefix.count)
        return filename.wholeMatch(of: #/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:zip|dmg|pkg)/#) != nil
    }

    private static func isOfficialReview(_ review: Manifest.Review, version: String) -> Bool {
        let taggedNotes = repository + "/releases/tag/"
        guard review.version == version,
              [repository, repository + "/"].contains(review.repository),
              [taggedNotes + "v" + version, taggedNotes + version].contains(review.releaseNotes),
              let target = pinnedRevision(review.toRevision) else { return false }
        if review.fromRevision == nil, review.comparison == nil { return true }
        guard let source = review.fromRevision.flatMap(pinnedRevision) else { return false }
        return review.comparison == repository + "/compare/" + source + "..." + target
    }

    private static func pinnedRevision(_ url: String) -> String? {
        let prefixes = [repository + "/tree/", repository + "/commit/"]
        guard let prefix = prefixes.first(where: { url.hasPrefix($0) }) else { return nil }
        let revision = url.dropFirst(prefix.count)
        guard revision.wholeMatch(of: #/(?:[a-f0-9]{40}|[a-f0-9]{64})/#) != nil else { return nil }
        return String(revision)
    }

    private struct Manifest: Decodable {
        struct Platforms: Decodable {
            let macos: Offer?
        }

        struct Offer: Decodable {
            let status: String
            let version: String?
            let distribution: String?
            let url: String?
            let sha256: String?
        }

        struct Review: Decodable {
            let version: String
            let repository: String
            let releaseNotes: String
            let toRevision: String
            let fromRevision: String?
            let comparison: String?
        }

        let platforms: Platforms
        let review: Review?
        let reviews: [String: Review]?
    }
}
