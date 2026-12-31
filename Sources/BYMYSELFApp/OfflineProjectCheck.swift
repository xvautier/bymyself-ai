import BYMYSELFCore
import Darwin
import Foundation

/// Exercise the packaged reader, native code and bundled scripts before any app or user vault is opened.
@MainActor
enum OfflineProjectCheck {
    private enum Failure: Error {
        case membership, citations, timeline, encryptedIndex, updates, narrative, discovery, activity, installation, continuity
    }

    static func run(_ arguments: ArraySlice<String>) -> Int32 {
        guard arguments.count <= 1, arguments.first?.hasPrefix("/") != false else {
            print("Usage: bymyself --verify-project-phases [absolute-path-to-local-gguf]")
            return EXIT_FAILURE
        }
        let model = arguments.first.map { URL(fileURLWithPath: $0) }
        let files = FileManager.default
        let folder = files.temporaryDirectory.appending(path: "project-check-\(UUID().uuidString)")
        do {
            try files.createDirectory(at: folder, withIntermediateDirectories: false,
                                      attributes: [.posixPermissions: 0o700])
            // Wait until the temporary vault has closed, and check cleanup on success and failure.
            let outcome = Result {
                if model == nil, let pack = ModelInstallation.includedModel {
                    // Exercise installation without touching the owner's app support directory.
                    let base = folder.appending(path: "test-models", directoryHint: .isDirectory)
                    let store = OfflineModelStore(baseDirectory: base)
                    let installed = try store.install(from: pack)
                    let reopened = OfflineModelStore(baseDirectory: base)
                    guard try reopened.installedURL() == installed else { throw Failure.installation }
                    try verify(in: folder, model: installed)
                    try reopened.remove()
                    guard try store.installedURL() == nil else { throw Failure.installation }
                    print("PASS offline model install, reopen, classification, narrative and removal.")
                } else {
                    try verify(in: folder, model: model)
                }
            }
            try files.removeItem(at: folder)
            try outcome.get()
            print("PASS temporary vault removed.")
            return EXIT_SUCCESS
        } catch let failure as OfflineModelStore.Failure {
            print("FAIL offline model installation — \(failure.localizedDescription)")
        } catch let failure as Failure {
            print("FAIL project check — \(failure).")
        } catch let failure as ProjectNarrative.Failure {
            print("FAIL narrative — \(failure.errorDescription ?? "model error")")
        } catch {
            print("FAIL project check — \(type(of: error)).")
        }
        return EXIT_FAILURE
    }

