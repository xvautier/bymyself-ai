import AppKit
import Combine
import BYMYSELFCore
import Foundation

struct LocalInferenceProgress {
    enum Phase {
        case tagging, pausing, paused, saving, stopping
    }

    var completed: Int
    let total: Int
    var phase: Phase = .tagging
}

@MainActor
final class DatasetModel: ObservableObject {
    @Published private(set) var contents: VaultContents?
    @Published private(set) var vaultExists: Bool
    @Published private(set) var busy = false
    @Published private(set) var canStopFullImport = false
    @Published private(set) var localInferenceProgress: LocalInferenceProgress?
    @Published private(set) var localInferenceWorkingTags: [String: [String]]?
    @Published private(set) var localInferenceWorkingProjects: [String: [UUID]]?
    @Published private(set) var localInferenceWorkingHistory: [LocalInferenceEvent]?
    @Published private(set) var status: String?
    @Published private(set) var failure: String?
    private let storage: VaultSession
    private var operation: Task<Void, Never>?
    private var pendingLock: Task<Void, Never>?
    private var localInferenceResume: CheckedContinuation<Void, Never>?
    private var generation = 0
    let indexURL: URL

    init() {
        let support = URL.applicationSupportDirectory
        let brandedVault = Vault(folder: support.appending(path: "BYMYSELF.ai", directoryHint: .isDirectory))
        // Keep an existing vault in its original folder so the previous app can reopen it during a rollback.
        let legacyVault = Vault(folder: support.appending(path: "Coompose", directoryHint: .isDirectory))
        let vault = brandedVault.exists || !legacyVault.exists ? brandedVault : legacyVault
        vaultExists = vault.exists
        indexURL = vault.indexURL
        storage = VaultSession(vault: vault)
    }

    func authenticate(_ passphrase: String) {
        let create = !vaultExists
        let pendingLock = pendingLock
        run { generation in
            await pendingLock?.value
            let contents = try await self.storage.authenticate(passphrase, create: create, generation: generation)
            guard self.generation == generation else { return }
            self.contents = contents
            self.vaultExists = true
        }
    }

    func lock() {
        let previousOperation = operation
        let previousLock = pendingLock
        generation += 1
        let generation = generation
        let storage = storage
        operation?.cancel()
        releaseLocalInferencePause()
        operation = nil
        contents = nil
        canStopFullImport = false
        localInferenceProgress = nil
        localInferenceWorkingTags = nil
        localInferenceWorkingProjects = nil
        localInferenceWorkingHistory = nil
        status = nil
        failure = nil
        busy = false
        vaultExists = FileManager.default.fileExists(atPath: indexURL.path)
        pendingLock = Task {
            await previousLock?.value
            await previousOperation?.value
            await storage.lock(generation: generation)
        }
    }

    func finishForTermination() async {
        lock()
        await pendingLock?.value
    }

    func addFolder(kind: SourceKind) {
        guard contents != nil, !busy else { return }
        let selectionGeneration = generation
        let folders = chooseFolders(
            title: "Choose a folder for \(kind.title)",
            message: "BYMYSELF.ai will read this folder only when you scan it.",
            prompt: "Allow read access",
            multiple: false
        )
        guard let folder = folders.first, let contents, generation == selectionGeneration, !busy else {
            return
        }
        let source: ScanSource
        do {
            source = try authorizedSource(folder, kind: kind)
        } catch {
            failure = error.localizedDescription
            return
        }
        if let index = contents.sources.firstIndex(where: { $0.path == source.path && $0.kind == kind }) {
            update("Folder access renewed.") { $0.sources[index].bookmark = source.bookmark }
            return
        }
        update("Folder connected. Select Scan to import its interactions.") { $0.sources.append(source) }
    }

