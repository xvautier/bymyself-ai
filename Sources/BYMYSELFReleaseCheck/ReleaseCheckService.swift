import Foundation
import ReleaseUpdates

private final class ReleaseCheckService: NSObject, ReleaseCheckProtocol {
    func checkForUpdate(installedVersion: String, reply: @escaping @Sendable (String?) -> Void) {
        guard ReleaseUpdates.reviewURL(version: installedVersion) != nil else {
            reply(nil)
            return
        }
        Task.detached { [installedVersion, reply] in
            guard let data = await ReleaseCheckService.releaseManifest() else {
                reply(nil)
                return
            }
            reply(ReleaseUpdates.availableMacOSVersion(manifest: data, installedVersion: installedVersion))
        }
    }

    private static func releaseManifest() async -> Data? {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.httpCookieAcceptPolicy = .never
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 6
        config.timeoutIntervalForResource = 9

        let session = URLSession(configuration: config, delegate: ReleaseSessionDelegate(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: ReleaseUpdates.manifestURL, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("en", forHTTPHeaderField: "Accept-Language")
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        request.setValue("bymyself-release-check", forHTTPHeaderField: "User-Agent")

        do {
            let (bytes, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                  http.url == ReleaseUpdates.manifestURL, http.mimeType == "application/json",
                  http.expectedContentLength <= ReleaseUpdates.maximumManifestBytes else { return nil }
            var data = Data()
            for try await byte in bytes {
                guard data.count < ReleaseUpdates.maximumManifestBytes else { return nil }
                data.append(byte)
            }
            return data
        } catch {
            return nil
        }
    }
}

private final class ReleaseSessionDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let isServerTrust = challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
        completionHandler(isServerTrust ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let isServerTrust = challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
        completionHandler(isServerTrust ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
    }
}

private final class ReleaseCheckListenerDelegate: NSObject, NSXPCListenerDelegate {
    func listener(_ listener: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection) -> Bool {
        connection.exportedInterface = NSXPCInterface(with: ReleaseCheckProtocol.self)
        connection.exportedObject = ReleaseCheckService()
        connection.resume()
        return true
    }
}

@main
enum ReleaseCheckMain {
    static func main() {
        let delegate = ReleaseCheckListenerDelegate()
        let listener = NSXPCListener.service()
        listener.delegate = delegate
        withExtendedLifetime(delegate) { listener.resume() }
    }
}
