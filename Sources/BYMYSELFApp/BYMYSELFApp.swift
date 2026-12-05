import AppKit
import BYMYSELFCore
import CoreGraphics
import SwiftUI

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
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("Add a Device…", action: DeviceLink.open)
            }
        }
    }
}

@MainActor
private enum DeviceLink {
    static func open() {
        let url = Bundle.main.bundleURL.appending(path: "Contents/Helpers/Bymyself Devices.app")
        guard Bundle(url: url)?.bundleIdentifier == "ai.bymyself.devices" else {
            presentError("Install a build that includes Bymyself Devices, then try again.")
            return
        }
        Task {
            do {
                _ = try await NSWorkspace.shared.openApplication(at: url, configuration: .init())
            } catch {
                presentError(error.localizedDescription)
            }
        }
    }

    private static func presentError(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "Couldn’t open Bymyself Devices"
        alert.informativeText = message
        alert.runModal()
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
        case dataset = "Dataset"
        case classification = "Classification"
        case projects = "Projects"
    }

    @ObservedObject var model: DatasetModel
    @State private var manuallyCovered = false
    @State private var active = NSApp.isActive
    @State private var mirrored = displayIsMirrored()
    @State private var selectedTab: Tab = .dataset
    @State private var showShareDraft = false
    @State private var selectedSource: UUID?
    @State private var selectedRecord: String?
    @State private var datasetSearch = ""
    @State private var selectedEvaluation: UUID?
    @State private var selectedProject: UUID?

    private var automaticallyCovered: Bool {
        (model.contents?.coverWhenInactive ?? true) && (mirrored || (!active && model.contents != nil))
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            if manuallyCovered || automaticallyCovered {
                coveredView
            } else if let contents = model.contents {
                workspace(contents)
            } else {
                AuthenticationView(model: model)
            }
        }
        .foregroundStyle(WorkbenchTheme.ink)
        .tint(WorkbenchTheme.blue)
        .background(WorkbenchTheme.paper)
        .preferredColorScheme(.light)
        .background { WindowProtection().frame(width: 0, height: 0) }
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
            if locked {
                selectedTab = .dataset
                showShareDraft = false
                selectedSource = nil
                selectedRecord = nil
                datasetSearch = ""
                selectedEvaluation = nil
                selectedProject = nil
            }
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in
            model.lock()
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in
            model.lock()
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
            Button("Add a Device…", systemImage: "plus.rectangle.on.rectangle", action: DeviceLink.open)
                .help("Open Bymyself Devices to find and pair an appliance on your local network")
            Button {
                manuallyCovered.toggle()
            } label: {
                Label(manuallyCovered ? "Show Content" : "Cover Screen",
                      systemImage: manuallyCovered ? "eye" : "eye.slash")
            }
            .keyboardShortcut("p", modifiers: [.command, .shift])
            .help(manuallyCovered ? "Show private content" : "Cover private content before sharing")
            if model.contents != nil {
                Button("Lock Vault", systemImage: "lock", action: model.lock)
                    .keyboardShortcut("l", modifiers: [.command, .shift])
            }
        }
        .buttonStyle(WorkbenchButtonStyle())
        .frame(minHeight: 54)
        .padding(.horizontal, 24)
    }

    private func workspace(_ contents: VaultContents) -> some View {
        VStack(spacing: 12) {
            HStack(spacing: 16) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Your personal dataset").font(WorkbenchTheme.mono(29, bold: true))
                        .accessibilityAddTraits(.isHeader)
                    Text("\(contents.records.count.formatted()) \(contents.records.count == 1 ? "interaction" : "interactions")")
                        .font(.callout)
                        .foregroundStyle(WorkbenchTheme.muted)
                }
                Spacer()
                Button("Prepare to Share…", systemImage: "square.and.arrow.up") { showShareDraft = true }
                    .buttonStyle(WorkbenchButtonStyle())
                    .disabled(model.busy)
                    .help("Review and save a local sharing draft")
            }
            HStack(spacing: 4) {
                ForEach(Tab.allCases, id: \.self) { tab in
                    Button { selectedTab = tab } label: {
                        Text(tab.rawValue)
                            .font(WorkbenchTheme.mono(14, bold: true))
                            .foregroundStyle(selectedTab == tab ? WorkbenchTheme.ink : WorkbenchTheme.blue)
                            .padding(.horizontal, 15)
                            .padding(.vertical, 10)
                            .background(selectedTab == tab ? WorkbenchTheme.panel : Color.clear)
                            .overlay {
                                if selectedTab == tab { Rectangle().strokeBorder(WorkbenchTheme.edge) }
                            }
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selectedTab == tab ? .isSelected : [])
                }
                Spacer(minLength: 0)
            }
            .overlay(alignment: .bottom) {
                Rectangle().fill(WorkbenchTheme.edge).frame(height: 1)
            }
            Group {
                switch selectedTab {
                case .dataset:
                    LibraryView(model: model, contents: contents, selectedSource: $selectedSource,
                                selectedRecord: $selectedRecord, search: $datasetSearch)
                case .classification:
                    ClassificationView(model: model, contents: contents, selectedEventID: $selectedEvaluation)
                case .projects:
                    ProjectsTab(model: model, contents: contents, selectedProjectID: $selectedProject)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 20)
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

struct WindowProtection: NSViewRepresentable {
    func makeNSView(context: Context) -> ProtectedView { ProtectedView() }
    func updateNSView(_ nsView: ProtectedView, context: Context) {}

    final class ProtectedView: NSView {
        override func viewWillMove(toWindow newWindow: NSWindow?) {
            super.viewWillMove(toWindow: newWindow)
            newWindow?.sharingType = .none
            newWindow?.isRestorable = false
        }
    }
}

private struct AuthenticationView: View {
    @ObservedObject var model: DatasetModel
    @State private var passphrase = ""
    @State private var confirmation = ""
    @State private var openSharingPackage = false
    @State private var exploringSample = false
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
