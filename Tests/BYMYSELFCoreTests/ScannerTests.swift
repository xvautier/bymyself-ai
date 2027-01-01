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

@Test func automaticallyDiscoveredCodexArchivesKeepRecordIdentity() throws {
    let fixture = try ScanFixture()
    let active = try fixture.write(
        ".codex/sessions/2026/11/29/rollout-example.jsonl",
        #"{"type":"event_msg","payload":{"type":"user_message","message":"Found active Codex chat"}}"#
    )
    let archived = try fixture.write(
        ".codex/archived_sessions/rollout-other.jsonl",
        #"{"type":"event_msg","payload":{"type":"agent_message","message":"Found archived Codex chat"}}"#
    )
    try fixture.write(".codex/rollout-private.jsonl", #"{"type":"event_msg","payload":{"type":"user_message","message":"Private"}}"#)

    let sources = try LocalScanner.discover(.codex, home: fixture.root, environment: [:])
    let source = try #require(sources.first)
    #expect(sources.count == 1)
    #expect(source.isAutomatic && source.bookmark == nil)
    #expect(source.path.hasSuffix("/.codex/sessions"))
    #expect(source.additionalPaths.count == 1)
    #expect(source.additionalPaths.first?.hasSuffix("/.codex/archived_sessions") == true)
    let first = try LocalScanner.scan(source)
    #expect(Set(first.records.map(\.text)) == ["Found active Codex chat", "Found archived Codex chat"])

    try FileManager.default.moveItem(
        at: active, to: archived.deletingLastPathComponent().appending(path: active.lastPathComponent)
    )
    let moved = try LocalScanner.scan(source)
    #expect(Set(moved.records.map(\.id)) == Set(first.records.map(\.id)))
    #expect(moved.records.allSatisfy { $0.relativePath.hasPrefix("archived_sessions/") })
}

@Test func automaticDiscoveryUsesConfiguredRootsAndIgnoresSymlinks() throws {
    let fixture = try ScanFixture()
    #expect(try LocalScanner.discover(.claudeCode, home: fixture.root, environment: [:]).isEmpty)
    let claudeHome = fixture.root.appending(path: "custom-claude")
    try fixture.write(
        "custom-claude/projects/project/session.jsonl", #"{"type":"user","message":{"content":"Claude chat"}}"#
    )
    try fixture.write(
        "custom-claude/projects/project/session/subagents/agent.jsonl",
        #"{"type":"assistant","message":{"content":"Internal Claude agent"}}"#
    )
    try FileManager.default.createSymbolicLink(
        at: fixture.root.appending(path: ".claude"), withDestinationURL: claudeHome
    )
    #expect(try LocalScanner.discover(.claudeCode, home: fixture.root, environment: [:]).isEmpty)
    let result = try LocalScanner.discover(
        .claudeCode, home: fixture.root, environment: ["CLAUDE_CONFIG_DIR": claudeHome.path]
    )
    let claude = try #require(result.first)
    #expect(try LocalScanner.scan(claude).records.map(\.text) == ["Claude chat"])

    try fixture.write(
        ".gemini/antigravity-ide/brain/session/.system_generated/logs/transcript.jsonl",
        #"{"type":"USER_INPUT","source":"USER_EXPLICIT","content":"Antigravity chat"}"#
    )
    let antigravity = try #require(LocalScanner.discover(.antigravity, home: fixture.root, environment: [:]).first)
    #expect(try LocalScanner.scan(antigravity).records.map(\.text) == ["Antigravity chat"])
}

@Test func automaticGeminiImportsTheCurrentConversationWithoutToolData() throws {
    let fixture = try ScanFixture()
    try fixture.write(".gemini/tmp/project/chats/session-migrated.json", """
        {"sessionId":"session","projectHash":"project","messages":[{"id":"stale","type":"user","content":"Stale legacy copy"}]}
        """)
    try fixture.write(".gemini/tmp/project/chats/session-migrated.jsonl", """
        {"sessionId":"session","projectHash":"project"}
        {"id":"prompt","type":"user","content":[{"text":"<session_context>Private context</session_context>"},{"text":"Gemini prompt"}]}
        {"id":"revised","type":"gemini","content":{"text":"Draft answer"}}
        {"id":"rewound","type":"user","content":"Discarded branch"}
        {"id":"subsequent","type":"gemini","content":"Discarded response"}
        {"$rewindTo":"rewound"}
        {"$patch":{"id":"revised","content":[{"text":"Revised answer"},{"thought":true,"text":"Private reasoning"}]}}
        {"id":"tool","type":"user","content":[{"functionResponse":{"response":{"result":"Private tool data"}}}]}
        {"id":"user-display","type":"user","content":"Expanded attachment content","displayContent":"Display prompt"}
        """)
    try fixture.write(".gemini/tmp/project/chats/session-legacy.json", """
        {"sessionId":"legacy","projectHash":"project","messages":[{"id":"legacy","type":"gemini","content":"Legacy Gemini answer"}]}
        """)
    try fixture.write(".gemini/tmp/project/tool-outputs/session-ignored.json", """
        {"messages":[{"type":"user","content":"Private tool output"}]}
        """)
    let gemini = try #require(LocalScanner.discover(.geminiCLI, home: fixture.root, environment: [:]).first)
    let result = try LocalScanner.scan(gemini)
    #expect(Set(result.records.map(\.text)) == ["Gemini prompt", "Revised answer", "Display prompt", "Legacy Gemini answer"])
    #expect(result.warnings.isEmpty)
}

@Test func automaticCopilotReadsOnlyRootChatMessagesFromEventFiles() throws {
    let fixture = try ScanFixture()
    try fixture.write(".copilot/session-state/session/events.jsonl", """
        {"type":"user.message","id":"user","data":{"content":"Copilot prompt","attachments":["Local attachment"]}}
        {"type":"assistant.message_delta","data":{"deltaContent":"Streaming duplicate"}}
        {"type":"assistant.message","id":"assistant","timestamp":"2026-11-29T20:00:00Z","data":{"content":"Copilot answer"}}
        {"type":"assistant.message","agentId":"agent","data":{"content":"Internal subagent answer"}}
        {"type":"tool.execution_complete","data":{"content":"Internal tool output"}}
        """)
    try fixture.write(".copilot/session-state/session/attachments/events.jsonl", """
        {"type":"user.message","data":{"content":"Unrelated attachment file"}}
        """)
    let copilot = try #require(LocalScanner.discover(.githubCopilotCLI, home: fixture.root, environment: [:]).first)
    let result = try LocalScanner.scan(copilot)
    #expect(result.records.map(\.text) == ["Copilot prompt", "Copilot answer"])
    #expect(result.records.last?.timestamp != nil)
    let encoded = try JSONEncoder().encode(copilot)
    let stored = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    #expect(stored["kind"] as? String == "genericFolder")
    #expect(stored["transcriptKind"] as? String == "githubCopilotCLI")
    #expect(try JSONDecoder().decode(ScanSource.self, from: encoded) == copilot)
}

@Test func contextFolderSuggestionsRequireExistingLocalDirectories() throws {
    let fixture = try ScanFixture()
    let file = try fixture.write("Documents/example.txt", "Private context")
    try FileManager.default.createSymbolicLink(
        at: fixture.root.appending(path: "Desktop"), withDestinationURL: file.deletingLastPathComponent()
    )
    try fixture.write("Downloads/download.txt", "Unrelated file")
    let local = try LocalScanner.suggestedContextFolders(home: fixture.root)
    #expect(local.map(\.id) == ["documents"])
    #expect(local.map(\.title) == ["Documents"])
    #expect(local.first?.url.path.hasSuffix("/Documents") == true)

    let cloudHome = fixture.root.appending(path: "Library/CloudStorage/Provider")
    try fixture.write("Library/CloudStorage/Provider/Documents/example.txt", "Cloud context")
    #expect(try LocalScanner.suggestedContextFolders(home: cloudHome).isEmpty)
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

@Test func mixedClaudeRowsKeepNestedMessagesButNeverBorrowToolOrProgressRoles() throws {
    let fixture = try ScanFixture()
    let rows = """
    {"type":"progress","cwd":"/private/ignored/tracker","message":{"role":"user","content":"Not a decision"}}
    {"type":"system","message":{"role":"assistant","content":"Not a report"}}
    {"type":"summary","message":{"role":"user","content":"Generated summary"}}
    {"isMeta":true,"message":{"role":"user","content":"Internal details"}}
    {"type":"user","message":{"role":"tool","content":"Nested tool output"}}
    {"type":"assistant","message":{"type":"thinking","content":"Internal text"}}
    {"type":"user","uuid":"u","cwd":"/fixture/Acacia","message":{"content":"First request"}}
    {"type":"message","message":{"role":"assistant","content":"Forwarded reply"}}
    {"type":"forwarded","message":{"type":"user","text":"Second request"}}
    {"role":"assistant","message":{"message":{"content":"Nested reply"}}}
    {"type":"assistant","message":{"role":"user","content":"Quoted user words"}}
    {"type":"message","role":"user","step":4,"text":"Last request"}
    """
    for kind in [SourceKind.claudeCode, .fullImport, .genericFolder] {
        try fixture.write(kind.rawValue + "/project/session.jsonl", rows)
        let source = fixture.source(kind)
        let first = try LocalScanner.scan(source)
        #expect(first.records.map(\.text) == ["First request", "Forwarded reply", "Second request", "Nested reply",
                                             "Quoted user words", "Last request"])
        #expect(first.records.map(\.role) == ["user", "assistant", "user", "assistant", "assistant", "user"])
        #expect(first.records.allSatisfy { $0.projectHint == "Acacia" })
        #expect(try LocalScanner.scan(source).records.map(\.id) == first.records.map(\.id))
    }
}

