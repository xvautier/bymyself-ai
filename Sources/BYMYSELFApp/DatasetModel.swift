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
    var timing: QwenPace.Snapshot?
}

struct SourceSuggestions: Equatable {
    let providers: [ScanSource]
    let folders: [SuggestedContextFolder]

    var reviewIDs: [String] {
        providers.map { "provider/" + $0.kind.rawValue } + folders.map { "folder/" + $0.id }
    }
}

@MainActor
final class DatasetModel: ObservableObject {
    let activity = ModelActivityLog()
    let continuity = ContinuitySession()
    let projectMatches = ProjectMatchSession()
    private var publishingMatchRun: UUID?

    @Published private(set) var contents: VaultContents? {
        didSet {
            if !publishingBriefCache {
                briefRevision &+= 1
                if !ReviewMode.enabled {
                    activity.evaluations.synchronize(contents?.inferenceEvents ?? [])
                    if oldValue?.records != contents?.records || oldValue?.recordTags != contents?.recordTags ||
                        oldValue?.manualTopics != contents?.manualTopics ||
                        oldValue?.recordTagEngines != contents?.recordTagEngines {
                        recountPending()
                    }
                }
                // A changed source or project can revoke access to a quoted passage.
                if contents == nil || oldValue?.records != contents?.records ||
                    oldValue?.projects != contents?.projects ||
                    oldValue?.recordProjects != contents?.recordProjects ||
                    oldValue?.projectEvidenceOverrides != contents?.projectEvidenceOverrides {
                    if publishingMatchRun == nil { projectMatches.reset() }
                    activity.clear(keepingProjectRun: publishingMatchRun)
                    continuity.invalidate(resetSelection: contents == nil)
                }
            }
        }
    }
    @Published private(set) var briefRevision = 0
    private var publishingBriefCache = false
    @Published private(set) var vaultExists: Bool
    @Published private(set) var busy = false
    @Published private(set) var canStopImport = false
    @Published private(set) var localInferenceProgress: LocalInferenceProgress?
    private(set) var pendingQwen = 0
    private(set) var correctedCount = 0
    private(set) var hasPendingTags = false
    private(set) var hasAppliedTags = false
    @Published private(set) var status: String?
    @Published private(set) var failure: String?
    @Published private(set) var sourceSuggestions: SourceSuggestions?
    @Published private(set) var sourceDiscoveryFailure: String?
    private let storage: VaultSession
    private var operation: Task<Void, Never>?
    private var pendingLock: Task<Void, Never>?
    private var localInferenceResume: CheckedContinuation<Void, Never>?
    private var generation = 0
    private var sourceDiscovery: Task<Void, Never>?
    private var presentedStartupSuggestions = false
    let indexURL: URL

    init() {
        let support = URL.applicationSupportDirectory
        // Keep both existing vault paths stable for upgrades and rollbacks.
        let brandedVault = Vault(folder: support.appending(path: "BYMYSELF.ai", directoryHint: .isDirectory))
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
        projectMatches.reset()
        activity.reset()
        releaseLocalInferencePause()
        operation = nil
        contents = nil
        sourceDiscovery?.cancel()
        sourceDiscovery = nil
        sourceSuggestions = nil
        sourceDiscoveryFailure = nil
        presentedStartupSuggestions = false
        canStopImport = false
        localInferenceProgress = nil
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
            message: kind.folderHint,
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
        if contents.sources.contains(where: {
            $0.isAutomatic && $0.kind == kind && ($0.path == source.path || $0.additionalPaths.contains(source.path))
        }) {
            failure = nil
            status = "\(kind.title) already includes this folder."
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
            message: "Choose one or more folders. bymyself.ai scans their subfolders for supported transcripts and text files and saves the results in your encrypted local vault.",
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
                if let connected = contents.sources.first(where: {
                    $0.isAutomatic && ($0.path == source.path || $0.additionalPaths.contains(source.path))
                }) {
                    problems.append("This folder is already connected through \(connected.name).")
                    continue
                }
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
            failure = summaryWithNotes("No folders were scanned.", notes: problems)
            return
        }
        let sources = candidates.map { candidate in
            let existing = contents.sources.first { $0.path == candidate.path && $0.kind == .fullImport }
                ?? contents.sources.first { $0.path == candidate.path && !$0.isAutomatic }
            return ScanSource(id: existing?.id ?? candidate.id, name: candidate.name, path: candidate.path,
                              bookmark: candidate.bookmark, kind: .fullImport)
        }
        let authorizationProblems = problems
        run(cancellable: .fullImport) { generation in
            try await self.importSources(
                sources, in: contents, generation: generation, notices: authorizationProblems,
                emptyMessage: "Full Import could not scan the selected folders."
            )
        }
    }

