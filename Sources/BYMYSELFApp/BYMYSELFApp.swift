import AppKit
import BYMYSELFCore
import CoreGraphics
import SwiftUI

@main
struct BYMYSELFApp: App {
    @NSApplicationDelegateAdaptor private var delegate: BYMYSELFDelegate
    @StateObject private var dataset = DatasetModel()

    var body: some Scene {
        Window("bymyself.ai", id: "dataset") {
            DatasetWindow(model: dataset)
                .frame(minWidth: 760, minHeight: 500)
                .onAppear { delegate.dataset = dataset }
        }
        .defaultSize(width: 1040, height: 680)
        .commands { CommandGroup(replacing: .newItem) {} }
    }
}

@MainActor
final class BYMYSELFDelegate: NSObject, NSApplicationDelegate {
    weak var dataset: DatasetModel?

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let dataset else { return .terminateNow }
        Task {
            await dataset.finishForTermination()
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }
}

private struct DatasetWindow: View {
    private enum Tab { case dataset, projects, localInference, inferenceLog }

    @ObservedObject var model: DatasetModel
    @StateObject private var appUpdate = AppUpdateModel()
    @State private var manuallyCovered = false
    @State private var active = NSApp.isActive
    @State private var mirrored = displayIsMirrored()
    @State private var confirmDonation = false
    @State private var donationCheckedAt = Date()
    @State private var selectedTab: Tab = .dataset
    @State private var showingInferenceMap = false
    @State private var updateLinkFailed = false
    @State private var inferenceFullScreen = InferenceFullScreenController()
    private static let donationURL: URL? = {
        let pattern = #"^https://((www\.)?buymeacoffee\.com|ko-fi\.com)/[A-Za-z0-9_-]+/?$"#
        guard let value = Bundle.main.object(forInfoDictionaryKey: "BYMYSELFDonationURL") as? String,
              value.range(of: pattern, options: .regularExpression) == value.startIndex..<value.endIndex else {
            return nil
        }
        return URL(string: value)
    }()
    private static let donationLabel = donationURL?.host == "ko-fi.com" ? "Support bymyself.ai on Ko-fi" : "Buy Me a Coffee"

    private var automaticallyCovered: Bool {
        (model.contents?.coverWhenInactive ?? true) && (mirrored || (!active && model.contents != nil))
    }

