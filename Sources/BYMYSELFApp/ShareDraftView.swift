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
    @State private var useAliases = false
    @State private var customTerms = ""
    @State private var plaintext = false
    @State private var plaintextConfirmed = false
    @State private var recipient = ""
    @State private var confirmRecipient = ""
    @State private var snapshot: ShareDraft?
    @State private var correspondence: ShareCorrespondence?
    @State private var showingReview = false
    @State private var approved = false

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
                    .font(WorkbenchTheme.mono(21, bold: true))
                Text("Prepare a local copy for a recipient you approve.")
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
                        Divider()
                        sharingOptions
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
        .background(WorkbenchTheme.panel)
        .background { WindowProtection().frame(width: 0, height: 0) }
        .onChange(of: model.contents == nil) { _, locked in
            if locked { close() }
        }
        .sheet(isPresented: $showingReview, onDismiss: clearReview) { reviewSheet }
        .disabled(model.busy)
        .onDisappear(perform: clear)
    }

    private var contextPicker: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Choose context")
                .font(WorkbenchTheme.mono(14, bold: true))
            TextField("Search vault records", text: $query)
                .textFieldStyle(.plain)
                .workbenchField()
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
        .background(WorkbenchTheme.paper)
    }

    private var offerSettings: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Offer").font(WorkbenchTheme.mono(14, bold: true))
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
                        .textFieldStyle(.plain)
                        .workbenchField()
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
            Text("Public listing").font(WorkbenchTheme.mono(14, bold: true))
            Text("Describe what buyers or agents can request. Review the preview for identifying details.")
                .font(.callout)
                .foregroundStyle(.secondary)
            TextField("Listing title", text: edits($draft.title))
                .textFieldStyle(.plain)
                .workbenchField()
            editor("Public preview", text: edits($draft.preview))
            if draft.mode == .question {
                editor("Question for agents", text: edits($draft.question))
            }
        }
    }

    private var dataReview: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Reviewed data").font(WorkbenchTheme.mono(14, bold: true))
            Text("Edit the selected text here. The next screen shows the exact listing and records after assisted redaction.")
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

    private var sharingOptions: some View {
        VStack(alignment: .leading, spacing: 9) {
            Text("De-identification").font(WorkbenchTheme.mono(14, bold: true))
            Text("Common contact details and recognizable secrets are masked. Add names, organizations or project terms, one per line. Context can still identify people or reveal confidential work.")
            editor("Additional terms to replace", text: edits($customTerms))
            Toggle("Use consistent aliases and keep the correspondence table in my encrypted vault", isOn: edits($useAliases))
            if let tables = model.contents?.shareCorrespondences, !tables.isEmpty {
                DisclosureGroup("My private correspondence tables (\(tables.count))") {
                    ForEach(tables) { table in
                        DisclosureGroup(table.title) {
                            ForEach(table.entries.indices, id: \.self) { index in
                                let entry = table.entries[index]
                                Text("\(entry.alias)   \(entry.original)").textSelection(.enabled)
                            }
                        }
                    }
                }
            }
            Divider()
            Text("Export protection").font(WorkbenchTheme.mono(14, bold: true))
            Toggle("Export readable JSON instead (advanced)", isOn: edits($plaintext))
            if plaintext {
                Text("Anyone with access to listing.json or data.json can read it, even after you lock the vault. Backups and cloud sync can retain copies.")
            } else {
                SecureField("Separate recipient passphrase (at least 12 characters)", text: edits($recipient))
                    .textFieldStyle(.plain)
                    .workbenchField()
                SecureField("Confirm recipient passphrase", text: edits($confirmRecipient))
                    .textFieldStyle(.plain)
                    .workbenchField()
                Text("Send the recipient passphrase separately. Keep your vault passphrase private.")
            }
        }
    }

    private var actions: some View {
        HStack {
            if let export {
                Text(export.folder.path).lineLimit(1).truncationMode(.middle).help(export.folder.path)
                Button("Show Files") { NSWorkspace.shared.activateFileViewerSelecting(export.files) }
            } else if let failure {
                Text(failure).foregroundStyle(.red)
            }
            Spacer()
            Button("Close", role: .cancel, action: close)
            Button("Review Exact Export", action: preview)
                .buttonStyle(WorkbenchButtonStyle(prominent: true))
                .disabled(!plaintext && (recipient.count < Vault.minimumPassphraseLength || recipient != confirmRecipient))
        }
        .buttonStyle(WorkbenchButtonStyle())
        .padding(16)
    }

    private var reviewSheet: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Review exact export").font(WorkbenchTheme.mono(19, bold: true))
            if let snapshot {
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Listing").font(WorkbenchTheme.mono(14, bold: true))
                        Text(snapshot.title)
                        Text(snapshot.preview)
                        if snapshot.mode == .question { Text(snapshot.question) }
                        Text(snapshot.mode.title)
                        if snapshot.mode == .subscription { Text("Monthly price in USD  " + snapshot.monthlyUSD) }
                        Text(snapshot.allowUpdates ? "Later updates offered." : "One version only.")
                        Divider()
                        Text("Records (\(snapshot.records.count))").font(WorkbenchTheme.mono(14, bold: true))
                        ForEach(snapshot.records) { record in
                            Text(record.role.capitalized).font(.caption)
                            Text(record.text)
                        }
                    }.textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            Divider()
            Text("Your experience has value. Permission to access work, customer or third-party material may differ from permission to disclose it.")
            Toggle("I reviewed this exact text and am authorized to share it with my intended recipients.", isOn: $approved)
            if plaintext {
                Toggle("I understand these files are unencrypted and can be copied or backed up.", isOn: $plaintextConfirmed)
            }
            if let message = model.failure { Text(message).foregroundStyle(.red) }
            HStack {
                Button("Back to Editing") { showingReview = false }
                    .buttonStyle(WorkbenchButtonStyle())
                Spacer()
                Button(plaintext ? "Save Plaintext Files" : "Save Encrypted Package", action: save)
                    .buttonStyle(WorkbenchButtonStyle(prominent: true))
                    .disabled(!approved || (plaintext && !plaintextConfirmed))
            }
        }
        .padding(20).frame(width: 540, height: 500)
        .background(WorkbenchTheme.panel)
        .background { WindowProtection().frame(width: 0, height: 0) }
        .disabled(model.busy)
        .interactiveDismissDisabled(model.busy)
    }

    private func editor(_ title: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
                .font(.callout.weight(.semibold))
            TextEditor(text: text)
                .frame(minHeight: 80)
                .scrollContentBackground(.hidden)
                .workbenchField()
                .accessibilityLabel(title)
        }
    }

    private func recordSelection(_ record: InteractionRecord) -> Binding<Bool> {
        Binding {
            selected[record.id] != nil
        } set: { include in
            if include {
                selected[record.id] = ShareDraftRecord(role: record.role, text: record.text)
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

    private func preview() {
        var source = draft
        source.records = reviewedRecords
        let terms = customTerms.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        guard terms.count <= 128, terms.allSatisfy({ $0.count <= 256 }) else {
            failure = "Use up to 128 private terms of at most 256 characters each."
            return
        }
        let (transformed, table) = source.prepareReview(useAliases: useAliases, terms: terms)
        var review = transformed
        do {
            try review.normalizeTermsForReview()
            snapshot = review
            correspondence = table
            failure = nil
            approved = false
            plaintextConfirmed = false
            showingReview = true
        } catch { failure = error.localizedDescription }
    }

    private func save() {
        guard var copy = snapshot, approved, model.contents != nil else { return }
        copy.reviewed = true
        let protection: ShareProtection = plaintext ? .plaintext(confirmed: plaintextConfirmed) : .encrypted(passphrase: recipient)
        model.saveShare(copy, correspondence: correspondence, protection: protection) { result in
            export = result
            recipient = ""
            confirmRecipient = ""
            showingReview = false
        }
    }

    private func clearReview() {
        snapshot = nil
        correspondence = nil
        approved = false
        plaintextConfirmed = false
    }

    private func clear() {
        clearReview()
        showingReview = false
        recipient = ""
        confirmRecipient = ""
        customTerms = ""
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
