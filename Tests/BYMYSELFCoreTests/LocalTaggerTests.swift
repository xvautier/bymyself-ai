import BYMYSELFCore
import Foundation
import Testing

@Test func localTaggerReturnsSupportedTopicsForMixedRecords() {
    let tagger = LocalTagger()
    #expect(LocalTagger.isAvailable)
    #expect(LocalTagger.taskInstruction.contains("Return the tags alone"))
    #expect(LocalTagger.taskInstruction.contains("graph"))
    #expect(LocalTagger.taskInstruction.contains("HTML"))
    #expect(tagger.tags(for: "Refactor the SWIFT function and rerun the failing unit tests for this bug.") == ["Engineering"])
    #expect(tagger.tags(for: "Forecast the budget and reconcile invoices with payroll expenses.") == ["Finance"])
    #expect(tagger.tags(for: "Our meeting agenda will capture attendance and action items from the discussion.") == ["Meetings"])

    let mixed = "SQL query sample variance and build a responsive layout with accessible navigation."
    let tags = tagger.tags(for: mixed)
    #expect(tags == ["Design", "Data"])
    #expect(tags == tagger.tags(for: mixed))
    #expect(Set(tags).isSubset(of: Set(LocalTagger.availableTags)))
}

@Test func localTaggerAbstainsFromWeakMatchesAndBoundsItsInput() {
    let tagger = LocalTagger()
    #expect(tagger.tags(for: "").isEmpty)
    #expect(tagger.tags(for: "An unrelated violet finch sat on the alpine branch.").isEmpty)
    #expect(tagger.tags(for: "Swift Swift Swift Swift").isEmpty)

    let relevantText = "Swift compiler error with a runtime regression and failing tests."
    let padding = String(repeating: "quartz ", count: 3_000)
    #expect(tagger.tags(for: relevantText + padding) == ["Engineering"])
    #expect(tagger.tags(for: padding + relevantText).isEmpty)

    let mixed = """
        A Swift compiler bug and failing test. Monthly budget and payroll expenses.
        Meeting agenda and attendance. A SQL database query. Prototype visual design and layout.
        """
    #expect((1...3).contains(tagger.tags(for: mixed).count))
}

@Test func localInferenceMatchesProjectDescriptionsAndCountsProcessedInput() {
    let compiler = LocalProject(name: "Reliability", description: "Swift compiler regression tests")
    let invoices = LocalProject(name: "Accounting", description: "Monthly invoices and payroll forecast")
    let tagger = LocalTagger(projects: [compiler, invoices])
    let text = "Swift SWIFT Swift swift and compiler."
    let result = tagger.evaluate(text)

    #expect(result.projectIDs == [compiler.id])
    #expect(result.tags == tagger.tags(for: text))
    // The fourth occurrence still counts as input even though its feature weight is capped.
    #expect(result.inputTokens == 5)
    #expect(tagger.evaluate("a the and").inputTokens == 0)
    #expect(tagger.evaluate("An unrelated violet finch sat on the alpine branch.").projectIDs.isEmpty)
    #expect(tagger.evaluate(String(repeating: "quartz ", count: 3_000) + text).projectIDs.isEmpty)
}

@Test func localInferenceOrdersAndBoundsMatchingProjects() {
    let projects = (0..<4).map { _ in LocalProject(name: "Swift", description: "Compiler tests") }
    let stable = LocalTagger(projects: projects)
    #expect(stable.evaluate("Swift compiler tests").projectIDs == projects.prefix(3).map(\.id))
}

@Test func localInferenceDefaultsOffAndKeepsItsDataInsideTheEncryptedVault() throws {
    let previous = Data(#"{"sources":[],"records":[],"coverWhenInactive":true}"#.utf8)
    let decoded = try JSONDecoder().decode(VaultContents.self, from: previous)
    #expect(decoded.localInferenceEnabled != true)
    #expect(decoded.recordTags == nil)
    #expect(decoded.projects == nil)
    #expect(decoded.recordProjects == nil)
    #expect(decoded.inferenceEvents == nil)

    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let passphrase = "local inference test passphrase"
    var vault = Vault(folder: folder)
    var contents = try vault.create(passphrase: passphrase)
    #expect(contents.localInferenceEnabled != true)
    #expect(contents.recordTags == nil)

    let taggedID = "private-tagged-record-identifier"
    let untaggedID = "private-untagged-record-identifier"
    let project = LocalProject(name: "Private project name", description: "Private project description")
    let event = LocalInferenceEvent(recordID: taggedID, timestamp: Date(timeIntervalSince1970: 1000),
                                    inputTokens: 8, tags: ["Engineering"], projectNames: [project.name])
    contents.localInferenceEnabled = true
    contents.recordTags = [taggedID: ["Engineering"], untaggedID: []]
    contents.projects = [project]
    contents.recordProjects = [taggedID: [project.id]]
    contents.inferenceEvents = [event]
    try vault.save(contents)

    let contentsOnDisk = try String(contentsOf: vault.indexURL, encoding: .utf8)
    #expect(!contentsOnDisk.contains("localInferenceEnabled"))
    #expect(!contentsOnDisk.contains("recordTags"))
    #expect(!contentsOnDisk.contains(taggedID))
    #expect(!contentsOnDisk.contains(untaggedID))
    #expect(!contentsOnDisk.contains(project.name))
    #expect(!contentsOnDisk.contains(project.description))
    // The reader can access this property after unlock, but no serialized assignments are exposed.
    #expect(!contentsOnDisk.contains(#""recordProjects":"#))
    #expect(!contentsOnDisk.contains(project.id.uuidString))
    #expect(!contentsOnDisk.contains("inferenceEvents"))
    #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path) == ["index.html"])
    vault.lock()

    let restored = try vault.unlock(passphrase: passphrase)
    #expect(restored.localInferenceEnabled == true)
    #expect(restored.recordTags?[taggedID] == ["Engineering"])
    #expect(restored.recordTags?[untaggedID] == [])
    #expect(restored.projects == [project])
    #expect(restored.recordProjects?[taggedID] == [project.id])
    #expect(restored.inferenceEvents == [event])
}