    private static func verify(in folder: URL, model: URL?) throws {
        let project = LocalProject(name: "Community garden", description: "Volunteer watering schedule")
        let source = UUID()
        func message(_ id: String, _ text: String, _ day: Int? = nil, path: String = "plan",
                     role: String = "user") -> InteractionRecord {
            InteractionRecord(id: id, sourceID: source, sourceName: "Fictional notebook", relativePath: path,
                              role: role, text: text,
                              timestamp: day.map { Date(timeIntervalSince1970: 1_780_000_000 + Double($0 * 86_400)) })
        }
        let plan = message("first", "We decided to water the garden on Tuesday and Friday mornings.", 1)
        let idea = message("idea", "I suggest asking the volunteers to water on weekends instead.", 2, role: "assistant")
        let repeated = message("repeat", plan.text, 3, path: "rota")
        let change = message("change", "We switched the watering schedule to Monday and Thursday mornings because the gate is locked on Tuesdays.", 4)
        let restored = message("return", plan.text, 5)
        let excluded = message("excluded", "We chose a different watering schedule.", 6, path: "excluded")
        let quote = "Keep the Cafe\u{301} seedlings shaded 🌱."
        let prefix = "```\r\n\(quote)\r\n```\r\n\r\n" + String(repeating: "💬", count: 40_000) + "\r\n\r\n- "
        let late = message("late", prefix + quote)
        let key = UUID().uuidString
        var vault = Vault(folder: folder)
        defer { vault.lock() }
        var data = try vault.create(passphrase: key)
        data.projects = [project]
        data.records = [plan, idea, repeated, change, restored, excluded]
        data.records += (0..<35).map { message("filler-\($0)", "OK.") }
        data.records.append(late)
        data.recordProjects = [repeated.id: [project.id], excluded.id: [project.id]]
        ProjectEvidence.setDecision(true, projectID: project.id, record: plan, in: &data)
        ProjectEvidence.setDecision(false, projectID: project.id, record: excluded, in: &data)
        let brief = try ProjectBrief.build(project: project, in: data)
        let highlights = brief.highlights.flatMap(\.sources)
        guard brief.stats.first, brief.stats.added == data.records.count - 1,
              highlights.contains(where: { $0.recordID == idea.id && $0.kind == "proposal" }),
              !highlights.contains(where: { $0.recordID == excluded.id }) else { throw Failure.membership }
        print("PASS 1 — project membership, exclusions and highlights.")

        guard let link = highlights.first(where: { $0.recordID == late.id }),
              let reader = ProjectSource(link, number: 1, in: data), reader.position > 30,
              reader.passage.record.text[reader.passage.range].utf8.elementsEqual(quote.utf8),
              NSRange(reader.passage.range, in: late.text).location == prefix.utf16.count else {
            throw Failure.citations
        }
        var edited = data
        edited.records[edited.records.count - 1] = message(late.id, late.text + " Later edit.")
        guard ProjectSource(link, number: 1, in: edited) == nil else { throw Failure.citations }
        print("PASS 2 — exact Unicode passage after 30 messages and stale source rejection.")

        guard brief.timeline.map(\.decision) == ["decision", "reversal", "decision", "direction"],
              brief.timeline.map(\.count) == [2, 1, 1, 1],
              brief.timeline.flatMap(\.sources).map(\.recordID) == [plan.id, repeated.id, change.id, restored.id, late.id]
        else { throw Failure.timeline }
        data.rememberBrief(brief, project: project)
        try vault.save(data)
        vault.lock()
        let html = try String(contentsOf: vault.indexURL, encoding: .utf8)
        guard !html.contains(plan.text), !html.contains("{{NARRATIVE_KERNEL}}") else { throw Failure.encryptedIndex }
        data = try vault.unlock(passphrase: key)
        let reopened = try ProjectBrief.build(project: project, in: data)
        guard reopened.stats.reused == brief.stats.added, reopened.timeline == brief.timeline,
              reopened.highlights == brief.highlights else { throw Failure.encryptedIndex }
        data.records[data.records.count - 1] = message(late.id, "Keep the seedlings indoors.")
        let extra = message("added", "How much water is needed?", path: "questions")
        data.records.append(extra)
        ProjectEvidence.setDecision(true, projectID: project.id, record: extra, in: &data)
        ProjectEvidence.setDecision(false, projectID: project.id, record: repeated, in: &data)
        let update = try ProjectBrief.build(project: project, in: data)
        var fresh = data
        fresh.projectBriefCache = nil
        let cold = try ProjectBrief.build(project: project, in: fresh)
        guard update.stats.added == 1, update.stats.removed == 1, update.stats.changed == 1,
              update.stats.reused == brief.stats.added - 2, update.highlights == cold.highlights,
              update.timeline == cold.timeline else { throw Failure.updates }
        print("PASS 3 — repeated decision, reversal, reinstatement, encrypted reopen and incremental rebuild.")

        let example = VaultContents(records: [plan, idea, change], projects: [project], recordProjects: [plan.id: [project.id]])
        try checkNarrative(model, in: folder, project: project, data: example)
        try checkDiscovery()
        try checkActivity()
        try checkContinuity(in: folder)
        if let model { try checkQwen(model) }
    }