    func discoverStartupSources() async {
        guard contents != nil else { return }
        if let sourceDiscovery {
            await sourceDiscovery.value
            return
        }
        let session = generation
        sourceDiscoveryFailure = nil
        let discovery = Task {
            do {
                let providers = try await discoverProviders(SourceKind.automaticProviders)
                try Task.checkCancellation()
                let folders = try LocalScanner.suggestedContextFolders()
                guard generation == session, !Task.isCancelled else { return }
                sourceSuggestions = SourceSuggestions(providers: providers, folders: folders)
            } catch {
                guard generation == session, !Task.isCancelled else { return }
                sourceDiscoveryFailure = error.localizedDescription
            }
        }
        sourceDiscovery = discovery
        await discovery.value
        if generation == session { sourceDiscovery = nil }
    }

    func shouldOfferStartupSources(in contents: VaultContents) -> Bool {
        guard !presentedStartupSuggestions, let sourceSuggestions else { return false }
        let reviewed = Set(contents.reviewedSourceSuggestions ?? [])
        guard sourceSuggestions.reviewIDs.contains(where: { !reviewed.contains($0) }) else { return false }
        presentedStartupSuggestions = true
        return true
    }

    func recordReviewedSources(_ reviewIDs: [String]) {
        guard let contents else { return }
        let reviewed = Set(contents.reviewedSourceSuggestions ?? []).union(reviewIDs).sorted()
        guard reviewed != (contents.reviewedSourceSuggestions ?? []) else { return }
        update(nil) { $0.reviewedSourceSuggestions = reviewed }
    }

    func importSuggestions(
        _ providers: [ScanSource], folders: [SuggestedContextFolder] = [], reviewed reviewIDs: [String] = []
    ) {
        guard let contents, !busy, !providers.isEmpty || !folders.isEmpty else { return }
        let selectionGeneration = generation
        var authorizedFolders: [ScanSource] = []
        var authorizationNotices: [String] = []
        for folder in folders {
            let selected = chooseFolders(
                title: "Allow access to \(folder.title)",
                message: "Confirm read access so bymyself.ai can import supported transcripts and text files.",
                prompt: "Allow Read Access", multiple: false, at: folder.url
            )
            guard generation == selectionGeneration, !busy else { return }
            guard let location = selected.first else {
                authorizationNotices.append("\(folder.title) was skipped.")
                continue
            }
            do {
                let candidate = try authorizedSource(location, kind: .fullImport)
                guard candidate.path == folder.url.path else {
                    authorizationNotices.append("\(folder.title) was skipped because a different folder was selected.")
                    continue
                }
                let existing = contents.sources.first { $0.path == candidate.path && $0.kind == .fullImport }
                    ?? contents.sources.first { $0.path == candidate.path && !$0.isAutomatic }
                authorizedFolders.append(ScanSource(
                    id: existing?.id ?? candidate.id, name: folder.title, path: candidate.path,
                    bookmark: candidate.bookmark, kind: .fullImport
                ))
            } catch {
                authorizationNotices.append("\(folder.title) could not be opened. \(error.localizedDescription)")
            }
        }
        let contextSources = authorizedFolders
        let initialNotices = authorizationNotices
        run(cancellable: .suggestedImport) { generation in
            self.status = "Preparing selected sources…"
            let candidates = try await self.discoverProviders(providers.map(\.kind))
            var notices = initialNotices
            let sources = providers.flatMap { reviewed -> [ScanSource] in
                let kind = reviewed.kind
                guard let candidate = candidates.first(where: { $0.kind == kind }),
                      candidate.path == reviewed.path, candidate.additionalPaths == reviewed.additionalPaths else {
                    notices.append("\(kind.title) locations changed. Choose Check Again to review the current folders.")
                    return []
                }
                if let source = self.automaticSource(candidate, in: contents) {
                    return [source]
                }
                return contents.sources.filter {
                    !$0.isAutomatic && $0.kind == kind
                        && ($0.path == candidate.path || candidate.additionalPaths.contains($0.path))
                }
            }
            try await self.importSources(
                sources + contextSources, in: contents, generation: generation, notices: notices,
                emptyMessage: "No local sources were scanned.", reviewed: reviewIDs
            )
        }
    }

