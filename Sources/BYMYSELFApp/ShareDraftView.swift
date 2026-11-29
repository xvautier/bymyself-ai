import AppKit
import BYMYSELFCore
import SwiftUI

struct ShareDraftView: View {
    @ObservedObject var model: DatasetModel
    let records: [InteractionRecord]
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var selected: [String: ShareDraftRecord] = [:]
    @State private var draft = ShareDraft()
    @State private var export: ShareDraftExport?
    @State private var failure: String?

    private var visibleRecords: [InteractionRecord] {
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !search.isEmpty else { return records }
        return records.filter { record in
            record.text.localizedCaseInsensitiveContains(search)
                || record.role.localizedCaseInsensitiveContains(search)
                || record.relativePath.localizedCaseInsensitiveContains(search)
        }
    }

    private var reviewedRecords: [ShareDraftRecord] {
        records.compactMap { selected[$0.id] }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Prepare to Share")
                    .font(.title2.weight(.semibold))
                Text("Review a public listing and a separate data file for recipients you approve.")
                    .foregroundStyle(.secondary)
            }
            .padding(20)
            Divider()
            HSplitView {
                contextPicker
                    .frame(minWidth: 210, idealWidth: 245, maxWidth: 300)
                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        offerSettings
                        Divider()
                        listing
                        Divider()
                        dataReview
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(20)
                }
                .frame(minWidth: 435)
            }
            Divider()
            actions
        }
        .frame(minWidth: 690, idealWidth: 800, minHeight: 480, idealHeight: 665)
        .background { WindowProtection().frame(width: 0, height: 0) }
        .onChange(of: model.contents == nil) { _, locked in
            if locked { close() }
        }
        .onDisappear(perform: clear)
    }

    private var contextPicker: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Choose context")
                .font(.headline)
            TextField("Search vault records", text: $query)
                .textFieldStyle(.roundedBorder)
            if visibleRecords.isEmpty {
                Text(records.isEmpty ? "No interactions in this vault." : "No matching interactions.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                Spacer()
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 13) {
                        ForEach(visibleRecords) { record in
                            Toggle(isOn: recordSelection(record)) {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(record.text)
                                        .lineLimit(2)
                                    Text(record.role.capitalized)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .toggleStyle(.checkbox)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            Text("\(selected.count) selected")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
        .padding(16)
        .frame(maxHeight: .infinity, alignment: .topLeading)
    }

    private var offerSettings: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Offer")
                .font(.headline)
            Picker("Offer type", selection: edits($draft.mode)) {
                ForEach(ShareDraft.Mode.allCases) { mode in
                    Text(mode.title).tag(mode)
                }
            }
            .pickerStyle(.segmented)

            if draft.mode == .subscription {
                HStack {
                    Text("Monthly amount in USD")
                    TextField("Monthly amount in USD", text: edits($draft.monthlyUSD))
                        .accessibilityLabel("Monthly amount in USD")
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 95)
                }
            }
            Toggle("Offer later updates", isOn: edits($draft.allowUpdates))
            if draft.allowUpdates {
                Text("Review and approve each new version before sharing it.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var listing: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Public listing")
                .font(.headline)
            Text("Describe what buyers or agents can request. Review the preview for identifying details.")
                .font(.callout)
                .foregroundStyle(.secondary)
            TextField("Listing title", text: edits($draft.title))
                .textFieldStyle(.roundedBorder)
            editor("Public preview", text: edits($draft.preview))
            if draft.mode == .question {
                editor("Question for agents", text: edits($draft.question))
            }
        }
    }

    private var dataReview: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Reviewed data")
                .font(.headline)
            Text("Send this file only to recipients you approve. Selected records start with common contact details and paths masked. Check for names, organizations, and other identifying details.")
                .font(.callout)
                .foregroundStyle(.secondary)
            if selected.isEmpty {
                Text("Select vault records to include in this file.")
                    .foregroundStyle(.secondary)
            }
            ForEach(records.filter { selected[$0.id] != nil }) { record in
                if let reviewed = selected[record.id] {
                    editor(reviewed.role.capitalized + " interaction", text: recordText(record.id))
                }
            }
        }
    }

    private var actions: some View {
        VStack(alignment: .leading, spacing: 10) {
            Toggle("I reviewed the listing and data and want to prepare these files for sharing.", isOn: $draft.reviewed)
            if let failure {
                Text(failure)
                    .font(.callout)
                    .foregroundStyle(.red)
            }
            HStack(spacing: 12) {
                if let export {
                    Text("Draft files saved locally.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                    Button("Show Files") {
                        NSWorkspace.shared.activateFileViewerSelecting([export.listing, export.data])
                    }
                } else {
                    Text("Save both files as readable JSON on this Mac.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button("Close", role: .cancel, action: close)
                Button("Save Local Draft", action: save)
                    .buttonStyle(.borderedProminent)
                    .disabled(!draft.reviewed || model.contents == nil)
            }
        }
        .padding(16)
    }

    private func editor(_ title: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
                .font(.callout.weight(.semibold))
            TextEditor(text: text)
                .frame(minHeight: 80)
                .border(Color(nsColor: .separatorColor))
                .accessibilityLabel(title)
        }
    }

    private func recordSelection(_ record: InteractionRecord) -> Binding<Bool> {
        Binding {
            selected[record.id] != nil
        } set: { include in
            if include {
                selected[record.id] = ShareDraftRecord(role: record.role, text: ShareDraft.redact(record.text))
            } else {
                selected.removeValue(forKey: record.id)
            }
            changed()
        }
    }

    private func recordText(_ id: String) -> Binding<String> {
        Binding {
            selected[id]?.text ?? ""
        } set: { text in
            selected[id]?.text = text
            changed()
        }
    }

    private func edits<Value>(_ binding: Binding<Value>) -> Binding<Value> {
        Binding {
            binding.wrappedValue
        } set: { value in
            binding.wrappedValue = value
            changed()
        }
    }

    private func changed() {
        draft.reviewed = false
        export = nil
        failure = nil
    }

    private func save() {
        guard model.contents != nil, draft.reviewed else { return }
        var snapshot = draft
        snapshot.records = reviewedRecords
        do {
            export = try snapshot.export(inVaultDirectory: model.indexURL.deletingLastPathComponent())
            failure = nil
            draft.reviewed = false
        } catch {
            failure = error.localizedDescription
        }
    }

    private func clear() {
        draft = ShareDraft()
        query = ""
        selected.removeAll()
        export = nil
        failure = nil
    }

    private func close() {
        clear()
        dismiss()
    }
}
