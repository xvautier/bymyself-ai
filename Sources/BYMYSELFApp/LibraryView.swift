import BYMYSELFCore
import SwiftUI

struct LibraryView: View {
    @ObservedObject var model: DatasetModel
    let contents: VaultContents
    @Binding var selectedSource: UUID?
    @Binding var selectedRecord: String?
    @Binding var search: String
    @State private var showAddSource = false
    @State private var showRemove = false
    @State private var showPrivacy = false
    @State private var showShareDraft = false
    @State private var openSharingPackage = false

    private var source: ScanSource? {
        contents.sources.first { $0.id == selectedSource }
    }

    private var results: [InteractionRecord] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let tags = contents.recordTags ?? [:]
        return contents.records.filter { record in
            (selectedSource == nil || record.sourceID == selectedSource)
                && (query.isEmpty || record.text.localizedCaseInsensitiveContains(query)
                    || record.relativePath.localizedCaseInsensitiveContains(query)
                    || record.role.localizedCaseInsensitiveContains(query)
                    || tags[record.id]?.contains { $0.localizedCaseInsensitiveContains(query) } == true)
        }.sorted { lhs, rhs in
            let left = lhs.timestamp ?? .distantPast
            let right = rhs.timestamp ?? .distantPast
            return left == right ? lhs.id < rhs.id : left > right
        }
    }

    var body: some View {
        HSplitView {
            sidebar.frame(minWidth: 185, idealWidth: 215, maxWidth: 260)
                .workbenchPanel()
            VStack(alignment: .leading, spacing: 0) {
                libraryHeader
                Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
                if contents.records.isEmpty {
                    emptyVault
                } else {
                    browser
                }
                if let message = model.failure ?? model.status {
                    Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
                    Text(message)
                        .font(.callout)
                        .foregroundStyle(model.failure == nil ? WorkbenchTheme.muted : WorkbenchTheme.error)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                }
            }
            .frame(minWidth: 495, maxWidth: .infinity, maxHeight: .infinity)
            .workbenchPanel()
        }
        .onChange(of: selectedSource) { selectedRecord = nil }
        .onChange(of: model.sourceSuggestions, initial: true) {
            if model.shouldOfferStartupSources(in: contents) { showAddSource = true }
        }
        .sheet(isPresented: $showAddSource) { SourceReviewPicker(model: model) }
        .sheet(isPresented: $openSharingPackage) { ShareReaderView() }
        .sheet(isPresented: $showShareDraft) {
            ShareDraftView(model: model, records: contents.records)
        }
        .confirmationDialog(
            "Remove source and its imported interactions?",
            isPresented: $showRemove,
            titleVisibility: .visible
        ) {
            Button("Remove Source", role: .destructive) {
                if let source {
                    model.remove(source)
                    selectedSource = nil
                }
            }
        } message: {
            Text("The original folder and its files are left untouched.")
        }
    }

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Sources").font(WorkbenchTheme.mono(15, bold: true))
                Spacer()
                Button {
                    showAddSource = true
                } label: {
                    Label("Review Local Sources", systemImage: "plus")
                        .labelStyle(.iconOnly)
                }
                .buttonStyle(WorkbenchButtonStyle())
                .help("Review discovered AI histories and folders")
                .disabled(model.busy)
            }
            .padding(.horizontal, 14)
            .padding(.top, 14)

            List(selection: $selectedSource) {
                if contents.sources.isEmpty {
                    Text("No connected sources")
                        .foregroundStyle(WorkbenchTheme.muted)
                }
                ForEach(contents.sources) { source in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(source.name).font(WorkbenchTheme.mono(12, bold: true)).lineLimit(1)
                        if !source.isAutomatic {
                            Text(source.kind.title)
                                .font(.caption)
                        }
                    }
                    .padding(.vertical, 3)
                    .tag(source.id)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)

            VStack(alignment: .leading, spacing: 9) {
                if selectedSource != nil {
                    Button("All Interactions", systemImage: "tray.full") { selectedSource = nil }
                    Button("Remove Selected Source", systemImage: "minus.circle") { showRemove = true }
                        .disabled(model.busy)
                }
                Button("Open HTML Index", systemImage: "doc.richtext", action: model.openIndex)
                Button("Show Vault Folder", systemImage: "folder", action: model.showFolder)
                Button("Prepare to Share…", systemImage: "square.and.arrow.up") { showShareDraft = true }
                    .help("Review and save a local sharing draft")
                    .disabled(model.busy)
                Button("Open Encrypted Share…", systemImage: "doc.badge.ellipsis") { openSharingPackage = true }
                Button("Screen Privacy", systemImage: "eye.slash") { showPrivacy = true }
                    .popover(isPresented: $showPrivacy) { privacySettings }
            }
            .buttonStyle(.plain)
            .font(WorkbenchTheme.mono(11, bold: true))
            .foregroundStyle(WorkbenchTheme.blue)
            .padding(14)
        }
        .frame(maxHeight: .infinity)
    }

    private var libraryHeader: some View {
        HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 5) {
                Text(source?.name ?? "Your personal dataset")
                    .font(WorkbenchTheme.mono(22, bold: true))
                    .lineLimit(1)
                if let source {
                    let sourcePath = switch (source.isAutomatic, source.path) {
                    case (true, _): "Local conversation history"
                    case (false, "Files selected in BYMYSELF.ai Portable"): "Files selected in bymyself.ai Portable"
                    default: source.path
                    }
                    Text(sourcePath)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .font(WorkbenchTheme.mono(11))
                        .foregroundStyle(WorkbenchTheme.muted)
                } else {
                    Text("\(contents.records.count) \(contents.records.count == 1 ? "interaction" : "interactions")")
                        .font(WorkbenchTheme.mono(11))
                        .foregroundStyle(WorkbenchTheme.muted)
                }
            }
            Spacer()
            if model.busy {
                ProgressView().controlSize(.small)
            }
            if model.canStopImport {
                Button("Stop Import", systemImage: "stop.circle", action: model.stopImport)
                    .help("Stop the import before it saves")
            } else {
                if let source {
                    Button(source.isAutomatic ? "Refresh Conversations" : "Scan Folder", systemImage: "arrow.clockwise") {
                        model.scan(source)
                    }
                    .disabled(model.busy)
                } else {
                    Button("Review Local Sources", systemImage: "plus") { showAddSource = true }
                        .buttonStyle(WorkbenchButtonStyle(prominent: true))
                        .disabled(model.busy)
                }
                Button("Full Import…", systemImage: "folder.badge.plus", action: model.fullImport)
                    .help("Detect supported files in the local folders you choose")
                    .disabled(model.busy)
            }
        }
        .buttonStyle(WorkbenchButtonStyle())
        .padding(16)
    }

    private var emptyVault: some View {
        WorkbenchEmpty(title: "No imported interactions",
                       message: contents.sources.isEmpty
                            ? "Review local sources to add AI histories and files to your vault."
                            : "Select a source to check for new conversations.",
                       symbol: "tray")
    }

    private var browser: some View {
        let records = results
        return VStack(spacing: 0) {
            TextField("Search interactions or tags", text: $search)
                .textFieldStyle(.plain)
                .workbenchField()
                .padding(12)
            Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
            if records.isEmpty {
                WorkbenchEmpty(
                    title: "No matching interactions",
                    message: "Try a different search or source.",
                    symbol: "magnifyingglass"
                )
            } else {
                HSplitView {
                    List(records, selection: $selectedRecord) { record in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(record.text)
                                .lineLimit(2)
                            Text("\(record.role.capitalized) · \(record.sourceName)")
                                .font(WorkbenchTheme.mono(11))
                                .lineLimit(1)
                        }
                        .padding(.vertical, 3)
                        .tag(record.id)
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                    .frame(minWidth: 196, idealWidth: 250, maxWidth: 330)
                    if let record = records.first(where: { $0.id == selectedRecord }) {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 14) {
                                Text(record.role.capitalized)
                                    .font(WorkbenchTheme.mono(19, bold: true))
                                Text(record.relativePath)
                                    .font(.callout)
                                    .foregroundStyle(WorkbenchTheme.muted)
                                if let date = record.timestamp {
                                    Text(date.formatted())
                                        .font(.callout)
                                        .foregroundStyle(WorkbenchTheme.muted)
                                }
                                if let labels = contents.recordTags?[record.id], !labels.isEmpty {
                                    Label(labels.joined(separator: ", "), systemImage: "tag")
                                        .font(.callout.weight(.medium))
                                        .foregroundStyle(WorkbenchTheme.blue)
                                        .textSelection(.enabled)
                                        .accessibilityLabel("Tags: " + labels.joined(separator: ", "))
                                }
                                Rectangle().fill(WorkbenchTheme.rule).frame(height: 1)
                                Text(record.text)
                                    .textSelection(.enabled)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(22)
                        }
                        .frame(minWidth: 290, maxWidth: .infinity, maxHeight: .infinity)
                    } else {
                        WorkbenchEmpty(title: "Select an interaction", symbol: "text.alignleft")
                            .frame(minWidth: 290, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
    }

    private var privacySettings: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                model.setCoverWhenInactive(!contents.coverWhenInactive)
            } label: {
                Label("Cover when inactive or mirrored",
                      systemImage: contents.coverWhenInactive ? "checkmark.square.fill" : "square")
            }
            .buttonStyle(.plain)
            .accessibilityValue(contents.coverWhenInactive ? "On" : "Off")
            .disabled(model.busy)
            Text("Before sharing, press Shift–Command–P to keep bymyself.ai covered. Some capture tools can still see an uncovered window.")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
        .padding(16)
        .frame(width: 310)
        .background(WorkbenchTheme.panel)
    }
}

private struct SourceReviewPicker: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var model: DatasetModel
    @State private var selectedProviders: Set<SourceKind> = []
    @State private var selectedFolders: Set<String> = []
    @State private var checkingAgain = false

    var body: some View {
        VStack(alignment: .leading, spacing: 15) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Review Local Sources")
                        .font(WorkbenchTheme.mono(20, bold: true))
                    Text("Select the sources you want to include in your encrypted vault.")
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button("Check Again", systemImage: "arrow.clockwise") {
                    checkingAgain = true
                    Task {
                        await model.discoverStartupSources()
                        checkingAgain = false
                    }
                }
                .labelStyle(.iconOnly)
                .buttonStyle(WorkbenchButtonStyle())
                .help("Check again for local AI histories and folders")
                .disabled(checkingAgain)
            }

            suggestionsList

            HStack {
                Menu("Choose Folder…") {
                    Button(SourceKind.genericFolder.title) { chooseFolder(.genericFolder) }
                    Divider()
                    ForEach(SourceKind.automaticProviders) { kind in
                        Button(kind.title) { chooseFolder(kind) }
                    }
                }
                .fixedSize()
                .help("Connect an export or conversation history in a custom location")
                Spacer()
                Button("Not Now", role: .cancel) {
                    dismiss()
                    model.recordReviewedSources(model.sourceSuggestions?.reviewIDs ?? [])
                }
                .keyboardShortcut(.cancelAction)
                .buttonStyle(WorkbenchButtonStyle())
                Button("Import Selected") {
                    guard let suggestions = model.sourceSuggestions else { return }
                    let providers = suggestions.providers.filter { selectedProviders.contains($0.kind) }
                    let folders = suggestions.folders.filter { selectedFolders.contains($0.id) }
                    dismiss()
                    DispatchQueue.main.async {
                        model.importSuggestions(providers, folders: folders, reviewed: suggestions.reviewIDs)
                    }
                }
                .keyboardShortcut(.defaultAction)
                .buttonStyle(WorkbenchButtonStyle(prominent: true))
                .disabled(!hasSelection || model.busy || checkingAgain)
            }
        }
        .padding(22)
        .frame(width: 560)
        .background(WorkbenchTheme.paper)
        .background { WindowProtection().frame(width: 0, height: 0) }
    }

    private var hasSelection: Bool {
        guard let suggestions = model.sourceSuggestions else { return false }
        return suggestions.providers.contains { selectedProviders.contains($0.kind) }
            || suggestions.folders.contains { selectedFolders.contains($0.id) }
    }

    @ViewBuilder
    private var suggestionsList: some View {
        if checkingAgain || (model.sourceSuggestions == nil && model.sourceDiscoveryFailure == nil) {
            ProgressView("Checking for local sources…")
                .controlSize(.small)
                .frame(maxWidth: .infinity, minHeight: 92, alignment: .center)
        } else if let message = model.sourceDiscoveryFailure {
            Text(message).foregroundStyle(.secondary)
        } else if let suggestions = model.sourceSuggestions, !suggestions.reviewIDs.isEmpty {
            ScrollView {
                VStack(alignment: .leading, spacing: 15) {
                    if !suggestions.providers.isEmpty {
                        VStack(alignment: .leading, spacing: 7) {
                            Text("AI Histories").font(.headline)
                            ForEach(suggestions.providers, id: \.kind) { provider in
                                providerRow(provider)
                            }
                        }
                    }

                    if !suggestions.folders.isEmpty {
                        VStack(alignment: .leading, spacing: 7) {
                            Text("Context Folders").font(.headline)
                            Text("macOS asks for read access to each selected folder.")
                                .font(.callout)
                                .foregroundStyle(.secondary)
                            ForEach(suggestions.folders) { folder in
                                folderRow(folder)
                            }
                        }
                    }
                }
                .padding(.trailing, 7)
            }
            .frame(maxHeight: 326)
        } else {
            Text("No local sources found. You can choose a transcript folder below.")
                .foregroundStyle(.secondary)
        }
    }

    private func providerRow(_ provider: ScanSource) -> some View {
        let paths = [provider.path] + provider.additionalPaths
        let connected = model.contents?.sources.contains {
            $0.kind == provider.kind && ($0.isAutomatic || paths.contains($0.path))
        } == true
        return reviewRow(provider.name, paths: paths, connected: connected, isSelected: Binding {
            selectedProviders.contains(provider.kind)
        } set: { enabled in
            if enabled { selectedProviders.insert(provider.kind) } else { selectedProviders.remove(provider.kind) }
        })
    }

    private func folderRow(_ folder: SuggestedContextFolder) -> some View {
        let connected = model.contents?.sources.contains {
            $0.kind == .fullImport && $0.path == folder.url.path
        } == true
        return reviewRow(folder.title, paths: [folder.url.path], connected: connected, isSelected: Binding {
            selectedFolders.contains(folder.id)
        } set: { enabled in
            if enabled { selectedFolders.insert(folder.id) } else { selectedFolders.remove(folder.id) }
        })
    }

    private func reviewRow(_ title: String, paths: [String], connected: Bool, isSelected: Binding<Bool>) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Toggle(title, isOn: isSelected)
                    .toggleStyle(.checkbox)
                Spacer()
                if connected {
                    Text("Included").font(.caption).foregroundStyle(.secondary)
                }
            }
            ForEach(paths, id: \.self) { path in
                Text(path)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .help(path)
                    .padding(.leading, 21)
            }
        }
        .padding(8)
        .workbenchPanel(shadow: false)
    }

    private func chooseFolder(_ kind: SourceKind) {
        dismiss()
        DispatchQueue.main.async { model.addFolder(kind: kind) }
    }
}
