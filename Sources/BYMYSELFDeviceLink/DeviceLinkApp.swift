import AppKit
import Network
import SwiftUI

@main
struct DeviceLinkApp: App {
    var body: some Scene {
        Window("Bymyself Devices", id: "devices") {
            DevicePicker()
                .frame(minWidth: 480, minHeight: 380)
        }
        .defaultSize(width: 560, height: 540)
        .commands { CommandGroup(replacing: .newItem) {} }
    }
}

private struct DeviceBookmark: Codable, Hashable, Identifiable, Sendable {
    var id: URL { origin }
    let name: String
    let origin: URL

    init(name: String, origin: URL) {
        self.name = name
        self.origin = origin
    }

    init?(result: NWBrowser.Result) {
        guard case let .service(name, _, _, _) = result.endpoint,
              case let .bonjour(txt) = result.metadata,
              let recordID = txt["id"], !recordID.isEmpty, recordID.utf8.count <= 64,
              recordID.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0)
                  || (97...122).contains($0) || $0 == 45 || $0 == 95 }),
              let address = txt["url"], let origin = DeviceAddress.advertised(address) else { return nil }
        let displayName = name.unicodeScalars.filter {
            !CharacterSet.controlCharacters.contains($0)
        }.map(String.init).joined().trimmingCharacters(in: .whitespacesAndNewlines)
        self.init(name: displayName.isEmpty ? origin.host() ?? "Bymyself" : displayName, origin: origin)
    }
}

@MainActor
private final class BonjourDevices: ObservableObject {
    @Published private(set) var devices: [DeviceBookmark] = []
    @Published private(set) var status = "Search your local network for Bymyself devices."
    private var browser: NWBrowser?
    private var generation = UUID()

    func start() {
        stop()
        let generation = self.generation
        let parameters = NWParameters()
        parameters.includePeerToPeer = false
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: "_bymyself._tcp", domain: "local."),
                                using: parameters)
        browser.stateUpdateHandler = { [weak self] state in
            Task { @MainActor in
                guard let self, self.generation == generation else { return }
                switch state {
                case .ready:
                    self.status = "Looking for Bymyself devices on this network."
                case .failed, .waiting:
                    self.status = "Local search is unavailable. Check Local Network access in System Settings or enter the device address."
                case .setup, .cancelled:
                    break
                @unknown default:
                    break
                }
            }
        }
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            let candidates = results.compactMap(DeviceBookmark.init(result:)).sorted {
                ($0.name, $0.origin.absoluteString) < ($1.name, $1.origin.absoluteString)
            }
            var seen = Set<URL>()
            let devices = candidates.filter { seen.insert($0.origin).inserted }
            Task { @MainActor in
                guard let self, self.generation == generation else { return }
                self.devices = devices
            }
        }
        self.browser = browser
        browser.start(queue: .main)
    }

    func stop() {
        generation = UUID()
        browser?.cancel()
        browser = nil
        devices = []
        status = "Search your local network for Bymyself devices."
    }
}

private struct DevicePicker: View {
    @StateObject private var browser = BonjourDevices()
    @AppStorage("deviceBookmarks") private var bookmarksData = Data()
    @State private var manualAddress = ""
    @State private var pending: DeviceBookmark?
    @State private var isConfirming = false
    @State private var isShowingOpenError = false
    @State private var invalidAddress = false

    private var saved: [DeviceBookmark] {
        (try? JSONDecoder().decode([DeviceBookmark].self, from: bookmarksData)) ?? []
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Add a Device").font(.title.bold()).accessibilityAddTraits(.isHeader)
                Text("Connect to a Bymyself appliance with local sharing enabled. Pair in your browser with a code from the appliance owner.")
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Text(browser.status)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer()
                Button("Search Again", action: browser.start)
            }
            List {
                Section("Nearby Devices") {
                    if browser.devices.isEmpty {
                        Text("No devices found yet.").foregroundStyle(.secondary)
                    }
                    ForEach(browser.devices) { device in
                        deviceRow(device, isSaved: false)
                    }
                }
                if !saved.isEmpty {
                    Section("Saved Devices") {
                        ForEach(saved) { device in
                            deviceRow(device, isSaved: true)
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                Text("Device address").font(.headline)
                HStack {
                    TextField("https://device.example.com", text: $manualAddress)
                        .accessibilityLabel("Device address")
                        .textFieldStyle(.roundedBorder)
                        .onSubmit(addManually)
                        .onChange(of: manualAddress) { _, _ in invalidAddress = false }
                    Button("Add by Address", action: addManually)
                        .disabled(manualAddress.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                if invalidAddress {
                    Text("Enter the HTTPS address shown on the appliance.").font(.callout).foregroundStyle(.red)
                }
            }
        }
        .padding(20)
        .onAppear(perform: browser.start)
        .onDisappear(perform: browser.stop)
        .alert("Open device in your browser?", isPresented: $isConfirming, presenting: pending) { device in
            Button("Open in Browser") { open(device) }
            Button("Cancel", role: .cancel) {}
        } message: { device in
            Text("Confirm this address matches the one shown on your appliance: \(device.origin.absoluteString)")
        }
        .alert("Couldn’t open the device address", isPresented: $isShowingOpenError) {
            Button("OK", role: .cancel) {}
        }
    }

    private func deviceRow(_ device: DeviceBookmark, isSaved: Bool) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(device.name).fontWeight(.medium)
                Text(device.origin.absoluteString)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .truncationMode(.middle)
            }
            Spacer()
            Button(isSaved ? "Open" : "Add") { confirm(device) }
                .accessibilityLabel("\(isSaved ? "Open" : "Add") \(device.name)")
            if isSaved {
                Button("Forget \(device.name)", systemImage: "minus.circle") {
                    persist(saved.filter { $0.id != device.id })
                }
                .labelStyle(.iconOnly)
                .help("Remove from Saved Devices")
            }
        }
        .buttonStyle(.borderless)
    }

    private func addManually() {
        guard let origin = DeviceAddress.manual(manualAddress) else {
            invalidAddress = true
            return
        }
        confirm(DeviceBookmark(name: origin.host() ?? "Bymyself", origin: origin))
    }

    private func confirm(_ device: DeviceBookmark) {
        pending = device
        isConfirming = true
    }

    private func open(_ device: DeviceBookmark) {
        guard let url = DeviceAddress.manual(device.origin.absoluteString), NSWorkspace.shared.open(url) else {
            isShowingOpenError = true
            return
        }
        if !saved.contains(where: { $0.id == device.id }) {
            persist([device] + saved)
        }
    }

    private func persist(_ devices: [DeviceBookmark]) {
        if let data = try? JSONEncoder().encode(devices) { bookmarksData = data }
    }
}