    private static func checkQwen(_ file: URL) throws {
        let classifier = try ProjectNarrative.Classifier(file: file) { _, _, _ in }
        let first = try classifier.classify("Forecast our company budget and reconcile invoices with payroll expenses.")
        let second = try classifier.classify("Refactor this JavaScript code and debug the failing unit test in my Node.js application.")
        guard first.tags == ["Finance"], second.tags == ["Engineering"],
              first.inputTokens > 0, second.outputTokens > 0, !first.invalidOutput, !second.invalidOutput
        else { throw Failure.activity }
        let common = "The following is the Codex agent history added since your last approval assessment.\n" +
            ">>> ROOT CONVERSATION START\nassistant: " + String(repeating: "Prior activity. ", count: 400)
        let money = try classifier.classify(common + "\nuser: Forecast our company budget and reconcile invoices with payroll expenses.")
        let code = try classifier.classify(common + "\nuser: Refactor this JavaScript code and debug the failing unit test in my Node.js application.")
        guard money.cleaned, code.cleaned, money.tags == first.tags, code.tags == second.tags,
              money.inputTokens == first.inputTokens, code.inputTokens == second.inputTokens else { throw Failure.activity }
        print("PASS Qwen classification — distinct budget and software requests survived the same long review history.")
    }

    private static func checkContinuity(in folder: URL) throws {
        var data = Continuity.sample(addingTo: VaultContents())
        let home = try Continuity.home(in: data)
        guard let orchard = home.projects.first, orchard.added == 1,
              let addition = home.suggestions.first(where: { $0.projectID == orchard.id }),
              let note = addition.conversations.first else { throw Failure.continuity }
        let why = try Continuity.ask("Why did we move the release?", projectID: orchard.id, context: [], in: data)
        guard let move = why.claims.first(where: { $0.text.contains("Monday") }),
              let ref = move.sources.first,
              let passage = Continuity.resolve(ref, projectID: orchard.id, in: data),
              String(passage.record.text[passage.range]) == ref.quote else { throw Failure.continuity }
        let past = try Continuity.ask("What was the previous plan?", projectID: orchard.id, context: why.context, in: data)
        guard past.claims.contains(where: { $0.text.contains("Friday") }) else { throw Failure.continuity }
        try Continuity.review(projectID: orchard.id, nextStep: "Check the older phone.", in: &data)
        try Continuity.accept(addition, keys: [note.key], name: addition.name, in: &data)
        var vault = Vault(folder: folder.appending(path: "continuity"))
        let password = UUID().uuidString
        _ = try vault.create(passphrase: password)
        try vault.save(data)
        vault.lock()
        let restored = try vault.unlock(passphrase: password)
        defer { vault.lock() }
        let again = try Continuity.home(in: restored)
        guard again.projects.first?.added == 2 else { throw Failure.continuity }
        let draft = Continuity.handoff(projectName: orchard.name, claims: [move], nextStep: "Test the phone.")
        var gate = HandoffApproval()
        gate.edit(draft)
        guard !gate.canCopy else { throw Failure.continuity }
        gate.review(true)
        guard gate.canCopy else { throw Failure.continuity }
        gate.edit(draft + " Revision")
        guard !gate.canCopy else { throw Failure.continuity }
        gate.edit("password=secret123")
        gate.review(true)
        guard !gate.canCopy else { throw Failure.continuity }
        gate.privateTerms = ["FictionalName"]
        gate.edit("FictionalName will test the phone")
        gate.review(true)
        guard !gate.canCopy else { throw Failure.continuity }
        gate.edit(draft)
        gate.review(true)
        guard gate.consume() == draft, !gate.canCopy else { throw Failure.continuity }
        print("PASS continuity — suggestions, scoped follow-up, exact citation, encrypted checkpoint and reviewed handoff.")
    }