@Test func ambiguousWorkspaceDoesNotRetagTheThreadOrRenumberItsMessages() throws {
    let fixture = try ScanFixture()
    let source = fixture.source(.codex)
    let file = try fixture.write("codex/rollout-workspaces.jsonl", """
    {"type":"session_meta","payload":{"cwd":"/workspace/Alpha/service"}}
    {"type":"event_msg","payload":{"type":"user_message","message":"Continue."}}
    {"type":"response_item","payload":{"type":"message","role":"user","content":"Continue."}}
    {"type":"event_msg","payload":{"type":"agent_message","message":"Which release?"}}
    {"type":"response_item","payload":{"type":"message","role":"user","content":"Continue."}}
    {"type":"turn_context","payload":{"cwd":"/workspace/Alpha/service/"}}
    """)
    let initial = try LocalScanner.scan(source)
    #expect(initial.records.map(\.text) == ["Continue.", "Which release?", "Continue."])
    #expect(initial.records.allSatisfy { $0.projectHint == "service" })
    let update = try String(contentsOf: file, encoding: .utf8) + "\n" + """
    {"type":"turn_context","payload":{"cwd":"/workspace/Beta/service"}}
    {"type":"event_msg","payload":{"type":"user_message","message":"Check the index."}}
    """
    try update.write(to: file, atomically: true, encoding: .utf8)
    let next = try LocalScanner.scan(source)
    #expect(next.records.count == 4)
    #expect(next.records.prefix(3).map(\.id) == initial.records.map(\.id))
    #expect(next.records.allSatisfy { $0.projectHint == nil })
}

