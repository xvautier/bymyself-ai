import BYMYSELFCore
import Foundation
import Testing

@Test func codexImportsMessagesOnceAcrossBothEventFormats() throws {
    let fixture = try ScanFixture()
    let source = fixture.source(.codex)
    let rollout = try fixture.write("codex/2026/rollout-example.jsonl", """
        {"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<environment_context>Workspace metadata</environment_context>"}]}}
        {"timestamp":"2026-11-26T18:14:01.104Z","type":"event_msg","payload":{"type":"user_message","message":"What is my context?"}}
        {"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"What is my context?"}]}}
        {"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"A dataset."}]}}
        {"type":"event_msg","payload":{"type":"agent_message","message":"A dataset."}}
        {"type":"response_item","payload":{"type":"function_call_output","output":"Skipped tool output"}}
        """)

    let first = try LocalScanner.scan(source)
    #expect(first.records.map(\.text) == ["What is my context?", "A dataset."])
    #expect(first.records.map(\.role) == ["user", "assistant"])
    #expect(first.records.first?.timestamp != nil)
    #expect(first.warnings.isEmpty)

    try FileManager.default.moveItem(at: rollout, to: fixture.root.appending(path: "codex/rollout-example.jsonl"))
    let moved = try LocalScanner.scan(source)
    #expect(moved.records.map(\.id) == first.records.map(\.id))
    #expect(moved.records.first?.relativePath == "rollout-example.jsonl")
}

@Test func claudeCodeImportsOnlyHumanAndAssistantText() throws {
    let fixture = try ScanFixture()
    try fixture.write("claudeCode/project/session.jsonl", """
        {"type":"user","uuid":"1","message":{"role":"user","content":"Question 1"}}
        {"type":"user","uuid":"2","isMeta":true,"message":{"role":"user","content":"System info"}}
        {"type":"user","uuid":"3","message":{"role":"user","content":[{"type":"tool_result","content":"Skipped output"}]}}
        {"type":"assistant","uuid":"4","message":{"role":"assistant","content":[{"type":"thinking","thinking":"Skipped thinking"},{"type":"text","text":"Answer 1"},{"type":"tool_use","input":"Skipped input"},{"type":"text","text":"Answer 2"}]}}
        """)
    let result = try LocalScanner.scan(fixture.source(.claudeCode))
    #expect(result.records.map(\.text) == ["Question 1", "Answer 1\n\nAnswer 2"])
    #expect(result.records.map(\.role) == ["user", "assistant"])
    #expect(result.warnings.isEmpty)
}

@Test func antigravityReadsTheLocalTranscriptAndDropsInternalSteps() throws {
    let fixture = try ScanFixture()
    try fixture.write("antigravity/session/.system_generated/logs/transcript.jsonl", """
        {"type":"USER_INPUT","source":"USER_EXPLICIT","status":"DONE","step_index":0,"content":"<USER_REQUEST>Prompt</USER_REQUEST><ADDITIONAL_METADATA>Skipped metadata</ADDITIONAL_METADATA>"}
        {"type":"RUN_COMMAND","source":"MODEL","status":"DONE","step_index":1,"content":"Skipped command output"}
        {"type":"PLANNER_RESPONSE","source":"MODEL","status":"DONE","step_index":2,"content":"Reply"}
        """)
    try fixture.write("antigravity/session/.system_generated/logs/transcript_full.jsonl", """
        {"type":"PLANNER_RESPONSE","source":"MODEL","status":"DONE","step_index":2,"content":"Duplicate full transcript"}
        """)
    let result = try LocalScanner.scan(fixture.source(.antigravity))
    #expect(result.records.map(\.text) == ["Prompt", "Reply"])
    #expect(result.records.map(\.role) == ["user", "assistant"])
    #expect(result.warnings.isEmpty)
}