    func stopImport() {
        guard canStopImport else { return }
        canStopImport = false
        status = "Stopping import…"
        operation?.cancel()
    }

    func remove(_ source: ScanSource) {
        update("Source and its imported interactions removed from the vault.") { contents in
            contents.sources.removeAll { $0.id == source.id }
            ProjectEvidence.removeDecisions(forSource: source.id, in: &contents)
            let removedIDs = Set(contents.records.lazy.filter { $0.sourceID == source.id }.map(\.id))
            for id in removedIDs {
                contents.discardTopicResults(forID: id)
                contents.recordProjects?.removeValue(forKey: id)
            }
            contents.inferenceEvents?.removeAll { removedIDs.contains($0.recordID) }
            contents.records.removeAll { $0.sourceID == source.id }
            ProjectMatch.prune(in: &contents)
            Continuity.prune(in: &contents)
        }
    }

    func rememberBrief(_ result: ProjectBrief.Result, project: LocalProject, snapshot: VaultContents) {
        guard !busy, var current = contents, current.projects?.contains(project) == true,
              current.records == snapshot.records, current.recordProjects == snapshot.recordProjects,
              current.projectEvidenceOverrides == snapshot.projectEvidenceOverrides,
              current.rememberBrief(result, project: project) else { return }
        let updated = current
        run { generation in
            try await self.storage.save(updated, generation: generation)
            guard self.generation == generation else { return }
            self.publishingBriefCache = true
            self.contents = updated
            self.publishingBriefCache = false
        }
    }

    func setCoverWhenInactive(_ enabled: Bool) {
        update(nil) { $0.coverWhenInactive = enabled }
    }