    func fullImport() {
        guard contents != nil, !busy else { return }
        let selectionGeneration = generation
        let folders = chooseFolders(
            title: "Full Import",
            message: "Choose one or more folders. BYMYSELF.ai scans their subfolders for supported transcripts and text files and saves the results in your encrypted local vault.",
            prompt: "Import selected folders",
            multiple: true
        )
        guard !folders.isEmpty, let contents, generation == selectionGeneration, !busy else {
            return
        }

        var authorized: [ScanSource] = []
        var paths: Set<String> = []
        var problems: [String] = []
        for folder in folders {
            do {
                let source = try authorizedSource(folder, kind: .fullImport)
                if paths.insert(source.path).inserted {
                    authorized.append(source)
                }
            } catch {
                problems.append("\(folder.lastPathComponent): \(error.localizedDescription)")
            }
        }
        let candidates = authorized.filter { source in
            !authorized.contains { other in other.path != source.path && containsPath(source.path, in: other.path) }
        }
        guard !candidates.isEmpty else {
            status = nil
            failure = summaryWithNotes("Full Import could not access the selected folders.", notes: problems)
            return
        }
        startFullImport(candidates, in: contents, authorizationProblems: problems)
    }

    func stopFullImport() {
        guard canStopFullImport else { return }
        canStopFullImport = false
        status = "Stopping Full Import…"
        operation?.cancel()
    }

    func remove(_ source: ScanSource) {
        update("Source and its imported interactions removed from the vault.") { contents in
            contents.sources.removeAll { $0.id == source.id }
            ProjectEvidence.removeDecisions(forSource: source.id, in: &contents)
            for record in contents.records where record.sourceID == source.id {
                contents.recordTags?.removeValue(forKey: record.id)
                contents.recordProjects?.removeValue(forKey: record.id)
            }
            contents.records.removeAll { $0.sourceID == source.id }
        }
    }

    func setCoverWhenInactive(_ enabled: Bool) {
        update(nil) { $0.coverWhenInactive = enabled }
    }

    func saveProject(id: UUID?, name: String, description: String) throws {
        guard let contents, !busy else { return }
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let detail = description.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, title.utf16.count <= 55 else { throw ProjectValidationError.name }
        guard !detail.isEmpty, detail.utf16.count <= 500 else { throw ProjectValidationError.description }
        var projects = contents.projects ?? []
        guard !projects.contains(where: {
            $0.id != id && $0.name.compare(title, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame
        }) else { throw ProjectValidationError.duplicateName }

        let project = LocalProject(id: id ?? UUID(), name: title, description: detail)
        if let index = projects.firstIndex(where: { $0.id == project.id }) {
            guard projects[index] != project else { return }
            projects[index] = project
        } else {
            projects.append(project)
        }
        update("Project saved. Match records to apply its description.") {
            $0.projects = projects
            $0.recordProjects = nil
        }
    }

    func removeProject(_ id: UUID) {
        update("Project removed.") { contents in
            contents.projects?.removeAll { $0.id == id }
            contents.recordProjects = nil
            ProjectEvidence.removeDecisions(forProject: id, in: &contents)
        }
    }

    func setProjectEvidence(
        _ decision: Bool?, projectID: UUID, recordIndex: Int, record: InteractionRecord,
        completion: @escaping @MainActor (String?) -> Void
    ) {
        guard var contents, contents.records.indices.contains(recordIndex),
              contents.records[recordIndex].id == record.id,
              ProjectEvidence.conversationKey(for: contents.records[recordIndex]) == ProjectEvidence.conversationKey(for: record),
              contents.projects?.contains(where: { $0.id == projectID }) == true else {
            completion("This project or conversation is no longer available.")
            return
        }
        guard !busy else {
            completion("Finish the current vault operation before changing evidence.")
            return
        }
        guard ProjectEvidence.setDecision(decision, projectID: projectID,
                                          record: contents.records[recordIndex], in: &contents) else {
            completion(nil)
            return
        }

        let updated = contents
        run { generation in
            do {
                try await self.storage.save(updated, generation: generation)
            } catch {
                if self.generation == generation {
                    completion("The change could not be saved to your vault.")
                }
                throw error
            }
            guard self.generation == generation else { return }
            self.contents = updated
            completion(nil)
        }
    }

    func hasPendingLocalInference(in contents: VaultContents) -> Bool {
        let hasProjects = !(contents.projects ?? []).isEmpty
        return contents.records.contains {
            contents.recordTags?[$0.id] == nil || (hasProjects && contents.recordProjects?[$0.id] == nil)
        }
    }

    func inferenceMapTags(in contents: VaultContents) -> [String: [String]] {
        var labels = localInferenceWorkingTags ?? contents.recordTags ?? [:]
        let assignments = ProjectEvidence.effectiveProjectAssignments(
            in: contents, inferredAssignments: localInferenceWorkingProjects
        )
        let names = Dictionary(
            (contents.projects ?? []).map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first }
        )
        for (recordID, projects) in assignments {
            let projectLabels = projects.compactMap { names[$0].map { "Project: " + $0 } }
            if !projectLabels.isEmpty {
                labels[recordID] = projectLabels + (labels[recordID] ?? [])
            }
        }
        return labels
    }