@Test func genericScanRemainsInsideTheSelectedTree() throws {
    let fixture = try ScanFixture()
    try fixture.write("genericFolder/export.json", """
        {"messages":[{"role":"human","text":"Generic question"},{"role":"model","content":[{"type":"text","text":"Generic answer"}]},{"role":"system","text":"Skipped system instructions"}]}
        """)
    try fixture.write("genericFolder/notes.md", "# Notes")
    try fixture.write("genericFolder/.hidden/secret.txt", "Hidden")
    try fixture.write("genericFolder/.hidden.txt", "Hidden")
    try fixture.write("genericFolder/unsupported.html", "Unsupported")
    let external = try fixture.write("outside/external.txt", "External")
    let manager = FileManager.default
    try manager.createSymbolicLink(
        at: fixture.root.appending(path: "genericFolder/linked.txt"), withDestinationURL: external
    )
    try manager.createSymbolicLink(
        at: fixture.root.appending(path: "genericFolder/linked-folder"), withDestinationURL: external.deletingLastPathComponent()
    )
    let result = try LocalScanner.scan(fixture.source(.genericFolder))
    #expect(Set(result.records.map(\.text)) == ["Generic question", "Generic answer", "# Notes"])
    #expect(result.warnings.isEmpty)
}

@Test func rejectsKnownCloudStorageRoots() throws {
    let fixture = try ScanFixture()
    let transcript = try fixture.write("Library/CloudStorage/example/local.txt", "A downloaded file")
    let source = ScanSource(name: "Cloud source", path: transcript.deletingLastPathComponent().path, kind: .genericFolder)
    #expect(throws: ScanSourceError.nonLocalFolder) { try LocalScanner.scan(source) }
}

@Test func fullImportDetectsMixedLocalFormatsAndSkipsAgentMetadata() throws {
    let fixture = try ScanFixture()
    let source = fixture.source(.fullImport)
    try fixture.write("fullImport/exports/renamed.jsonl", """
        {"type":"event_msg","payload":{"type":"user_message","message":"Codex prompt"}}
        {"type":"response_item","payload":{"type":"message","role":"user","content":"Codex prompt"}}
        {"type":"response_item","role":"assistant","content":"Skipped misleading tool data","payload":{"type":"function_call_output","output":"Tool data"}}
        """)
    try fixture.write("fullImport/exports/claude.jsonl", """
        {"type":"user","isMeta":true,"message":{"role":"user","content":"Skipped Claude metadata"}}
        {"type":"assistant","uuid":"assistant-message","message":{"content":[{"type":"thinking","thinking":"Skipped reasoning"},{"type":"text","text":"Claude reply"}]}}
        {"type":"progress","message":{"role":"assistant","content":"Skipped Claude progress"}}
        """)
    try fixture.write("fullImport/exports/antigravity.jsonl", """
        {"type":"USER_INPUT","source":"USER_EXPLICIT","step_index":0,"content":"<USER_REQUEST>Antigravity prompt</USER_REQUEST><ADDITIONAL_METADATA>Skipped metadata</ADDITIONAL_METADATA>"}
        {"type":"RUN_COMMAND","step_index":1,"role":"assistant","content":"Skipped Antigravity tool"}
        """)
    try fixture.write("fullImport/exports/conversation.json", """
        {"messages":[{"type":"message","role":"human","text":"Exported prompt","step":2},{"role":"system","text":"Skipped system instructions"}]}
        """)
    try fixture.write("fullImport/notes.MD", "A local note")
    try fixture.write("fullImport/binary.txt", "\u{0}\u{1}Binary data with a text extension")
    try fixture.write("fullImport/ignore.pdf", "Unsupported file")

    let first = try LocalScanner.scan(source)
    #expect(Set(first.records.map(\.text)) == ["Codex prompt", "Claude reply", "Antigravity prompt", "Exported prompt", "A local note"])
    #expect(first.records.count == 5)
    #expect(first.warnings.count == 1)
    #expect(first.warnings.first?.contains("binary.txt") == true)
    let second = try LocalScanner.scan(source)
    #expect(Set(second.records.map(\.id)) == Set(first.records.map(\.id)))
}