    var body: some View {
        Group {
            if manuallyCovered || automaticallyCovered {
                coveredView
            } else if let contents = model.contents {
                workspace(contents)
            } else {
                AuthenticationView(model: model)
            }
        }
        .background {
            WindowProtection(onWindowAttached: inferenceFullScreen.attach)
                .frame(width: 0, height: 0)
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if let notice = appUpdate.notice, !manuallyCovered, !automaticallyCovered, !showingInferenceMap {
                updateBanner(notice)
            }
        }
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                if model.contents != nil {
                    Button {
                        model.lock()
                    } label: {
                        Label("Lock Vault", systemImage: "lock")
                            .labelStyle(.iconOnly)
                    }
                    .keyboardShortcut("l", modifiers: [.command, .shift])
                    .help("Lock the vault")
                }
                Button {
                    manuallyCovered.toggle()
                } label: {
                    Label(manuallyCovered ? "Show Private Content" : "Cover Private Content",
                          systemImage: manuallyCovered ? "eye" : "eye.slash")
                        .labelStyle(.iconOnly)
                }
                .keyboardShortcut("p", modifiers: [.command, .shift])
                .help(manuallyCovered ? "Show private content" : "Cover private content before sharing")
                if Self.donationURL != nil, model.contents?.isDonationReminderDue(at: donationCheckedAt) == true {
                    Button {
                        confirmDonation = true
                    } label: {
                        Label(Self.donationLabel, systemImage: "cup.and.saucer")
                            .labelStyle(.iconOnly)
                    }
                    .help(Self.donationLabel)
                    .disabled(model.busy)
                }
            }
        }
        .alert("Open donation page?", isPresented: $confirmDonation, presenting: Self.donationURL) { url in
            Button("Cancel", role: .cancel) {}
            Button("Open Browser") {
                model.openDonationPage(url)
            }
        } message: { url in
            Text("This opens \(url.host ?? "the donation page") over HTTPS in your default browser. The donation button will be hidden for one month.")
        }
        .alert("Could not open the update page", isPresented: $updateLinkFailed) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("Open bymyself.ai in your browser to review the latest release.")
        }
        .task(id: model.contents?.donationHiddenUntil) {
            await refreshDonationReminder()
        }
        .task {
            appUpdate.checkAtLaunch()
            await model.discoverStartupSources()
        }
        .onAppear {
            active = NSApp.isActive
            mirrored = displayIsMirrored()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            active = true
            mirrored = displayIsMirrored()
            donationCheckedAt = Date()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in
            active = false
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)) { _ in
            mirrored = displayIsMirrored()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didEnterFullScreenNotification)) {
            inferenceFullScreen.didEnter($0)
        }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didExitFullScreenNotification)) {
            if inferenceFullScreen.didExit($0) && showingInferenceMap {
                showingInferenceMap = false
            }
        }
        .onChange(of: model.contents == nil) { _, locked in
            if locked {
                closeInferenceMap()
                selectedTab = .dataset
            }
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in
            model.lock()
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in
            model.lock()
        }
    }

    private func updateBanner(_ notice: AppUpdateModel.Notice) -> some View {
        VStack(spacing: 0) {
            HStack {
                Label("Version \(notice.version) is available", systemImage: "arrow.down.circle")
                    .font(.callout.weight(.medium))
                Spacer()
                Button("Update app") {
                    updateLinkFailed = !NSWorkspace.shared.open(notice.reviewURL)
                }
                .buttonStyle(.bordered)
                .help("Review this release on bymyself.ai")
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 8)
            Divider()
        }
        .background(.bar)
    }

    private func workspace(_ contents: VaultContents) -> some View {
        Group {
            if showingInferenceMap {
                FullScreenInferenceMap(
                    model: model,
                    contents: contents,
                    stop: stopInference,
                    close: closeInferenceMap
                )
            } else {
                TabView(selection: $selectedTab) {
                    LibraryView(model: model, contents: contents)
                        .tabItem { Label("Dataset", systemImage: "square.stack.3d.up") }
                        .tag(Tab.dataset)
                    ProjectsTab(model: model, contents: contents, matchRecords: startInference)
                        .tabItem { Label("Projects", systemImage: "folder") }
                        .tag(Tab.projects)
                    LocalInferenceTab(model: model, contents: contents, start: startInference, showMap: showInferenceMap)
                        .tabItem { Label("Local Inference", systemImage: "tag") }
                        .tag(Tab.localInference)
                    InferenceHistoryTab(model: model, contents: contents)
                        .tabItem { Label("Inference Log", systemImage: "list.bullet.rectangle") }
                        .tag(Tab.inferenceLog)
                }
            }
        }
    }

    private func startInference() {
        if model.startLocalInference() {
            showInferenceMap()
        }
    }

    private func showInferenceMap() {
        selectedTab = .localInference
        showingInferenceMap = true
        inferenceFullScreen.show()
    }

    private func closeInferenceMap() {
        showingInferenceMap = false
        inferenceFullScreen.hide()
    }

    private func stopInference() {
        model.stopLocalInference()
        // Keep an existing mapped dataset open when a later tagging pass is canceled.
        if model.contents?.localInferenceEnabled != true {
            closeInferenceMap()
        }
    }

    private func refreshDonationReminder() async {
        donationCheckedAt = Date()
        guard let hiddenUntil = model.contents?.donationHiddenUntil else { return }
        while hiddenUntil > donationCheckedAt {
            let interval = min(hiddenUntil.timeIntervalSince(donationCheckedAt), 32 * 24 * 60 * 60)
            do {
                try await Task.sleep(for: .seconds(interval))
            } catch {
                return
            }
            donationCheckedAt = Date()
        }
    }

    private var coveredView: some View {
        ContentUnavailableView {
            Label("Private content covered", systemImage: "eye.slash.fill")
        } description: {
            if automaticallyCovered && mirrored {
                Text("bymyself.ai detected a mirrored display.")
            } else if automaticallyCovered {
                Text("Return to bymyself.ai to continue.")
            } else {
                Text("Keep this cover on while sharing your screen.")
            }
        } actions: {
            if manuallyCovered && !automaticallyCovered {
                Button("Show Content") { manuallyCovered = false }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(nsColor: .windowBackgroundColor))
    }
}

@MainActor
private final class InferenceFullScreenController {
    private enum Transition { case entering, exiting }
    private weak var window: NSWindow?
    private var requested = false
    private var ownsFullScreen = false
    private var transition: Transition?

