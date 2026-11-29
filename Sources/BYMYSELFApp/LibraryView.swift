import BYMYSELFCore
import SwiftUI

struct LibraryView: View {
    @ObservedObject var model: DatasetModel
    let contents: VaultContents
    @State private var selectedSource: UUID?
    @State private var selectedRecord: String?
    @State private var search = ""
    @State private var showAddSource = false
    @State private var sourceKind: SourceKind = .codex
    @State private var showRemove = false
    @State private var showPrivacy = false
    @State private var showShareDraft = false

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
            sidebar.frame(minWidth: 200, idealWidth: 223, maxWidth: 285)
            VStack(alignment: .leading, spacing: 0) {
                libraryHeader
                Divider()
                if contents.records.isEmpty {
                    emptyVault
                } else {
                    browser
                }
                if let message = model.failure ?? model.status {
                    Divider()
                    Text(message)
                        .font(.callout)
                        .foregroundStyle(model.failure == nil ? Color.secondary : Color.red)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                }
            }
            .frame(minWidth: 520, maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color(nsColor: .windowBackgroundColor))
        .onChange(of: selectedSource) { selectedRecord = nil }
        .sheet(isPresented: $showAddSource) { addSource }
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
                Label("Dataset", systemImage: "square.stack.3d.up")
                    .font(.headline)
                Spacer()
                Button {
                    showAddSource = true
                } label: {
                    Label("Add Source", systemImage: "plus")
                        .labelStyle(.iconOnly)
                }
                .help("Add a local source")
                .disabled(model.busy)
            }
            .padding(.horizontal, 14)
            .padding(.top, 14)

            List(selection: $selectedSource) {
                Section("Sources") {
                    if contents.sources.isEmpty {
                        Text("No connected folders")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(contents.sources) { source in
                        VStack(alignment: .leading, spacing: 3) {
                            Text(source.name).lineLimit(1)
                            Text(source.kind.title)
                                .foregroundStyle(.secondary)
                                .font(.caption)
                        }
                        .tag(source.id)
                    }
                }
            }
            .listStyle(.sidebar)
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
                Button("Screen Privacy", systemImage: "eye.slash") { showPrivacy = true }
                    .popover(isPresented: $showPrivacy) { privacySettings }
            }
            .buttonStyle(.plain)
            .padding(14)
        }
        .frame(maxHeight: .infinity)
        .background(.regularMaterial)
    }

    private var libraryHeader: some View {
        HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 5) {
                Text(source?.name ?? "Your personal dataset")
                    .font(.system(size: 25, weight: .semibold))
                    .lineLimit(1)
                if let source {
                    let sourcePath = source.path == "Files selected in BYMYSELF.ai Portable"
                        ? "Files selected in bymyself.ai Portable"
                        : source.path
                    Text(sourcePath)
                        .lineLimit(1)
                        .truncationMode(.middle)
                } else {
                    Text("\(contents.records.count) \(contents.records.count == 1 ? "interaction" : "interactions")")
                }
            }
            .foregroundStyle(.primary)
            Spacer()
            if model.busy {
                ProgressView().controlSize(.small)
            }
            if model.canStopFullImport {
                Button("Stop Import", systemImage: "stop.circle", action: model.stopFullImport)
                    .help("Stop Full Import before it saves")
            } else {
                if let source {
                    Button("Scan Folder", systemImage: "arrow.clockwise") { model.scan(source) }
                        .disabled(model.busy)
                } else if contents.sources.isEmpty {
                    Button("Add Source", systemImage: "plus") { showAddSource = true }
                        .disabled(model.busy)
                }
                Button("Full Import…", systemImage: "folder.badge.plus", action: model.fullImport)
                    .buttonStyle(.borderedProminent)
                    .help("Detect supported files in the local folders you choose")
                    .disabled(model.busy)
            }
        }
        .padding(20)
    }

    private var emptyVault: some View {
        ContentUnavailableView {
            Label("No imported interactions", systemImage: "tray")
        } description: {
            if contents.sources.isEmpty {
                Text("Choose Full Import to detect files across folders, or add a source to select its transcript format.")
            } else {
                Text("Select a source and scan its folder to import interactions.")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var browser: some View {
        let records = results
        return VStack(spacing: 0) {
            TextField("Search interactions or tags", text: $search)
                .textFieldStyle(.roundedBorder)
                .padding(12)
            Divider()
            if records.isEmpty {
                ContentUnavailableView(
                    "No matching interactions",
                    systemImage: "magnifyingglass",
                    description: Text("Try a different search or source.")
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                HSplitView {
                    List(records, selection: $selectedRecord) { record in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(record.text)
                                .lineLimit(2)
                            Text("\(record.role.capitalized) · \(record.sourceName)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        .padding(.vertical, 3)
                        .tag(record.id)
                    }
                    .frame(minWidth: 214, idealWidth: 250, maxWidth: 330)
                    if let record = records.first(where: { $0.id == selectedRecord }) {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 14) {
                                Text(record.role.capitalized)
                                    .font(.title2.weight(.semibold))
                                Text(record.relativePath)
                                    .font(.callout)
                                    .foregroundStyle(.secondary)
                                if let date = record.timestamp {
                                    Text(date.formatted())
                                        .font(.callout)
                                        .foregroundStyle(.secondary)
                                }
                                if let labels = contents.recordTags?[record.id], !labels.isEmpty {
                                    Label(labels.joined(separator: ", "), systemImage: "tag")
                                        .font(.callout.weight(.medium))
                                        .foregroundStyle(.secondary)
                                        .textSelection(.enabled)
                                        .accessibilityLabel("Tags: " + labels.joined(separator: ", "))
                                }
                                Divider()
                                Text(record.text)
                                    .textSelection(.enabled)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(22)
                        }
                        .frame(minWidth: 290, maxWidth: .infinity, maxHeight: .infinity)
                    } else {
                        ContentUnavailableView("Select an interaction", systemImage: "text.alignleft")
                            .frame(minWidth: 290, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
    }

    private var addSource: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Connect a local source")
                .font(.title2.weight(.semibold))
            Text("Choose the kind of interaction files and grant read access to their folder.")
                .foregroundStyle(.secondary)
            Picker("Source type", selection: $sourceKind) {
                ForEach(SourceKind.allCases.filter { $0 != .fullImport }) { kind in Text(kind.title).tag(kind) }
            }
            Text(sourceKind.folderHint)
                .font(.callout)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { showAddSource = false }
                    .keyboardShortcut(.cancelAction)
                Button("Choose Folder…") {
                    showAddSource = false
                    DispatchQueue.main.async {
                        model.addFolder(kind: sourceKind)
                    }
                }
                .keyboardShortcut(.defaultAction)
            }
        }
        .padding(24)
        .frame(width: 455)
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
    }
}