@Test func fullImportOnlyVisitsKnownHiddenTranscriptFoldersAndSkipsExcludedVault() throws {
    let fixture = try ScanFixture()
    let source = fixture.source(.fullImport)
    let codex = try fixture.write("fullImport/.codex/sessions/rollout-a.jsonl", """
        {"type":"event_msg","payload":{"type":"user_message","message":"Hidden Codex session"}}
        """)
    try fixture.write("fullImport/.codex/auth.json", #"{"role":"user","text":"Skipped credential file"}"#)
    try fixture.write("fullImport/.claude/projects/project/session.jsonl", #"{"type":"assistant","message":{"content":"Hidden Claude session"}}"#)
    try fixture.write("fullImport/.claude/cache/session.jsonl", #"{"type":"assistant","message":{"content":"Skipped cache"}}"#)
    try fixture.write("fullImport/.gemini/antigravity/brain/step/.system_generated/logs/transcript.jsonl", #"{"type":"PLANNER_RESPONSE","content":"Hidden Antigravity session"}"#)
    try fixture.write("fullImport/.gemini/antigravity/brain/step/.system_generated/logs/transcript_full.jsonl", #"{"type":"PLANNER_RESPONSE","content":"Skipped complete step log"}"#)
    try fixture.write("fullImport/.hidden/also-hidden.txt", "Skipped hidden folder")
    let excluded = try fixture.write("fullImport/BYMYSELF.ai/local.txt", "Skipped current vault")
    try fixture.write("fullImport/BYMYSELF.ai-notes/local.txt", "Visible sibling")
    let external = try fixture.write("outside/linked.txt", "Skipped linked file")
    try FileManager.default.createSymbolicLink(
        at: fixture.root.appending(path: "fullImport/linked.txt"), withDestinationURL: external
    )

    let first = try LocalScanner.scan(source, excludingFolder: excluded.deletingLastPathComponent())
    #expect(Set(first.records.map(\.text)) == ["Hidden Codex session", "Hidden Claude session", "Hidden Antigravity session", "Visible sibling"])

    let archive = fixture.root.appending(path: "fullImport/.codex/archived_sessions", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: archive, withIntermediateDirectories: true)
    try FileManager.default.moveItem(at: codex, to: archive.appending(path: "rollout-a.jsonl"))
    let second = try LocalScanner.scan(source, excludingFolder: excluded.deletingLastPathComponent())
    #expect(Set(second.records.map(\.id)) == Set(first.records.map(\.id)))
}

@Test func fullImportUsesALegacyCompatibleStoredSourceKind() throws {
    let fixture = try ScanFixture()
    let source = fixture.source(.fullImport)
    let encoded = try JSONEncoder().encode(source)
    var stored = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    #expect(stored["kind"] as? String == "genericFolder")
    #expect(stored["fullImport"] as? Bool == true)
    #expect(try JSONDecoder().decode(ScanSource.self, from: encoded) == source)

    stored.removeValue(forKey: "fullImport")
    let oldEncoding = try JSONSerialization.data(withJSONObject: stored)
    let oldSource = try JSONDecoder().decode(ScanSource.self, from: oldEncoding)
    #expect(oldSource.kind == .genericFolder)
    #expect(oldSource.id == source.id)
}

private final class ScanFixture {
    let root: URL

    init() throws {
        root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    deinit { try? FileManager.default.removeItem(at: root) }

    func source(_ kind: SourceKind) -> ScanSource {
        ScanSource(name: "Fixture", path: root.appending(path: kind.rawValue).path, kind: kind)
    }

    @discardableResult
    func write(_ path: String, _ text: String) throws -> URL {
        let file = root.appending(path: path)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try text.write(to: file, atomically: true, encoding: .utf8)
        return file
    }
}