    @discardableResult
    func startLocalInference() -> Bool {
        guard let contents, !busy else { return false }
        let projects = contents.projects ?? []
        let existing = contents.recordTags ?? [:]
        let existingProjects = projects.isEmpty ? [:] : contents.recordProjects ?? [:]
        let pending = contents.records.filter {
            existing[$0.id] == nil || (!projects.isEmpty && existingProjects[$0.id] == nil)
        }
        guard contents.localInferenceEnabled != true || !pending.isEmpty else { return false }

        localInferenceWorkingTags = existing
        localInferenceWorkingProjects = existingProjects
        localInferenceWorkingHistory = contents.inferenceEvents ?? []
        localInferenceProgress = .init(completed: 0, total: pending.count)
        run(cancellable: .localInference) { generation in
            guard LocalTagger.isAvailable else { throw LocalInferenceError.modelUnavailable }
            let classifier = LocalTagger(projects: projects)
            let projectNames = Dictionary(
                projects.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first }
            )
            var checkpoint = contents
            var history = contents.inferenceEvents ?? []
            var savedEventCount = history.count
            var tags = existing
            var assignments = existingProjects
            var completed = 0
            let clock = ContinuousClock()
            var nextMapUpdate = clock.now
            do {
                while completed < pending.count {
                    try await self.waitForLocalInference(generation: generation)
                    let end = min(completed + 24, pending.count)
                    let batch = await self.tagBatch(pending[completed..<end], classifier: classifier, projectNames: projectNames)
                    history.append(contentsOf: batch.events)
                    if history.count - savedEventCount >= 240 {
                        checkpoint.inferenceEvents = history
                        try await self.storage.saveInferenceHistory(checkpoint, generation: generation)
                        savedEventCount = history.count
                        if self.generation == generation { self.contents = checkpoint }
                    }
                    try Task.checkCancellation()
                    guard self.generation == generation, var progress = self.localInferenceProgress else {
                        throw CancellationError()
                    }

                    tags.merge(batch.tags) { _, new in new }
                    if !projects.isEmpty { assignments.merge(batch.projects) { _, new in new } }
                    completed = end
                    if clock.now >= nextMapUpdate || completed == pending.count || progress.phase == .pausing {
                        progress.completed = completed
                        self.localInferenceWorkingTags = tags
                        self.localInferenceWorkingProjects = assignments
                        self.localInferenceWorkingHistory = history
                        self.localInferenceProgress = progress
                        nextMapUpdate = clock.now + .milliseconds(180)
                    }
                }

                try await self.waitForLocalInference(generation: generation)
                self.localInferenceProgress = .init(completed: pending.count, total: pending.count, phase: .saving)
                var updated = checkpoint
                updated.localInferenceEnabled = true
                updated.recordTags = tags
                updated.recordProjects = projects.isEmpty ? nil : assignments
                updated.inferenceEvents = history
                try await self.storage.save(updated, generation: generation)
                guard self.generation == generation else { return }
                self.contents = updated
            } catch {
                if history.count != savedEventCount {
                    checkpoint.inferenceEvents = history
                    try await self.storage.saveInferenceHistory(checkpoint, generation: generation)
                    if self.generation == generation { self.contents = checkpoint }
                }
                throw error
            }
        }
        return true
    }

    func pauseLocalInference() {
        guard localInferenceProgress?.phase == .tagging else { return }
        localInferenceProgress?.phase = .pausing
    }

    func resumeLocalInference() {
        guard localInferenceProgress?.phase == .pausing || localInferenceProgress?.phase == .paused else { return }
        localInferenceProgress?.phase = .tagging
        releaseLocalInferencePause()
    }

    func stopLocalInference() {
        guard let phase = localInferenceProgress?.phase,
              phase == .tagging || phase == .pausing || phase == .paused else { return }
        localInferenceProgress?.phase = .stopping
        localInferenceWorkingTags = nil
        localInferenceWorkingProjects = nil
        operation?.cancel()
        releaseLocalInferencePause()
    }

    func disableLocalInference() {
        update("Local inference disabled.") { $0.localInferenceEnabled = false }
    }

    private func waitForLocalInference(generation: Int) async throws {
        guard self.generation == generation else { throw CancellationError() }
        if localInferenceProgress?.phase == .pausing { localInferenceProgress?.phase = .paused }
        while self.generation == generation && localInferenceProgress?.phase == .paused {
            try Task.checkCancellation()
            await withCheckedContinuation { localInferenceResume = $0 }
        }
        try Task.checkCancellation()
        guard self.generation == generation else { throw CancellationError() }
    }

    private func releaseLocalInferencePause() {
        let continuation = localInferenceResume
        localInferenceResume = nil
        continuation?.resume()
    }

    private struct InferenceBatch: Sendable {
        var tags: [String: [String]] = [:]
        var projects: [String: [UUID]] = [:]
        var events: [LocalInferenceEvent] = []
    }

    private func tagBatch(
        _ records: ArraySlice<InteractionRecord>, classifier: LocalTagger, projectNames: [UUID: String]
    ) async -> InferenceBatch {
        let worker = Task.detached(priority: .utility) {
            var batch = InferenceBatch()
            for record in records {
                if Task.isCancelled { break }
                let evaluation = classifier.evaluate(record.text)
                batch.tags[record.id] = evaluation.tags
                batch.projects[record.id] = evaluation.projectIDs
                batch.events.append(LocalInferenceEvent(
                    recordID: record.id, inputTokens: evaluation.inputTokens, tags: evaluation.tags,
                    projectNames: evaluation.projectIDs.compactMap { projectNames[$0] }
                ))
            }
            return batch
        }
        return await withTaskCancellationHandler {
            await worker.value
        } onCancel: {
            worker.cancel()
        }
    }

    func scan(_ source: ScanSource) {
        guard let contents, contents.sources.contains(where: { $0.id == source.id }) else { return }
        run { generation in
            self.status = "Scanning \(source.name)…"
            let result = try await self.scanLocally(source)
            var updated = contents
            let changes = try self.merge(result.records, into: &updated)
            if changes.added + changes.refreshed > 0 {
                try await self.storage.save(updated, generation: generation)
            }
            guard self.generation == generation else { return }
            self.contents = updated
            let summary = "Imported \(changes.added) new interactions. Updated \(changes.refreshed)."
            self.status = ([summary] + result.warnings).joined(separator: " ")
        }
    }

    private func chooseFolders(title: String, message: String, prompt: String, multiple: Bool) -> [URL] {
        let panel = NSOpenPanel()
        panel.title = title
        panel.message = message
        panel.prompt = prompt
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = multiple
        panel.canDownloadUbiquitousContents = false
        panel.canResolveUbiquitousConflicts = false
        panel.resolvesAliases = false
        panel.showsHiddenFiles = true
        return panel.runModal() == .OK ? panel.urls : []
    }

    private func authorizedSource(_ folder: URL, kind: SourceKind) throws -> ScanSource {
        let source = try ScanSource.authorized(folder: folder, kind: kind)
        let vault = indexURL.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL.path
        guard !containsPath(source.path, in: vault),
              kind == .fullImport || !containsPath(vault, in: source.path) else {
            throw ImportSelectionError.vaultFolder
        }
        return source
    }

    private func containsPath(_ path: String, in folder: String) -> Bool {
        path == folder || path.hasPrefix(folder.hasSuffix("/") ? folder : folder + "/")
    }

    private func startFullImport(
        _ candidates: [ScanSource], in contents: VaultContents, authorizationProblems: [String]
    ) {
        run(cancellable: .fullImport) { generation in
            var updated = contents
            var imported: [InteractionRecord] = []
            var problems = authorizationProblems
            var warnings: [String] = []
            var completed = 0
            for (index, candidate) in candidates.enumerated() {
                try Task.checkCancellation()
                self.status = "Scanning folder \(index + 1) of \(candidates.count): \(candidate.name)…"
                let existing = updated.sources.first(where: { $0.path == candidate.path && $0.kind == .fullImport })
                    ?? updated.sources.first(where: { $0.path == candidate.path })
                let source = ScanSource(
                    id: existing?.id ?? candidate.id, name: candidate.name, path: candidate.path,
                    bookmark: candidate.bookmark, kind: .fullImport
                )
                do {
                    let result = try await self.scanLocally(source)
                    imported.append(contentsOf: result.records)
                    warnings.append(contentsOf: result.warnings)
                    if let index = updated.sources.firstIndex(where: { $0.id == source.id }) {
                        updated.sources[index] = source
                    } else {
                        updated.sources.append(source)
                    }
                    completed += 1
                } catch is CancellationError {
                    throw CancellationError()
                } catch {
                    problems.append("\(source.name): \(error.localizedDescription)")
                }
            }
            try Task.checkCancellation()
            guard completed > 0 else {
                self.status = nil
                self.failure = self.summaryWithNotes("Full Import could not scan the selected folders.", notes: problems)
                return
            }

            let changes = try self.merge(imported, into: &updated)
            try Task.checkCancellation()
            self.canStopFullImport = false
            self.status = "Saving Full Import…"
            try await self.storage.save(updated, generation: generation)
            guard self.generation == generation else { return }
            self.contents = updated
            let total = candidates.count + authorizationProblems.count
            let counts = "Imported \(changes.added) new interactions. Updated \(changes.refreshed)."
            let summary = "Scanned \(completed) of \(total) \(total == 1 ? "folder" : "folders"). \(counts)"
            self.status = self.summaryWithNotes(summary, notes: problems + warnings)
        }
    }

    private func scanLocally(_ source: ScanSource) async throws -> ScanResult {
        let excludedFolder = source.kind == .fullImport ? indexURL.deletingLastPathComponent() : nil
        let worker = Task.detached(priority: .userInitiated) {
            try LocalScanner.scan(source, excludingFolder: excludedFolder)
        }
        let result = try await withTaskCancellationHandler {
            try await worker.value
        } onCancel: {
            worker.cancel()
        }
        try Task.checkCancellation()
        return result
    }

    private func merge(
        _ records: [InteractionRecord], into contents: inout VaultContents
    ) throws -> (added: Int, refreshed: Int) {
        var positions = Dictionary(
            contents.records.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first }
        )
        var added = 0
        var refreshed = 0
        for record in records {
            try Task.checkCancellation()
            if let position = positions[record.id] {
                if contents.records[position] != record {
                    if contents.records[position].text != record.text {
                        contents.recordTags?.removeValue(forKey: record.id)
                        contents.recordProjects?.removeValue(forKey: record.id)
                    }
                    contents.records[position] = record
                    refreshed += 1
                }
            } else {
                positions[record.id] = contents.records.endIndex
                contents.records.append(record)
                added += 1
            }
        }
        return (added, refreshed)
    }

    private func summaryWithNotes(_ summary: String, notes: [String]) -> String {
        let shown = 3
        let detail = notes.prefix(shown)
        let remaining = notes.count - detail.count
        let omitted = remaining > 0 ? ["\(remaining) additional scan notices."] : []
        return ([summary] + Array(detail) + omitted).joined(separator: " ")
    }

    func openIndex() {
        if !NSWorkspace.shared.open(indexURL) {
            failure = "The default browser could not open the local index. Use Show Vault Folder to open index.html."
        }
    }

    func openDonationPage(_ url: URL) {
        let now = Date()
        guard var contents, !busy, contents.isDonationReminderDue(at: now) else { return }
        contents.postponeDonationReminder(from: now)
        let updated = contents
        run { generation in
            try await self.storage.save(updated, generation: generation)
            guard self.generation == generation else { return }
            self.contents = updated
            if !NSWorkspace.shared.open(url) {
                self.failure = "The default browser could not open the donation page."
            }
        }
    }

    func showFolder() {
        NSWorkspace.shared.activateFileViewerSelecting([indexURL])
    }

    private func update(_ message: String?, change: (inout VaultContents) -> Void) {
        guard var contents, !busy else { return }
        change(&contents)
        let updated = contents
        run { generation in
            try await self.storage.save(updated, generation: generation)
            guard self.generation == generation else { return }
            self.contents = updated
            self.status = message
        }
    }

    private enum CancellableOperation {
        case fullImport, localInference

        var message: String {
            switch self {
            case .fullImport: "Full Import stopped before saving."
            case .localInference: "Local tagging stopped before saving."
            }
        }
    }

    private func run(cancellable: CancellableOperation? = nil, _ work: @escaping @MainActor (Int) async throws -> Void) {
        guard !busy else { return }
        let generation = generation
        busy = true
        canStopFullImport = cancellable == .fullImport
        status = nil
        failure = nil
        operation = Task {
            defer {
                if self.generation == generation {
                    self.busy = false
                    self.canStopFullImport = false
                    self.localInferenceProgress = nil
                    self.localInferenceWorkingTags = nil
                    self.localInferenceWorkingProjects = nil
                    self.localInferenceWorkingHistory = nil
                    self.operation = nil
                }
            }
            do {
                try await work(generation)
            } catch is CancellationError {
                if self.generation == generation, let cancellable {
                    self.status = cancellable.message
                }
            } catch {
                if self.generation == generation {
                    self.status = nil
                    self.failure = error.localizedDescription
                }
            }
        }
    }
}

