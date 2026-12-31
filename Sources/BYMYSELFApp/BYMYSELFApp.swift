import AppKit
import BYMYSELFCore
import CoreGraphics
import SwiftUI

struct BYMYSELFApp: App {
    @NSApplicationDelegateAdaptor private var delegate: BYMYSELFDelegate
    @StateObject private var dataset = DatasetModel()
    @StateObject private var installation = ModelInstallation()

    var body: some Scene {
        Window("bymyself.ai", id: "dataset") {
            DatasetWindow(model: dataset)
                .environmentObject(installation)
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
    private enum Tab: String, CaseIterable {
        case home = "Home"
        case dataset = "Dataset"
        case classification = "Classification"
        case projects = "Projects"
    }

    @ObservedObject var model: DatasetModel
    @State private var manuallyCovered = false
    @State private var exploringSample = false
    @State private var confirmScreenshots = false
    @State private var screenshotInterval: ClosedRange<Date>?
    @State private var active = NSApp.isActive
    @State private var mirrored = displayIsMirrored()
    @State private var selectedTab: Tab = .home
    @State private var requestedBrief: UUID?
    @State private var homeImport = false
    @State private var showShareDraft = false
    @State private var selectedSource: UUID?
    @State private var selectedRecord: String?
    @State private var datasetSearch = ""
    @State private var showingActivity = false
    @State private var preferLLM = false
    @State private var activitySelection: UUID?
    @State private var selectedEvaluation: UUID?
    @State private var selectedProject: UUID?

    private var canAllowScreenshots: Bool {
        (exploringSample || model.contents != nil) && !manuallyCovered && !mirrored && !showShareDraft
    }

    private var screenshotsAllowed: Bool {
        canAllowScreenshots && screenshotInterval != nil
    }

    private var automaticallyCovered: Bool {
        (model.contents?.coverWhenInactive ?? true) &&
            (mirrored || (!active && model.contents != nil && !screenshotsAllowed))
    }

    private func endScreenshots() {
        confirmScreenshots = false
        screenshotInterval = nil
    }

    private func lock() {
        endScreenshots()
        exploringSample = false
        model.lock()
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            if manuallyCovered || automaticallyCovered {
                coveredView
            } else if let contents = model.contents {
                workspace(contents)
            } else {
                AuthenticationView(model: model, exploringSample: $exploringSample)
            }
        }
        .foregroundStyle(WorkbenchTheme.ink)
        .tint(WorkbenchTheme.blue)
        .background(WorkbenchTheme.paper)
        .preferredColorScheme(.light)
        .background { WindowProtection().frame(width: 0, height: 0) }
        .environment(\.screenshotsAllowed, screenshotsAllowed)
        .task(id: screenshotInterval) {
            guard let interval = screenshotInterval else { return }
            try? await Task.sleep(for: .seconds(max(0, interval.upperBound.timeIntervalSinceNow)))
            guard !Task.isCancelled, screenshotInterval == interval else { return }
            endScreenshots()
        }
        .onChange(of: canAllowScreenshots) { _, allowed in
            if !allowed { endScreenshots() }
        }
        .task(id: model.contents != nil) {
            if model.contents != nil { await model.discoverStartupSources() }
        }
        .onAppear {
            active = NSApp.isActive
            mirrored = displayIsMirrored()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            active = true
            mirrored = displayIsMirrored()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in
            active = false
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)) { _ in
            mirrored = displayIsMirrored()
        }
        .onChange(of: model.contents == nil) { _, locked in
            endScreenshots()
            exploringSample = false
            if locked {
                showingActivity = false
                preferLLM = false
                activitySelection = nil
                selectedTab = .home
                requestedBrief = nil
                homeImport = false
                showShareDraft = false
                selectedSource = nil
                selectedRecord = nil
                datasetSearch = ""
                selectedEvaluation = nil
                selectedProject = nil
            }
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in
            lock()
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in
            lock()
        }
    }

