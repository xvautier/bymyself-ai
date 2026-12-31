import AppKit
import BYMYSELFCore
import SwiftUI

/// A model belongs to this Mac account, independent of any vault, sample or brief.
/// This object never holds user messages, model output or security-scoped bookmarks.
@MainActor
final class ModelInstallation: ObservableObject {
    enum Phase: Equatable {
        case checking
        case available
        case installing(Int)
        case installed(URL)
        case removing
        case failed(String, damaged: Bool)
    }

    @Published private(set) var phase: Phase = .checking
    private let store: OfflineModelStore
    private let bundled: URL?
    private var operation: Task<URL?, Error>?
    private var picker: NSOpenPanel?

    static var includedModel: URL? {
        Bundle.main.url(forResource: OfflineModelStore.filename, withExtension: nil, subdirectory: "ModelPack")
    }

    init(store: OfflineModelStore = .init(), bundled: URL? = ModelInstallation.includedModel) {
        self.store = store
        self.bundled = bundled
        perform(.checking) { try store.installedURL() }
    }

    var url: URL? {
        if case let .installed(url) = phase { return url }
        return nil
    }

    var includesModel: Bool { bundled != nil }

    func install() {
        guard operation == nil, picker == nil, url == nil else { return }
        if let bundled {
            install(from: bundled)
            return
        }
        // A source-only build has no model pack. Ask for the same pinned local file.
        let panel = NSOpenPanel()
        panel.title = "Install model"
        panel.prompt = "Install model"
        panel.message = "Choose the local Qwen2.5 1.5B Instruct Q4_K_M file. The app will verify it and keep a private copy for classification and narrative."
        panel.canDownloadUbiquitousContents = false
        panel.canResolveUbiquitousConflicts = false
        panel.resolvesAliases = false
        panel.showsHiddenFiles = true
        picker = panel
        panel.begin { [weak self, weak panel] result in
            guard let self, let panel, self.picker === panel else { return }
            self.picker = nil
            if result == .OK, let url = panel.url { self.install(from: url) }
        }
    }

    private func install(from source: URL) {
        let (updates, progress) = AsyncStream<Int>.makeStream(bufferingPolicy: .bufferingNewest(1))
        let store = store
        perform(.installing(0)) {
            defer { progress.finish() }
            return try store.install(from: source) { bytes, total in
                if total > 0 { progress.yield(min(100, bytes * 100 / total)) }
            }
        }
        Task { [weak self] in
            for await percent in updates {
                guard let self, case let .installing(previous) = self.phase else { return }
                if percent > previous { self.phase = .installing(percent) }
            }
        }
    }

    func cancel() {
        if case .installing = phase { operation?.cancel() }
    }

    func remove() {
        guard operation == nil, picker == nil else { return }
        let store = store
        perform(.removing) {
            try store.remove()
            return nil
        }
    }

    private func perform(_ state: Phase, action: @escaping @Sendable () throws -> URL?) {
        phase = state
        let task = Task.detached(priority: .userInitiated) { try action() }
        operation = task
        Task {
            defer { operation = nil }
            do {
                let result = try await task.value
                phase = result.map(Phase.installed) ?? .available
            } catch is CancellationError {
                phase = .available
            } catch OfflineModelStore.Failure.damaged {
                phase = .failed("The installed model failed verification. Remove it and install again.", damaged: true)
            } catch {
                phase = .failed(error.localizedDescription, damaged: state == .removing)
            }
        }
    }
}

/// Shared between classification and narrative, including the pre-unlock sample.
struct InstallModelControls: View {
    @EnvironmentObject private var installation: ModelInstallation
    let chooseOnce: () -> Void
    @State private var confirmRemoval = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                switch installation.phase {
                case .checking:
                    ProgressView().controlSize(.small)
                    Text("Checking installed model…")
                case .installing(let percent):
                    ProgressView(value: Double(percent), total: 100).frame(maxWidth: 150)
                    Text("Installing · \(percent)%").monospacedDigit()
                    Button("Cancel", role: .cancel, action: installation.cancel)
                case .removing:
                    ProgressView().controlSize(.small)
                    Text("Removing model…")
                case .installed:
                    Label("Installed", systemImage: "checkmark.circle.fill")
                        .font(WorkbenchTheme.mono(12, bold: true))
                        .foregroundStyle(WorkbenchTheme.navy)
                    Text("Qwen2.5 1.5B Instruct").lineLimit(1)
                    Spacer(minLength: 0)
                    options
                case .failed(_, damaged: true):
                    Button("Remove model…") { confirmRemoval = true }
                    Button("Use a file…", action: chooseOnce)
                case .available, .failed:
                    Button("Install model", systemImage: "arrow.down.to.line", action: installation.install)
                        .buttonStyle(WorkbenchButtonStyle(prominent: true))
                        .accessibilityIdentifier("install-qwen")
                        .help("Verify and install Qwen for classification and narratives on this Mac")
                    Text(installation.includesModel ? "Qwen2.5 · 940 MiB · offline" : "From a local GGUF file · 940 MiB")
                        .foregroundStyle(WorkbenchTheme.muted)
                    Spacer(minLength: 0)
                    Button("Use a file…", action: chooseOnce)
                        .help("Use a different compatible model without installing it")
                }
            }
            .buttonStyle(WorkbenchButtonStyle())
            if case let .failed(message, _) = installation.phase {
                Text(verbatim: message)
                    .foregroundStyle(WorkbenchTheme.error)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .font(.callout)
        .alert("Remove the installed model?", isPresented: $confirmRemoval) {
            Button("Cancel", role: .cancel) {}
            Button("Remove model", role: .destructive, action: installation.remove)
        } message: {
            Text("This removes the app’s installed copy for classification and narratives. Your original model file, vault and saved tags stay intact.")
        }
    }

    private var options: some View {
        Menu("Manage") {
            Button("Use a file…", action: chooseOnce)
            Button("Remove model…", role: .destructive) { confirmRemoval = true }
        }
        .fixedSize()
        .accessibilityLabel("Manage installed model")
    }
}
