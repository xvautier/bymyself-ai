import AppKit
import BYMYSELFCore
import Darwin
import SwiftUI
import UniformTypeIdentifiers

struct ShareReaderView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var file: URL?
    @State private var passphrase = ""
    @State private var decoded: String?
    @State private var issue: String?
    @State private var busy = false
    @State private var generation = UUID()

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Open encrypted share").font(WorkbenchTheme.mono(21, bold: true))
            if let decoded {
                ScrollView {
                    Text(decoded).font(.body.monospaced()).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                Button("Choose Sharing Package…", action: choose)
                if let file { Text(file.lastPathComponent) }
                SecureField("Recipient passphrase", text: $passphrase)
                    .textFieldStyle(.plain)
                    .workbenchField()
                Button("Open Package", action: unlock)
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
                    .disabled(busy || file == nil || passphrase.isEmpty)
                if busy { ProgressView().controlSize(.small) }
                if let issue { Text(issue).foregroundStyle(.red) }
            }
            Spacer()
            Button("Close", role: .cancel) { clear(); dismiss() }
        }
        .buttonStyle(WorkbenchButtonStyle())
        .padding(20).frame(width: 560, height: 440)
        .background(WorkbenchTheme.panel)
        .background { WindowProtection().frame(width: 0, height: 0) }
        .onDisappear(perform: clear)
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in
            clear()
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in
            clear()
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in
            clear()
        }
    }

    private func choose() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK, let url = panel.url else { return }
        clear()
        file = url
    }

    private func unlock() {
        guard !busy, let file else { return }
        let attempt = UUID()
        generation = attempt
        busy = true
        let secret = passphrase
        passphrase = ""
        Task {
            do {
                let result = try await Task.detached {
                    let scoped = file.startAccessingSecurityScopedResource()
                    defer { if scoped { file.stopAccessingSecurityScopedResource() } }
                    let fd = open(file.path, O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW)
                    guard fd >= 0 else { throw CocoaError(.fileReadNoPermission) }
                    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
                    defer { try? handle.close() }
                    var info = stat()
                    guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
                          info.st_size <= ShareDraft.maxPackageBytes,
                          let bytes = try handle.read(upToCount: ShareDraft.maxPackageBytes + 1) else {
                        throw CocoaError(.fileReadCorruptFile)
                    }
                    return try ShareDraft.readPackage(bytes, passphrase: secret)
                }.value
                guard generation == attempt else { return }
                decoded = result
                issue = nil
            } catch {
                guard generation == attempt else { return }
                issue = error.localizedDescription
            }
            busy = false
        }
    }

    private func clear() {
        generation = UUID()
        file = nil
        decoded = nil
        passphrase = ""
        issue = nil
        busy = false
    }
}