    private var screenshotButton: some View {
        Button {
            if screenshotInterval == nil { confirmScreenshots = true }
            else { endScreenshots() }
        } label: {
            if let interval = screenshotInterval {
                HStack(spacing: 6) {
                    Label("End Screenshots", systemImage: "camera.fill")
                    Text(timerInterval: interval, countsDown: true)
                        .monospacedDigit()
                        .frame(width: 40)
                }
            } else {
                Label("Screenshots…", systemImage: "camera")
            }
        }
        .buttonStyle(WorkbenchButtonStyle(prominent: screenshotsAllowed))
        .accessibilityIdentifier("screenshot-mode")
        .help(screenshotsAllowed
              ? "Visible even when inactive. Press Shift–Command–4 for a selection or Shift–Command–5 for options."
              : "Temporarily allow screenshots of this window and its sheets")
        .alert("Allow screenshots for two minutes?", isPresented: $confirmScreenshots) {
            Button("Cancel", role: .cancel) {}
            Button("Allow Screenshots") {
                guard canAllowScreenshots else { return }
                let start = Date()
                screenshotInterval = start...start.addingTimeInterval(120)
            }
        } message: {
            Text("This window and its sheets will stay visible when you switch apps. Screen recording or sharing can expose private text. Press Shift–Command–4 to capture a selection or Shift–Command–5 for screenshot options.")
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "asterisk")
                    .font(.system(size: 14, weight: .heavy))
                    .foregroundStyle(WorkbenchTheme.blue)
                    .accessibilityHidden(true)
                HStack(spacing: 0) {
                    Text("bymyself")
                    Text(".ai").foregroundStyle(WorkbenchTheme.blue)
                }
                .font(WorkbenchTheme.mono(21, bold: true))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("bymyself.ai")
            }
            Spacer()
            if canAllowScreenshots && !automaticallyCovered { screenshotButton }
            Button {
                endScreenshots()
                manuallyCovered.toggle()
            } label: {
                Label(manuallyCovered ? "Show Content" : "Cover Screen",
                      systemImage: manuallyCovered ? "eye" : "eye.slash")
            }
            .keyboardShortcut("p", modifiers: [.command, .shift])
            .help(manuallyCovered ? "Show private content" : "Cover private content before sharing")
            if model.contents != nil {
                Button("Lock Vault", systemImage: "lock", action: lock)
                    .keyboardShortcut("l", modifiers: [.command, .shift])
            }
        }
        .buttonStyle(WorkbenchButtonStyle())
        .frame(minHeight: 54)
        .padding(.horizontal, 24)
    }

    private func home(_ contents: VaultContents) -> ContinuityHome {
        let persist: ContinuityWriter = { edit, revision, completion in
            model.saveContinuity(edit, revision: revision, completion: completion)
        }
        let refresh: (() -> Void)? = contents.sources.isEmpty ? nil : { model.refreshConnectedSources() }
        let stop: (() -> Void)? = model.canStopImport ? { model.stopImport() } : nil
        return ContinuityHome(
            session: model.continuity, contents: contents, busy: model.busy,
            status: model.failure ?? model.status, failed: model.failure != nil,
            save: persist,
            openBrief: { projectID in
                selectedProject = projectID
                requestedBrief = projectID
                selectedTab = .projects
            },
            openRecords: { selectedTab = .dataset },
            openProjects: { selectedTab = .projects },
            reviewSources: { homeImport = true },
            importFolder: { model.fullImport() },
            refresh: refresh,
            stopImport: stop,
            protectHandoff: { endScreenshots() }
        )
    }

    private var tabs: some View {
        HStack(spacing: 4) {
            ForEach(Tab.allCases, id: \.self) { tab in
                Button { showingActivity = false; selectedTab = tab } label: {
                    Text(tab.rawValue)
                        .font(WorkbenchTheme.mono(14, bold: true))
                        .foregroundStyle(!showingActivity && selectedTab == tab ? WorkbenchTheme.ink : WorkbenchTheme.blue)
                        .padding(.horizontal, 15)
                        .padding(.vertical, 10)
                        .background(!showingActivity && selectedTab == tab ? WorkbenchTheme.panel : Color.clear)
                        .overlay {
                            if !showingActivity && selectedTab == tab { Rectangle().strokeBorder(WorkbenchTheme.edge) }
                        }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(!showingActivity && selectedTab == tab ? .isSelected : [])
            }
            Spacer(minLength: 0)
            ModelActivityButton(log: model.activity, classifying: model.localInferenceProgress != nil,
                                showing: $showingActivity)
                .padding(.bottom, 5)
        }
        .onChange(of: showingActivity) { _, visible in if !visible { preferLLM = false } }
        .overlay(alignment: .bottom) {
            Rectangle().fill(WorkbenchTheme.edge).frame(height: 1)
        }
    }

    private func workspace(_ contents: VaultContents) -> some View {
        VStack(spacing: 12) {
            if selectedTab == .dataset && !showingActivity {
                HStack {
                    Text("\(contents.records.count.formatted()) \(contents.records.count == 1 ? "interaction" : "interactions")")
                        .font(WorkbenchTheme.mono(14, bold: true))
                        .foregroundStyle(WorkbenchTheme.muted)
                    Spacer()
                    Button("Prepare to Share…", systemImage: "square.and.arrow.up") {
                        endScreenshots()
                        showShareDraft = true
                    }
                    .buttonStyle(WorkbenchButtonStyle())
                    .disabled(model.busy)
                    .help("Review and save a local sharing draft")
                }
            }
            tabs
            Group {
                switch selectedTab {
                case .home:
                    home(contents)
                case .dataset:
                    LibraryView(model: model, contents: contents, selectedSource: $selectedSource,
                                selectedRecord: $selectedRecord, search: $datasetSearch, endScreenshots: endScreenshots)
                case .classification:
                    ClassificationView(model: model, contents: contents, selectedEventID: $selectedEvaluation) {
                        preferLLM = true
                        showingActivity = true
                    }
                case .projects:
                    ProjectsTab(model: model, contents: contents, selectedProjectID: $selectedProject,
                                requestedBrief: $requestedBrief)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .opacity(showingActivity ? 0 : 1)
            .disabled(showingActivity)
            .accessibilityHidden(showingActivity)
            .overlay {
                if showingActivity {
                    let count = (model.localInferenceWorkingHistory ?? contents.inferenceEvents)?.count ?? 0
                    ModelActivityView(log: model.activity, eventCount: count,
                                      preferLLM: preferLLM || model.activity.qwen.progress != nil || !model.activity.calls.isEmpty,
                                      controls: QwenControls(session: model.activity.qwen, count: contents.records.count,
                                          pending: contents.records.lazy.filter { contents.needsQwen($0) }.count,
                                          blocked: model.busy || model.activity.running, start: model.startQwen),
                                      close: { showingActivity = false }) { showQwen in
                        ClassificationView(model: model, contents: contents, selectedEventID: $activitySelection, showQwen: showQwen)
                    }
                }
            }
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 20)
        .onChange(of: model.sourceSuggestions, initial: true) {
            guard selectedTab == .home, !showingActivity, contents.records.isEmpty else { return }
            if model.shouldOfferStartupSources(in: contents) { homeImport = true }
        }
        .sheet(isPresented: $homeImport) { SourceReviewPicker(model: model) }
        .sheet(isPresented: $showShareDraft) {
            ShareDraftView(model: model, records: contents.records)
        }
    }

    private var coveredView: some View {
        let message = automaticallyCovered && mirrored
            ? "Screen mirroring is active."
            : automaticallyCovered ? "Return to bymyself.ai to continue." : nil
        return VStack(spacing: 12) {
            WorkbenchEmpty(title: "Private content covered", message: message, symbol: "eye.slash.fill")
                .fixedSize(horizontal: false, vertical: true)
            if manuallyCovered && !automaticallyCovered {
                Button("Show Content") { manuallyCovered = false }
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
            }
        }
        .padding(20)
        .frame(width: 375)
        .workbenchPanel()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private func displayIsMirrored() -> Bool {
    NSScreen.screens.contains { screen in
        let key = NSDeviceDescriptionKey("NSScreenNumber")
        guard let id = (screen.deviceDescription[key] as? NSNumber)?.uint32Value else { return false }
        return CGDisplayIsInMirrorSet(id) != 0
    }
}

// Only the vault hierarchy inherits this temporary exception, including sheets
// opened during a capture. Other windows keep the protected default.
private struct ScreenshotPermissionKey: EnvironmentKey {
    static let defaultValue = false
}

private extension EnvironmentValues {
    var screenshotsAllowed: Bool {
        get { self[ScreenshotPermissionKey.self] }
        set { self[ScreenshotPermissionKey.self] = newValue }
    }
}

struct WindowProtection: NSViewRepresentable {
    @Environment(\.screenshotsAllowed) private var screenshotsAllowed

    func makeNSView(context: Context) -> ProtectedView { ProtectedView() }

    func updateNSView(_ nsView: ProtectedView, context: Context) {
        nsView.screenshotsAllowed = screenshotsAllowed
    }

    final class ProtectedView: NSView {
        var screenshotsAllowed = false {
            didSet {
                if oldValue != screenshotsAllowed { window?.sharingType = screenshotsAllowed ? .readOnly : .none }
            }
        }

        override func viewWillMove(toWindow newWindow: NSWindow?) {
            super.viewWillMove(toWindow: newWindow)
            if window !== newWindow { window?.sharingType = .none }
            newWindow?.sharingType = screenshotsAllowed ? .readOnly : .none
            newWindow?.isRestorable = false
        }
    }
}

private struct AuthenticationView: View {
    @ObservedObject var model: DatasetModel
    @Binding var exploringSample: Bool
    @State private var passphrase = ""
    @State private var confirmation = ""
    @State private var openSharingPackage = false
    @FocusState private var focusPassphrase: Bool

    private var creating: Bool { !model.vaultExists }
    private var passphraseIsValid: Bool {
        if creating {
            return passphrase.count >= Vault.minimumPassphraseLength && passphrase == confirmation
        }
        return !passphrase.isEmpty
    }

    var body: some View {
        Group {
            if exploringSample {
                SampleLibraryView(exitLabel: creating ? "Back to vault setup" : "Back to unlock") {
                    exploringSample = false
                }
            } else {
                ScrollView {
                    vaultForm
                        .padding(24)
                        .frame(maxWidth: .infinity)
                }
                .defaultScrollAnchor(.center)
                .onAppear { focusPassphrase = true }
            }
        }
        .sheet(isPresented: $openSharingPackage) { ShareReaderView() }
    }

    private var vaultForm: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 7) {
                Text(creating ? "Your personal dataset" : "Unlock your dataset")
                    .font(WorkbenchTheme.mono(29, bold: true))
                Text(creating ? "Create a private vault for the conversations and notes you want to keep on this Mac."
                     : "Enter your vault passphrase to browse your saved interactions.")
                    .foregroundStyle(WorkbenchTheme.muted)
            }
            VStack(spacing: 9) {
                SecureField("Vault passphrase", text: $passphrase)
                    .focused($focusPassphrase)
                    .accessibilityIdentifier("vault-passphrase")
                    .workbenchField()
                if creating {
                    SecureField("Confirm passphrase", text: $confirmation)
                        .accessibilityIdentifier("vault-confirmation")
                        .workbenchField()
                }
            }
            .textFieldStyle(.plain)
            .controlSize(.large)
            .disabled(model.busy)
            if creating {
                Text("Use at least \(Vault.minimumPassphraseLength) characters. Keep your passphrase somewhere safe. It cannot be reset.")
                    .font(.callout)
                    .foregroundStyle(WorkbenchTheme.muted)
            }
            if creating && !confirmation.isEmpty && confirmation != passphrase {
                Text("The passphrases differ. Enter the same passphrase in both fields.")
                    .font(.callout)
                    .foregroundStyle(WorkbenchTheme.error)
            }
            if let failure = model.failure {
                Text(failure).font(.callout).foregroundStyle(WorkbenchTheme.error)
            }
            HStack {
                Button(creating ? "Create Vault" : "Unlock Vault", action: submit)
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
                    .controlSize(.large)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!passphraseIsValid || model.busy)
                if model.busy {
                    ProgressView().controlSize(.small)
                }
            }
            Button("Explore sample dataset") {
                passphrase = ""
                confirmation = ""
                exploringSample = true
            }
            .buttonStyle(.link)
            .disabled(model.busy)
            Button("Open Encrypted Share…") { openSharingPackage = true }
                .buttonStyle(.link)
            if model.vaultExists {
                Button("Open Local HTML Index", action: model.openIndex)
                    .buttonStyle(.link)
            }
        }
        .padding(27)
        .frame(width: 435, alignment: .leading)
        .workbenchPanel()
    }

    private func submit() {
        guard passphraseIsValid, !model.busy else { return }
        model.authenticate(passphrase)
        passphrase = ""
        confirmation = ""
    }
}