    /// Save a project and its first explicitly chosen conversation together.
    /// A failed write does not leave an empty project or dismiss the editor.
    func saveProject(
        id: UUID?, name: String, description: String, including record: InteractionRecord?,
        revision: Int, completion: @escaping @MainActor (UUID?, String?) -> Void
    ) throws {
        guard var contents, !busy, continuity.revision == revision else { throw ProjectValidationError.stale }
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let detail = description.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, title.utf16.count <= 55 else { throw ProjectValidationError.name }
        guard detail.utf16.count <= 500 else { throw ProjectValidationError.description }
        var projects = contents.projects ?? []
        guard !projects.contains(where: {
            $0.id != id && $0.name.compare(title, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame
        }) else { throw ProjectValidationError.duplicateName }

        let project = LocalProject(id: id ?? UUID(), name: title,
                                   description: detail.isEmpty ? "Conversations about \(title)." : detail)
        if let id {
            guard record == nil, let index = projects.firstIndex(where: { $0.id == id }) else {
                throw ProjectValidationError.stale
            }
            if projects[index] == project {
                continuity.select(id)
                completion(id, nil)
                return
            }
            projects[index] = project
        } else {
            projects.append(project)
        }
        contents.projects = projects
        if let record {
            guard contents.records.contains(record),
                  ProjectEvidence.setDecision(true, projectID: project.id, record: record, in: &contents)
            else { throw ProjectValidationError.stale }
        }
        let updated = contents
        run { generation in
            do {
                try await self.storage.save(updated, generation: generation)
                guard self.generation == generation else { return }
                self.contents = updated
                self.continuity.select(project.id)
                self.status = record == nil ? "Project saved in your encrypted vault." :
                    "Project and conversation saved in your encrypted vault."
                completion(project.id, nil)
            } catch {
                guard self.generation == generation else { return }
                completion(nil, error.localizedDescription)
                throw error
            }
        }
    }

    func removeProject(_ id: UUID) {
        update("Project removed.") { contents in
            contents.projects?.removeAll { $0.id == id }
            contents.recordProjects = contents.recordProjects?.compactMapValues { projects in
                let remaining = projects.filter { $0 != id }
                return remaining.isEmpty ? nil : remaining
            }
            ProjectEvidence.removeDecisions(forProject: id, in: &contents)
            ProjectMatch.prune(in: &contents)
            Continuity.remove(projectID: id, in: &contents)
        }
    }

    func addConversation(_ record: InteractionRecord, to project: LocalProject) {
        guard let contents else { return }
        guard let index = contents.records.firstIndex(where: { $0.id == record.id }) else {
            failure = "This conversation is no longer in the vault."
            return
        }
        setProjectEvidence(true, projectID: project.id, recordIndex: index, record: record) { error in
            self.failure = error
            self.status = error == nil ? "Conversation added to \(project.name) in your encrypted vault." : nil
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

        if decision != true { Continuity.prune(in: &contents) }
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
            self.continuity.select(projectID)
            completion(nil)
        }
    }

    /// Save the evidence and its checkpoint as one vault write. Computing fingerprints
    /// and validating suggested conversations must not block the main window.
    func saveContinuity(_ edit: ContinuityEdit, revision: Int, completion: @escaping ContinuityCompletion) {
        guard let contents, continuity.revision == revision else {
            completion(nil, "Your sources changed. Open Home to review them again.")
            return
        }
        guard !busy else {
            completion(nil, "Wait for the current vault operation to finish.")
            return
        }
        run { generation in
            do {
                let task = Task.detached(priority: .userInitiated) { try edit.applying(to: contents) }
                let (updated, projectID) = try await withTaskCancellationHandler {
                    try await task.value
                } onCancel: {
                    task.cancel()
                }
                try Task.checkCancellation()
                guard self.generation == generation, self.continuity.revision == revision else { return }
                try await self.storage.save(updated, generation: generation)
                guard self.generation == generation else { return }
                self.contents = updated
                if self.continuity.revision == revision { self.continuity.invalidate(keepHandoff: edit.keepsHandoff) }
                if let projectID { self.continuity.select(projectID) }
                self.status = edit.confirmation
                completion(projectID, nil)
            } catch {
                guard self.generation == generation else { return }
                completion(nil, error.localizedDescription)
                throw error
            }
        }
    }

    func setTopics(_ record: InteractionRecord, _ topics: [String]?) {
        guard !ReviewMode.enabled, !busy, var updated = contents else { return }
        guard updated.setManualTopics(topics, for: record) else {
            failure = "This message or topic choice has changed. Reopen the message to review it."
            return
        }
        let text = topics == nil ? "Correction removed. Model results are unchanged."
            : "Correction saved. Classification will skip this message."
        update(text) { $0 = updated }
    }

    /// Serialize analysis and any resulting save with all other vault work.
    /// The worker owns no keys. Only this actor can publish a completed review.
    func runProjectMatch(file: URL?, saving: Bool = false) {
        guard !ReviewMode.enabled, !busy, !projectMatches.busy, !activity.running,
              let data = contents, let project = projectMatches.project,
              data.projects?.contains(project) == true else { return }
        let revision = briefRevision
        run { generation in
            guard self.generation == generation, self.briefRevision == revision, !Task.isCancelled else { return }
            let write: ProjectMatchSession.Writer = { report,include,exclude,run in
                guard self.generation == generation, self.briefRevision == revision,
                      !ReviewMode.enabled, let current = self.contents else { throw CancellationError() }
                let operation = Task.detached(priority: .userInitiated) {
                    var updated = current
                    try ProjectMatch.apply(report, include:include, exclude:exclude, in:&updated)
                    Continuity.prune(in:&updated)
                    try Task.checkCancellation()
                    return updated
                }
                let updated = try await withTaskCancellationHandler {
                    try await operation.value
                } onCancel: { operation.cancel() }
                try Task.checkCancellation()
                guard self.generation == generation, self.briefRevision == revision else { throw CancellationError() }
                try await self.storage.save(updated, generation:generation)
                guard self.generation == generation else { throw CancellationError() }
                self.publishingMatchRun = run
                self.contents = updated
                self.publishingMatchRun = nil
                self.continuity.select(project.id)
                self.status = "Project review saved · \(include.count.formatted()) added · \(exclude.count.formatted()) excluded."
            }
            if saving {
                await self.projectMatches.save(write:write)
            } else {
                await self.projectMatches.scan(data, file:file, log:self.activity, write:write)
            }
        }
    }

    func startQwen(_ scope: QwenSession.Scope, file: URL) {
        guard !busy, let contents else { return }
        let request = generation
        let store = storage
        let job = activity.qwen.start(scope, file: file, data: contents, log: activity,
                                      liveLedger: activity.evaluations) { [weak self] updated, checkpoint in
            // A final completed batch may be saved while locking. Never restore the old UI.
            if checkpoint { try await store.saveInferenceHistory(updated, generation: request) }
            guard let self, request == self.generation else { return }
            if checkpoint { self.contents = updated }
        } ended: { [weak self] in
            guard let self, request == self.generation else { return }
            self.busy = false
            self.operation = nil
            self.activity.evaluations.synchronize(self.contents?.inferenceEvents ?? [])
            if self.activity.qwen.failed { self.failure = self.activity.qwen.status }
            else { self.status = self.activity.qwen.status }
        }
        if let job {
            busy = true
            status = nil
            failure = nil
            operation = job
        }
    }

    // Buttons need these values when a batch stops, not on every token.
    private func recountPending() {
        pendingQwen = 0
        correctedCount = 0
        hasPendingTags = false
        hasAppliedTags = false
        guard let contents else { return }
        for record in contents.records {
            if contents.manualTopics?[record.id] != nil { correctedCount += 1 }
            if contents.needsQwen(record) { pendingQwen += 1 }
            if let tags = contents.topics(for: record) {
                if !tags.isEmpty { hasAppliedTags = true }
            } else {
                hasPendingTags = true
            }
        }
    }

    @discardableResult
    func startLocalInference(reclassifyAll: Bool = false) -> Bool {
        guard let contents, !busy else { return false }
        let existing = contents.recordTags ?? [:]
        let pending = contents.classificationRecords(qwen: false, recheck: reclassifyAll)
        guard !pending.isEmpty else { return false }

        activity.evaluations.synchronize(contents.inferenceEvents ?? [])
        localInferenceProgress = .init(completed: 0, total: pending.count)
        run(cancellable: .localInference) { generation in
            guard LocalTagger.isAvailable else { throw LocalInferenceError.modelUnavailable }
            let classifier = LocalTagger()
            var checkpoint = contents
            var history = contents.inferenceEvents ?? []
            var savedEventCount = history.count
            var tags = existing
            var completed = 0
            let clock = ContinuousClock()
            var nextProgressUpdate = clock.now
            do {
                while completed < pending.count {
                    try await self.waitForLocalInference(generation: generation)
                    let batchSize = completed == 0 ? 1 : 24
                    let end = min(completed + batchSize, pending.count)
                    let batch = await self.tagBatch(pending[completed..<end], classifier: classifier)
                    history.append(contentsOf: batch)
                    try Task.checkCancellation()
                    guard self.generation == generation, var progress = self.localInferenceProgress else {
                        throw CancellationError()
                    }

                    for event in batch { tags[event.recordID] = event.tags }
                    completed = end
                    if clock.now >= nextProgressUpdate || completed == pending.count || progress.phase == .pausing {
                        progress.completed = completed
                        self.activity.evaluations.synchronize(history)
                        self.localInferenceProgress = progress
                        nextProgressUpdate = clock.now + .milliseconds(80)
                    }
                    if history.count - savedEventCount >= 240 {
                        checkpoint.inferenceEvents = history
                        try await self.storage.saveInferenceHistory(checkpoint, generation: generation)
                        savedEventCount = history.count
                        if self.generation == generation { self.contents = checkpoint }
                    }
                }

                try await self.waitForLocalInference(generation: generation)
                self.localInferenceProgress = .init(completed: pending.count, total: pending.count, phase: .saving)
                var updated = checkpoint
                updated.localInferenceEnabled = true
                updated.recordTags = tags
                for record in pending { updated.recordTagEngines?.removeValue(forKey: record.id) }
                updated.inferenceEvents = history
                try await self.storage.save(updated, generation: generation)
                guard self.generation == generation else { return }
                self.contents = updated
                if completed > 0 {
                    self.status = "Checked \(completed.formatted()) \(completed == 1 ? "record" : "records")."
                }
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
        operation?.cancel()
        releaseLocalInferencePause()
    }

    func disableLocalInference() {
        update("Classification is off.") { $0.localInferenceEnabled = false }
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

    private func tagBatch(
        _ records: ArraySlice<InteractionRecord>, classifier: LocalTagger
    ) async -> [LocalInferenceEvent] {
        let worker = Task.detached(priority: .utility) {
            var events: [LocalInferenceEvent] = []
            events.reserveCapacity(records.count)
            for record in records {
                if Task.isCancelled { break }
                events.append(classifier.event(for: record))
            }
            return events
        }
        return await withTaskCancellationHandler {
            await worker.value
        } onCancel: {
            worker.cancel()
        }
    }

    /// A refresh only revisits approved roots. A newly discovered location
    /// must be reviewed before it can join an existing automatic source.
    func refreshConnectedSources() {
        guard let contents, !busy, !contents.sources.isEmpty else { return }
        run(cancellable: .suggestedImport) { generation in
            self.status = "Checking connected sources…"
            let automatic = contents.sources.filter(\.isAutomatic)
            let current = try await self.discoverProviders(automatic.map(\.kind))
            var notices: [String] = []
            let approved = contents.sources.filter { source in
                if !source.isAutomatic {
                    if source.bookmark != nil { return true }
                } else if let found = current.first(where: { $0.kind == source.kind }) {
                    let paths = Set([found.path] + found.additionalPaths)
                    if Set([source.path] + source.additionalPaths).isSubset(of: paths) { return true }
                }
                notices.append("Check the location of " + source.name + " in Dataset.")
                return false
            }
            try await self.importSources(approved, in: contents, generation: generation, notices: notices,
                                         emptyMessage: "No connected sources could be refreshed.")
        }
    }

    func scan(_ source: ScanSource) {
        guard let contents, contents.sources.contains(where: { $0.id == source.id }) else { return }
        if source.isAutomatic {
            importSuggestions([source])
            return
        }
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

    private func chooseFolders(
        title: String, message: String, prompt: String, multiple: Bool, at location: URL? = nil
    ) -> [URL] {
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
        panel.directoryURL = location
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

    private func discoverProviders(_ kinds: [SourceKind]) async throws -> [ScanSource] {
        let worker = Task.detached(priority: .utility) {
            try kinds.flatMap { kind in
                try Task.checkCancellation()
                return try LocalScanner.discover(kind)
            }
        }
        return try await withTaskCancellationHandler {
            try await worker.value
        } onCancel: {
            worker.cancel()
        }
    }

    private func automaticSource(_ candidate: ScanSource, in contents: VaultContents) -> ScanSource? {
        let paths = [candidate.path] + candidate.additionalPaths
        let sameKind = contents.sources.filter { $0.kind == candidate.kind }
        let manual = sameKind.filter { !$0.isAutomatic && paths.contains($0.path) }
        let existing = sameKind.first(where: \.isAutomatic)
            ?? manual.first(where: { $0.kind != .antigravity })
        let manuallyConnected = Set(manual.filter { $0.id != existing?.id }.map(\.path))
        let newPaths = paths.filter { !manuallyConnected.contains($0) }
        guard let first = newPaths.first else { return nil }
        return ScanSource(
            id: existing?.id ?? candidate.id, name: candidate.name, path: first, kind: candidate.kind,
            isAutomatic: true, additionalPaths: Array(newPaths.dropFirst())
        )
    }

    private func importSources(
        _ sources: [ScanSource], in contents: VaultContents, generation: Int, notices: [String],
        emptyMessage: String, reviewed reviewIDs: [String] = []
    ) async throws {
        var updated = contents
        var imported: [InteractionRecord] = []
        var problems = notices
        var warnings: [String] = []
        var completed = 0
        for (index, source) in sources.enumerated() {
            try Task.checkCancellation()
            status = sources.count == 1 ? "Scanning \(source.name)…"
                : "Scanning \(index + 1) of \(sources.count) • \(source.name)…"
            do {
                let result = try await scanLocally(source)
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
                problems.append("\(source.name) could not be scanned. \(error.localizedDescription)")
            }
        }
        try Task.checkCancellation()
        guard completed > 0 else {
            status = nil
            failure = summaryWithNotes(emptyMessage, notes: problems)
            return
        }

        let changes = try merge(imported, into: &updated)
        try Task.checkCancellation()
        canStopImport = false
        if !reviewIDs.isEmpty {
            updated.reviewedSourceSuggestions = Set(contents.reviewedSourceSuggestions ?? []).union(reviewIDs).sorted()
        }
        if updated.sources != contents.sources || changes.added + changes.refreshed > 0
            || updated.reviewedSourceSuggestions != contents.reviewedSourceSuggestions {
            status = "Saving import…"
            try await storage.save(updated, generation: generation)
            guard self.generation == generation else { return }
            self.contents = updated
        }
        let total = sources.count + notices.count
        let counts = "Imported \(changes.added) new interactions. Updated \(changes.refreshed)."
        let summary = "Scanned \(completed) of \(total) \(total == 1 ? "source" : "sources"). \(counts)"
        status = summaryWithNotes(summary, notes: problems + warnings)
    }

    private func scanLocally(_ source: ScanSource) async throws -> ScanResult {
        let excludedFolder = source.kind == .fullImport || source.isAutomatic
            ? indexURL.deletingLastPathComponent() : nil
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
        // Keep conversation-level project decisions when an active log moves to its archive.
        var previousPaths: [UUID: [String: String]] = [:]
        for record in records {
            guard let position = positions[record.id] else { continue }
            let previous = contents.records[position]
            if previous.sourceID == record.sourceID, previous.relativePath != record.relativePath {
                previousPaths[record.sourceID, default: [:]][record.relativePath] = previous.relativePath
            }
        }
        var added = 0
        var refreshed = 0
        for scanned in records {
            try Task.checkCancellation()
            let record: InteractionRecord
            if let previousPath = previousPaths[scanned.sourceID]?[scanned.relativePath] {
                record = InteractionRecord(
                    id: scanned.id, sourceID: scanned.sourceID, sourceName: scanned.sourceName,
                    relativePath: previousPath, role: scanned.role, text: scanned.text, timestamp: scanned.timestamp,
                    projectHint: scanned.projectHint
                )
            } else {
                record = scanned
            }
            if let position = positions[record.id] {
                let old = contents.records[position]
                let changed = old.role != record.role || !old.text.utf8.elementsEqual(record.text.utf8)
                if changed || old != record {
                    if changed {
                        contents.discardTopicResults(forID: record.id)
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
        if refreshed > 0 {
            ProjectMatch.prune(in: &contents)
            Continuity.prune(in: &contents)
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

    func saveShare(_ draft: ShareDraft, correspondence: ShareCorrespondence?, protection: ShareProtection,
                   completion: @escaping @MainActor (ShareDraftExport) -> Void) {
        guard var updated = contents, !busy else { return }
        if let correspondence, updated.shareCorrespondences?.contains(where: { $0.id == correspondence.id }) != true {
            updated.shareCorrespondences = (updated.shareCorrespondences ?? []) + [correspondence]
        }
        run { generation in
            if case .encrypted(let passphrase) = protection {
                try await self.storage.checkRecipientPassphrase(passphrase, generation: generation)
            }
            if correspondence != nil {
                try await self.storage.save(updated, generation: generation)
                guard self.generation == generation else { return }
                self.contents = updated
            }
            let result = try await self.storage.export(draft, protection: protection, generation: generation)
            guard self.generation == generation else { return }
            completion(result)
        }
    }

    func openIndex() {
        if !NSWorkspace.shared.open(indexURL) {
            failure = "The default browser could not open the local index. Use Show Vault Folder to open index.html."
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
        case fullImport, suggestedImport, localInference

        var message: String {
            switch self {
            case .fullImport: "Full Import stopped before saving."
            case .suggestedImport: "Local source import stopped before saving."
            case .localInference: "Classification stopped before saving tags."
            }
        }
    }

    private func run(cancellable: CancellableOperation? = nil, _ work: @escaping @MainActor (Int) async throws -> Void) {
        guard !busy else { return }
        let generation = generation
        busy = true
        canStopImport = cancellable == .fullImport || cancellable == .suggestedImport
        status = nil
        failure = nil
        operation = Task {
            defer {
                if self.generation == generation {
                    self.busy = false
                    self.canStopImport = false
                    self.localInferenceProgress = nil
                    if cancellable == .localInference {
                        self.activity.evaluations.synchronize(self.contents?.inferenceEvents ?? [])
                    }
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
    case name, description, duplicateName, stale

    var errorDescription: String? {
        switch self {
        case .name: "Enter a project name up to 55 characters."
        case .description: "Keep the optional description to 500 characters or fewer."
        case .duplicateName: "A project already uses that name."
        case .stale: "The vault changed. Close this editor and review the project or conversation again."
        }
    }
}

private enum ImportSelectionError: LocalizedError {
    case vaultFolder

    var errorDescription: String? { "Choose a folder outside the bymyself.ai vault." }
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
        if ReviewMode.enabled {
            guard !create else { throw CancellationError() }
            // Drop the write session and key before handing over the read-only value.
            defer { vault.lock() }
            return try vault.unlock(passphrase: passphrase)
        }
        if create && !vault.exists {
            return try vault.create(passphrase: passphrase)
        }
        return try vault.unlock(passphrase: passphrase)
    }

    func checkRecipientPassphrase(_ passphrase: String, generation: Int) throws {
        try Task.checkCancellation()
        guard generation == self.generation else { throw CancellationError() }
        try vault.checkRecipientPassphrase(passphrase)
    }

    func export(_ draft: ShareDraft, protection: ShareProtection, generation: Int) throws -> ShareDraftExport {
        try Task.checkCancellation()
        guard generation == self.generation else { throw CancellationError() }
        guard !ReviewMode.enabled else { throw CancellationError() }
        return try draft.export(inVaultDirectory: vault.folder, protection: protection)
    }

    func save(_ contents: VaultContents, generation: Int) throws {
        try Task.checkCancellation()
        guard !ReviewMode.enabled, generation == self.generation else { throw CancellationError() }
        try vault.save(contents)
    }

    func saveInferenceHistory(_ contents: VaultContents, generation: Int) throws {
        // A completed evaluation still belongs in the audit trail if the run is canceled.
        guard !ReviewMode.enabled, generation == self.generation else { throw CancellationError() }
        try vault.save(contents)
    }

    func lock(generation: Int) {
        guard generation > self.generation else { return }
        self.generation = generation
        vault.lock()
    }
}
