import Combine
import Foundation
import ReleaseUpdates

@MainActor
final class AppUpdateModel: ObservableObject {
    struct Notice {
        let version: String
        let reviewURL: URL
    }

    @Published private(set) var notice: Notice?
    private var checkedAtLaunch = false
    private var connection: NSXPCConnection?

    func checkAtLaunch() {
        guard !checkedAtLaunch else { return }
        checkedAtLaunch = true
        guard let installedVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else {
            return
        }

        let connection = NSXPCConnection(serviceName: ReleaseUpdates.serviceName)
        self.connection = connection
        let finish: @Sendable (String?) -> Void = { [weak self] version in
            Task { @MainActor in self?.finishCheck(version, installedVersion: installedVersion) }
        }
        connection.remoteObjectInterface = NSXPCInterface(with: ReleaseCheckProtocol.self)
        connection.invalidationHandler = { finish(nil) }
        connection.interruptionHandler = { finish(nil) }
        connection.resume()
        guard let service = connection.remoteObjectProxyWithErrorHandler({ _ in finish(nil) }) as? ReleaseCheckProtocol else {
            finish(nil)
            return
        }
        service.checkForUpdate(installedVersion: installedVersion, reply: finish)
    }

    private func finishCheck(_ version: String?, installedVersion: String) {
        guard let connection else { return }
        self.connection = nil
        connection.invalidate()
        guard let version, ReleaseUpdates.isNewer(version: version, than: installedVersion),
              let reviewURL = ReleaseUpdates.reviewURL(version: version) else { return }
        notice = Notice(version: version, reviewURL: reviewURL)
    }
}