private enum LocalInferenceError: LocalizedError {
    case modelUnavailable

    var errorDescription: String? { "The built-in tagging model couldn’t be opened." }
}

private enum ProjectValidationError: LocalizedError {
    case name, description, duplicateName

    var errorDescription: String? {
        switch self {
        case .name: "Enter a project name up to 55 characters."
        case .description: "Enter a short description up to 500 characters."
        case .duplicateName: "A project already uses that name."
        }
    }
}

private enum ImportSelectionError: LocalizedError {
    case vaultFolder

    var errorDescription: String? { "Choose a folder outside the BYMYSELF.ai vault." }
}

private actor VaultSession {
    private var vault: Vault
    private var generation = 0

    init(vault: Vault) {
        self.vault = vault
    }

    func authenticate(_ passphrase: String, create: Bool, generation: Int) throws -> VaultContents {
        try Task.checkCancellation()
        guard generation >= self.generation else { throw CancellationError() }
        if generation > self.generation { vault.lock() }
        self.generation = generation
        if create && !vault.exists {
            return try vault.create(passphrase: passphrase)
        }
        return try vault.unlock(passphrase: passphrase)
    }

    func save(_ contents: VaultContents, generation: Int) throws {
        try Task.checkCancellation()
        guard generation == self.generation else { throw CancellationError() }
        try vault.save(contents)
    }

    func saveInferenceHistory(_ contents: VaultContents, generation: Int) throws {
        // A completed evaluation still belongs in the audit trail if the run is canceled.
        guard generation == self.generation else { throw CancellationError() }
        try vault.save(contents)
    }

    func lock(generation: Int) {
        guard generation > self.generation else { return }
        self.generation = generation
        vault.lock()
    }
}