@Test func fullImportReplaysRenamedGeminiLogsAndKeepsVisibleAlternateFormats() throws {
    let fixture = try ScanFixture()
    try fixture.write("fullImport/renamed.jsonl", """
    {"sessionId":"example","projectHash":"garden"}
    {"id":"first","type":"user","content":[{"text":"Prompt"}]}
    {"type":"gemini","content":{"text":"No id response"}}
    {"id":"draft","type":"gemini","content":"Draft"}
    {"$patch":{"updates":[{"id":"draft","content":[{"thought":true,"text":"Internal"},{"text":"Revised answer"}]}]}}
    {"id":"temp","type":"user","content":"Removed question"}
    {"$rewindTo":"temp"}
    {"role":"assistant","text":"Final reply"}
    """)
    let result = try LocalScanner.scan(fixture.source(.fullImport))
    #expect(result.records.map(\.text) == ["Prompt", "No id response", "Revised answer", "Final reply"])
    #expect(result.records.map(\.role) == ["user", "assistant", "assistant", "assistant"])
}

@Test func codexKeepsDelayedRepeatsAndDeduplicatesAdjacentPairsInEitherOrder() throws {
    let fixture = try ScanFixture()
    try fixture.write("codex/rollout-same-words.jsonl", """
    {"type":"event_msg","timestamp":"2026-05-01T03:00:00Z","payload":{"type":"user_message","message":"Continue."}}
    {"type":"response_item","timestamp":"2026-05-01T06:00:00Z","payload":{"type":"message","role":"user","content":"Continue."}}
    {"type":"event_msg","timestamp":"2026-05-01T06:00:01Z","payload":{"type":"user_message","message":"Continue."}}
    {"type":"event_msg","timestamp":"2026-05-01T06:00:04Z","payload":{"type":"user_message","message":"More details."}}
    {"type":"response_item","timestamp":"2026-05-01T06:00:04.002Z","payload":{"type":"message","role":"user","content":"More details."}}
    """)
    let source = fixture.source(.codex)
    let scan = try LocalScanner.scan(source)
    #expect(scan.records.map(\.text) == ["Continue.", "Continue.", "More details."])
    #expect(try LocalScanner.scan(source).records.map(\.id) == scan.records.map(\.id))
}

@Test func geminiRepeatedSessionFieldsKeepTheAuthorAndIgnoreTools() throws {
    let fixture = try ScanFixture()
    try fixture.write("fullImport/gemini.jsonl", """
    {"sessionId":"run","projectHash":"demo","type":"user","id":"a","content":"Question"}
    {"sessionId":"run","projectHash":"demo","type":"gemini","id":"b","content":[{"type":"tool_result","text":"Hidden"},{"text":"Answer"}]}
    {"type":"message","message":{"role":"user","content":"Follow-up"}}
    """)
    let scan = try LocalScanner.scan(fixture.source(.fullImport))
    #expect(scan.records.map(\.text) == ["Question", "Answer", "Follow-up"])
    #expect(scan.records.map(\.role) == ["user", "assistant", "user"])
}