    func attach(_ window: NSWindow) {
        self.window = window
        reconcile()
    }

    func show() {
        requested = true
        reconcile()
    }

    func hide() {
        requested = false
        reconcile()
    }

    func didEnter(_ notification: Notification) {
        guard notification.object as? NSWindow === window, transition == .entering else { return }
        transition = nil
        reconcile()
    }

    // Return true for a system-initiated exit so the dataset can return to its tab.
    func didExit(_ notification: Notification) -> Bool {
        guard notification.object as? NSWindow === window else { return false }
        let initiatedByMap = transition == .exiting
        transition = nil
        ownsFullScreen = false
        if initiatedByMap {
            reconcile()
            return false
        }
        requested = false
        return true
    }

    private func reconcile() {
        guard let window, transition == nil else { return }
        let alreadyFullScreen = window.styleMask.contains(.fullScreen)
        if requested && !alreadyFullScreen {
            transition = .entering
            ownsFullScreen = true
            window.toggleFullScreen(nil)
        } else if !requested && ownsFullScreen && alreadyFullScreen {
            transition = .exiting
            window.toggleFullScreen(nil)
        }
    }
}

private func displayIsMirrored() -> Bool {
    NSScreen.screens.contains { screen in
        let key = NSDeviceDescriptionKey("NSScreenNumber")
        guard let id = (screen.deviceDescription[key] as? NSNumber)?.uint32Value else { return false }
        return CGDisplayIsInMirrorSet(id) != 0
    }
}

struct WindowProtection: NSViewRepresentable {
    var onWindowAttached: ((NSWindow) -> Void)?

    func makeNSView(context: Context) -> ProtectedView {
        let protected = ProtectedView()
        protected.onWindowAttached = onWindowAttached
        return protected
    }
    func updateNSView(_ nsView: ProtectedView, context: Context) {}

    final class ProtectedView: NSView {
        var onWindowAttached: ((NSWindow) -> Void)?

        override func viewWillMove(toWindow newWindow: NSWindow?) {
            super.viewWillMove(toWindow: newWindow)
            newWindow?.sharingType = .none
            newWindow?.isRestorable = false
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let window { onWindowAttached?(window) }
        }
    }
}

private struct AuthenticationView: View {
    @ObservedObject var model: DatasetModel
    @State private var passphrase = ""
    @State private var confirmation = ""
    @FocusState private var focusPassphrase: Bool

    private var creating: Bool { !model.vaultExists }
    private var passphraseIsValid: Bool {
        if creating {
            return passphrase.count >= Vault.minimumPassphraseLength && passphrase == confirmation
        }
        return !passphrase.isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Image(systemName: "square.stack.3d.up.fill")
                .font(.system(size: 36, weight: .medium))
                .foregroundStyle(Color.accentColor)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 7) {
                Text(creating ? "Your personal dataset" : "Unlock your dataset")
                    .font(.system(size: 34, weight: .semibold))
                Text(creating
                     ? "Make a private vault for the context you build with AI."
                     : "Enter your vault passphrase to browse your interactions.")
                    .foregroundStyle(.secondary)
            }
            VStack(spacing: 9) {
                SecureField("Vault passphrase", text: $passphrase)
                    .focused($focusPassphrase)
                    .accessibilityIdentifier("vault-passphrase")
                if creating {
                    SecureField("Confirm passphrase", text: $confirmation)
                        .accessibilityIdentifier("vault-confirmation")
                }
            }
            .textFieldStyle(.roundedBorder)
            .controlSize(.large)
            .disabled(model.busy)
            if creating {
                Text("Use a long, unique passphrase of at least \(Vault.minimumPassphraseLength) characters. bymyself.ai has no recovery key.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            if let failure = model.failure {
                Text(failure).font(.callout).foregroundStyle(.red)
            }
            HStack {
                Button(creating ? "Create Vault" : "Unlock Vault", action: submit)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!passphraseIsValid || model.busy)
                if model.busy {
                    ProgressView().controlSize(.small)
                }
            }
            if model.vaultExists {
                Button("Open Local HTML Index", action: model.openIndex)
                    .buttonStyle(.link)
            }
        }
        .frame(width: 378)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(nsColor: .windowBackgroundColor))
        .onAppear { focusPassphrase = true }
    }

    private func submit() {
        guard passphraseIsValid, !model.busy else { return }
        model.authenticate(passphrase)
        passphrase = ""
        confirmation = ""
    }
}