    private static func checkActivity() throws {
        let log = ModelActivityLog()
        let pass = ProjectNarrative.Activity(index: 1, total: 1, prompt: "Example input", inputTokens: 2,
                                             response: "Example output", outputTokens: 2, isComplete: true)
        let first = log.start(project: "Example")
        log.receive(pass, for: first)
        log.finish(first, state: "Completed")
        guard log.calls.last?.passes == [pass], !log.running else { throw Failure.activity }
        log.closeBrief()
        log.receive(pass, for: first)
        guard let cleared = log.calls.first, cleared.textCleared, cleared.inputTokens == 2,
              cleared.outputTokens == 2, cleared.passes.first?.prompt == "",
              cleared.passes.first?.response == "" else { throw Failure.activity }

        log.keepUntilLock = true
        let second = log.start(project: "Example")
        log.receive(pass, for: second)
        log.closeBrief()
        guard log.calls.last?.state == "Canceled", log.calls.last?.passes == [pass] else { throw Failure.activity }
        log.keepUntilLock = false
        guard log.calls.last?.passes.first?.prompt == "" else { throw Failure.activity }
        let label = log.start(project: "Test message", classification: true)
        log.receive(pass, for: label)
        log.closeBrief()
        guard log.running, log.calls.last?.passes == [pass] else { throw Failure.activity }
        log.finish(label, state: "Completed", detail: "Design")
        log.finish(label, state: "Completed", detail: "Design")
        guard log.labelCounts == ["Design": 1] else { throw Failure.activity }
        log.closeBrief()
        guard log.calls.last?.passes == [pass] else { throw Failure.activity }
        let pending = log.start(project: "Example")
        log.clear()
        log.receive(pass, for: pending)
        log.finish(pending, state: "Completed")
        guard log.calls.isEmpty, log.labelCounts.isEmpty, !log.keepUntilLock else { throw Failure.activity }
        print("PASS model activity — completion, cancellation, retention, clearing and late callbacks.")
    }

    private static func checkNarrative(_ model: URL?, in folder: URL, project: LocalProject,
                                       data: VaultContents) throws {
        let brief = try ProjectBrief.build(project: project, in: data)
        let bad = folder.appending(path: "invalid-weights")
        try Data("GGUF".utf8).write(to: bad)
        do {
            _ = try ProjectNarrative.generate(file: bad, brief: brief) { _, _, _ in }
            throw Failure.narrative
        } catch ProjectNarrative.Failure.format {}
        guard let model else {
            print("SKIP 4 — malformed weights rejected. Supply local GGUF weights to verify native generation.")
            return
        }
        let paragraphs = try ProjectNarrative.generate(file: model, brief: brief) { _, _, _ in }
        let evidence = (brief.timeline + brief.highlights).flatMap(\.sources)
        guard (1...3).contains(paragraphs.count) else { throw Failure.narrative }
        for paragraph in paragraphs {
            guard !paragraph.text.isEmpty, !paragraph.sources.isEmpty else { throw Failure.narrative }
            for citation in paragraph.sources {
                guard evidence.contains(citation), ProjectSource(citation, number: 1, in: data) != nil
                else { throw Failure.narrative }
            }
        }
        print("PASS 4 — native CPU model generated \(paragraphs.count) cited paragraphs.")
    }

    private static func checkDiscovery() throws {
        let sample = ProjectDiscovery.sample()
        let ids = Set((sample.projects ?? []).map(\.id))
        let report = try ProjectDiscovery.build(in: sample, projectIDs: ids)
        guard report.projectCount == 3, report.conversationCount == 6,
              let irrigation = report.expertise.first(where: { $0.label == "drip irrigation" }),
              Set(irrigation.sources.map(\.project.id)) == ids,
              irrigation.sources.allSatisfy({ $0.role == "user" && $0.kind == "practice" }),
              report.knowledge.contains(where: { $0.label == "soil moisture" }),
              !report.expertise.contains(where: { $0.label == "soil moisture" })
        else { throw Failure.discovery }
        for topic in report.knowledge + report.expertise {
            for citation in topic.sources {
                guard ProjectSource(citation, number: 1, in: sample) != nil else { throw Failure.discovery }
            }
        }
        let selected = Set(ids.prefix(2))
        let filtered = try ProjectDiscovery.build(in: sample, projectIDs: selected)
        guard filtered.projectCount == 2, filtered.conversationCount == 4,
              filtered.expertise.contains(where: { $0.label == "drip irrigation" }),
              (filtered.knowledge + filtered.expertise).flatMap(\.sources).allSatisfy({ selected.contains($0.project.id) })
        else { throw Failure.discovery }
        print("PASS 5 — three fictional projects, scoped discovery, first-person evidence and exact citations.")
    }
}
