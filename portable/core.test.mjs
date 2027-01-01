import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import test from "node:test";

const file = name => new URL(name, import.meta.url);
const builtReader = spawnSync("python3", ["-c", "import runpy;print(runpy.run_path('build.py')['reader_document'](),end='')"],
  { cwd: fileURLToPath(file(".")), encoding: "utf8" });
assert.equal(builtReader.status, 0, builtReader.stderr);
const reader = builtReader.stdout;
const core = vm.runInNewContext(
  readFileSync(file("core.js"), "utf8") + "\nvaultCore;",
  { TextEncoder, TextDecoder, Uint8Array, crypto: webcrypto, atob, btoa },
);
const corpus = readFileSync(file("../Sources/BYMYSELFCore/Resources/LocalTagger.json")).toString("base64");
const membership = readFileSync(file("../Sources/BYMYSELFCore/Resources/ProjectMembership.js"), "utf8");
const inference = vm.runInNewContext(
  membership + "\n" + readFileSync(file("../Sources/BYMYSELFCore/Resources/ProjectNarrative.js"), "utf8") + "\n" +
  readFileSync(file("inference.js"), "utf8").replace("{{TAGGER_MODEL}}", corpus) + "\nlocalInference;",
  { TextEncoder, vaultCore: core, crypto: webcrypto, btoa },
);
const searchEngine = vm.runInNewContext(
  readFileSync(file("../Sources/BYMYSELFCore/Resources/DatasetSearch.js"), "utf8")+"\nDatasetSearch;");
const normalized = value => JSON.parse(JSON.stringify(value));
const lines = (...records) => records.map(record => JSON.stringify(record)).join("\n");
const passphrase = "example données 🔐";
const sourceID = "3bd31578-a5b3-4c6a-91a0-97b92e3e705a";

test("encrypts the native v1 vault layout and rejects wrong passwords and tampering", async () => {
  const { key, salt, data } = await core.newVault(passphrase);
  assert.equal(data.localInferenceEnabled, undefined);
  data.localInferenceEnabled = true;
  data.recordTags = { fixture: ["Engineering"] };
  data.projects = [{ id: sourceID, name: "Project fixture", description: "Offline project description" }];
  data.recordProjects = { fixture: [sourceID] };
  data.projectEvidenceOverrides = { [sourceID]: { [sourceID + ":path:sample.txt"]: false } };
  data.inferenceEvents = [{
    id: "02ad77a0-231b-420d-9f3e-b2522106c34b", recordID: "fixture", timestamp: 1700000000125,
    inputTokens: 3, tags: ["Engineering"], projectNames: ["Project fixture"],
  }];
  data.donationHiddenUntil = 1_730_000_000_125;
  data.sources.push({ id: sourceID, name: "Fixture", path: "Selected files", kind: "genericFolder" });
  data.sources.push({
    id: "7a404a88-0579-478d-a897-04cbb8023d43",
    name: "Full Import", path: "/local/example", kind: "genericFolder", fullImport: true, bookmark: "ZmFrZQ==",
  });
  data.sources.push({
    id: "11bbc072-76a3-45b8-b21f-011fdeabdb33", name: "Gemini CLI", path: "/local/.gemini/tmp",
    kind: "genericFolder", transcriptKind: "geminiCLI", isAutomatic: true, additionalPaths: ["/other/.gemini/tmp"],
  });
  data.historyFingerprints = ["a".repeat(64)];
  data.records.push({ id: "fixture", sourceID, sourceName: "Fixture", relativePath: "sample.txt", role: "transcript",
    text: '<img src="https://example.invalid/private">', timestamp: 1700000000125 });
  const document = await core.sealVault(data, key, salt, reader);
  assert.ok(!document.includes(data.records[0].text));
  assert.ok(!document.includes(passphrase));
  assert.ok(document.includes("bymyself.ai · Your Professional Dataset"));
  const copy = await core.openVault(document, passphrase);
  assert.deepEqual(normalized(copy.data), normalized(data));
  await assert.rejects(core.openVault(document, "a definitely wrong passphrase"), /passphrase is incorrect/);
  const tampered = document.replace(/("box":")([a-zA-Z0-9+/])/, (_, prefix, value) => prefix + (value === "A" ? "B" : "A"));
  await assert.rejects(core.openVault(tampered, passphrase), /passphrase is incorrect/);
  const resaved = await core.sealVault(copy.data, copy.key, copy.salt, reader);
  assert.notEqual(resaved, document);
  assert.deepEqual(normalized((await core.openVault(resaved, passphrase)).data), normalized(data));
});

const backupTool = fileURLToPath(file("../scripts/vault-backup"));
const backupPlatforms = { skip: !["linux", "darwin"].includes(process.platform) };
const runBackup = (action, input, output) => spawnSync(backupTool, [action, input, output], { encoding: "utf8" });

test("owner backup restores the full encrypted vault into the checkout's reader", backupPlatforms, async () => {
  const dir = mkdtempSync(join(tmpdir(), "bymyself-owner-backup-"));
  try {
    const html = join(dir, "owner.html"), backup = join(dir, "backup.json"), restored = join(dir, "restored.html");
    const { key, salt, data } = await core.newVault(passphrase);
    data.shareCorrespondences = [{ id: sourceID, title: "Private mapping",
      entries: [{ alias: "[term 1]", original: "Synthetic internal project" }] }];
    const document = await core.sealVault(data, key, salt, reader);
    const open = '<template id="vault-payload">', close = "</template>";
    const originalBox = JSON.parse(document.split(open)[1].split(close)[0]);
    // Export even if the old reader has additional markup. Only its ciphertext survives.
    writeFileSync(html, document.replace("</head>", "<!-- previous reader metadata --></head>"));
    const previous = readFileSync(html);
    const first = runBackup("extract", html, backup);
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(JSON.parse(readFileSync(backup, "utf8")), originalBox);
    assert.equal(statSync(backup).mode & 0o777, 0o600);
    const second = runBackup("restore", backup, restored);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(statSync(restored).mode & 0o777, 0o600);
    const rebuilt = readFileSync(restored, "utf8");
    assert.equal(rebuilt, reader.replace(open + close, open + readFileSync(backup, "utf8").trim() + close));
    assert.deepEqual(readFileSync(html), previous);
    assert.deepEqual(normalized((await core.openVault(rebuilt, passphrase)).data), normalized(data));
    await assert.rejects(core.openVault(rebuilt, "incorrect passphrase"), /passphrase is incorrect/);
    const changed = { ...originalBox, box: (originalBox.box[0] === "A" ? "B" : "A") + originalBox.box.slice(1) };
    writeFileSync(backup, JSON.stringify(changed));
    const modified = join(dir, "modified.html");
    assert.equal(runBackup("restore", backup, modified).status, 0);
    await assert.rejects(core.openVault(readFileSync(modified, "utf8"), passphrase), /passphrase is incorrect/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("owner backup rejects ambiguous envelopes, nonregular inputs and existing outputs", backupPlatforms, () => {
  const dir = mkdtempSync(join(tmpdir(), "bymyself-owner-backup-validation-"));
  try {
    const source = join(dir, "input"), output = join(dir, "output"), link = join(dir, "link");
    const fields = { version: 1, salt: Buffer.alloc(16).toString("base64"), box: Buffer.alloc(28).toString("base64") };
    const regular = JSON.stringify(fields);
    for (const invalid of [regular + "extra", regular.replace('"version":1', '"version":1,"version":1'),
      ...[{ ...fields, version: true }, { ...fields, version: 2 }, { ...fields, salt: "AA==" },
        { ...fields, box: "AA==" }, { ...fields, box: "not base64" }, { ...fields, box: {} },
        { ...fields, box: "<p>text</p>" }, { ...fields, unknown: 0 },
        { ...fields, salt: "AAAAAAAAAAAAAAAAAAAAAB==" }].map(item => JSON.stringify(item))]) {
      writeFileSync(source, invalid);
      assert.notEqual(runBackup("restore", source, output).status, 0);
      assert.equal(existsSync(output), false);
    }
    writeFileSync(source, '<template id="vault-payload">' + regular + '</template><template id="vault-payload"></template>');
    assert.notEqual(runBackup("extract", source, output).status, 0);
    assert.notEqual(runBackup("restore", dir, output).status, 0);
    const fifo = join(dir, "pipe");
    assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
    assert.notEqual(runBackup("restore", fifo, output).status, 0);
    writeFileSync(source, regular);
    symlinkSync(source, link);
    assert.notEqual(runBackup("restore", link, output).status, 0);
    assert.notEqual(runBackup("restore", source, link).status, 0);
    writeFileSync(output, "keep this file");
    assert.notEqual(runBackup("restore", source, output).status, 0);
    assert.equal(readFileSync(output, "utf8"), "keep this file");
    assert.equal(readFileSync(source, "utf8"), regular);
    truncateSync(source, 96 * 1024 * 1024 + 1);
    assert.notEqual(runBackup("restore", source, join(dir, "absent")).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the built-in classifier reads requests past long wrapper prefixes and checks historical input", async () => {
  const requests = [
    ["Reconcile our monthly budget. Categorize every invoice and payroll expense.","Finance"],
    ["Add a nightly backup script and document support procedures.","Operations"],
    ["Schedule the project milestones and release deadlines.","Planning"],
    ["Refactor the TypeScript service and run the failing unit tests.","Engineering"],
    ["Analyze the SQL dataset and estimate sample variance.","Data"],
    ["Design a responsive interface with accessible navigation and layout.","Design"],
  ];
  const prefix = "The following is the Codex agent history added since your last approval assessment.\r\n" +
    ">>> ROOT CONVERSATION START\r\nassistant: " + "Debug the Swift compiler and fix failing unit tests. ".repeat(300);
  for (const [request,topic] of requests) {
    const text = prefix + "\r\nuser: " + request + "\r\n<<< ROOT CONVERSATION END\r\nuser: Another topic.";
    const result = inference.evaluate(text);
    assert.equal(result.cleaned,true);
    assert.deepEqual(normalized(result.tags),[topic]);
    assert.equal(result.inputTokens,inference.evaluate(request).inputTokens);
    const event = {recordID:"fixture",...await inference.inputEvidence(text,true)};
    assert.equal(event.inputFingerprint,createHash("sha256").update(request).digest("base64"));
    assert.equal(await inference.verifiedExcerpt({id:event.recordID,text},event), request);
    assert.equal(await inference.verifiedExcerpt({id:event.recordID,text:text.replace(request,"Changed.")},event), null);
    assert.ok(!JSON.stringify(event).includes(request));
    const old = {recordID:event.recordID,inputFingerprint:createHash("sha256").update(Buffer.from(text).subarray(0,12288)).digest("base64")};
    assert.match(await inference.verifiedExcerpt({id:event.recordID,text},old),/^The following/);
    assert.equal(await inference.verifiedExcerpt({id:event.recordID,text},{...old,engine:"qwen"}),null);
  }
});

test("the same bundled classifier tags local topics and builds a bounded graph snapshot", () => {
  assert.deepEqual(normalized(inference.tagsFor("Refactor the SWIFT function and rerun the failing unit tests for this bug.")), ["Engineering"]);
  assert.deepEqual(normalized(inference.tagsFor("SQL query sample variance and build a responsive layout with accessible navigation.")), ["Design", "Data"]);
  assert.deepEqual(normalized(inference.tagsFor("An unrelated violet finch sat on the alpine branch.")), []);
  assert.deepEqual(normalized(inference.tagsFor("quartz ".repeat(3000) + "Swift compiler regression and failing tests.")), []);
  const records = Array.from({ length: 241 }, (_, index) => ({
    id: String(index), text: "record ".repeat(200), sourceName: "Fixture", role: "user",
  }));
  const snapshot = inference.snapshot(records, { "1": ["Data"], "240": ["Engineering"] }, 1, false);
  assert.equal(snapshot.taggedRecords, 2);
  assert.equal(snapshot.pageStart, 241);
  assert.equal(snapshot.records.length, 1);
  assert.equal(snapshot.records[0].text.length, 560);
  assert.deepEqual(normalized(snapshot.records[0].tags), ["Engineering"]);
});

test("project matching counts processed occurrences and keeps projects visible in the local map", () => {
  const projects = [{ id: sourceID, name: "Lunar Telescope", description: "Lunar telescope observing sessions" }];
  const vectors = inference.projectVectors(projects);
  const evaluation = inference.evaluate("lunar telescope lunar and", vectors);
  assert.equal(evaluation.inputTokens, 3);
  assert.deepEqual(normalized(evaluation.projectIDs), [sourceID]);
  assert.deepEqual(normalized(inference.evaluate("spice bread oven", vectors).projectIDs), []);
  const records = [{ id: "fixture", text: "lunar telescope", sourceName: "Fixture", role: "user" }];
  const map = inference.snapshot(records, {}, 0, false, projects, { fixture: [sourceID] });
  assert.deepEqual(normalized(map.labels), [{ name: "Project: Lunar Telescope", count: 1 }]);
  assert.deepEqual(normalized(map.records[0].tags), ["Project: Lunar Telescope"]);
});

test("map conversation pages keep complete messages from the selected source and file", () => {
  const records = Array.from({ length: 32 }, (_, index) => ({
    sourceID, sourceName: "Fixture", relativePath: "folder/thread.jsonl",
    role: "user", text: index === 30 ? "文".repeat(100_000) : "Message " + index,
    id: String(index), timestamp: 1610000000123,
  }));
  records.splice(1, 0, { ...records[0], sourceID: "other-source", text: "Other source" },
    { ...records[0], relativePath: "folder/other.jsonl", text: "Other file" });
  const first = normalized(inference.conversation(records, records[0], 0));
  assert.equal(first.title, "thread.jsonl");
  assert.equal(first.totalPages, 3);
  assert.equal(first.totalMessages, 32);
  assert.equal(first.messages.length, 30);
  assert.deepEqual(first.messages[1], { role: "user", text: "Message 1" });
  const oversized = normalized(inference.conversation(records, records[0], 1));
  assert.equal(oversized.messages.length, 1);
  assert.equal(oversized.messages[0].text, "文".repeat(100_000));
  const final = normalized(inference.conversation(records, records[0], 2));
  assert.deepEqual(final.messages, [{ role: "user", text: "Message 31" }]);
  const selected = normalized(inference.conversation(records, records.at(-1), null));
  assert.equal(selected.page, 2);
  assert.equal(selected.selectedIndex, 0);
  assert.equal(inference.conversation(records, records.at(-1), 0).selectedIndex, -1);
  assert.match(inference.conversation(records, records[0], 3).error, /unavailable/);
});

test("project evidence spans map pages and manual decisions follow a conversation across retagging", () => {
  const otherSource = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const project = { id: otherSource.toUpperCase(), name: "Lunar Telescope", description: "Lunar telescope observing" };
  const otherProject = { ...project, id: sourceID, name: "Independent project" };
  const record = (index, changes = {}) => ({
    id: String(index), sourceID, sourceName: "Synthetic archive", relativePath: "private/thread-" + index + ".jsonl",
    role: "user", text: "Unrelated conversation " + index, ...changes,
  });
  const records = Array.from({ length: 260 }, (_, index) => record(index));
  records[1] = record(1, { relativePath: records[0].relativePath, role: "assistant", text: "A résumé on the lunar telescope" });
  records[3] = record(3, { sourceID: otherSource, relativePath: records[0].relativePath });
  records[4] = record(4, { relativePath: "" });
  records[5] = record(5, { relativePath: "" });
  const assigned = [1, ...Array.from({ length: 13 }, (_, index) => 241 + index)];
  for (const index of assigned.slice(1)) records[index].text = "Lunar telescope observing";
  let data = {
    projects: [project, otherProject], records,
    recordProjects: Object.fromEntries(assigned.map(index => [String(index), [otherSource, sourceID]])),
  };
  const evidence = (page = 0, mode = "matched", query = "") => inference.projectEvidence(data, project, page, mode, query);
  const first = evidence().rows[0];
  assert.equal(evidence().totalMatches, 14);
  assert.equal(evidence().totalConversations, 259);
  assert.equal(evidence().rows.length, 12);
  assert.equal(evidence(1).rows[1].recordIndex, 253);
  assert.equal(first.title, "thread-0.jsonl");
  assert.equal(first.messageCount, 2);
  assert.deepEqual(normalized(first.reasons), ["lunar", "telescope"]);
  assert.ok(first.score > 0);
  assert.equal(evidence(0, "all", "resume").rows[0].recordIndex, 0);
  assert.equal(inference.conversation(records, records[4], 0).totalMessages, 1);
  assert.deepEqual(normalized(inference.snapshot(records, {}, 0, false, data.projects, data.recordProjects)
    .records[0].tags), ["Project: Lunar Telescope", "Project: Independent project"]);

  data = inference.withEvidenceDecision(data, project, records[1], "exclude");
  assert.equal(evidence().totalMatches, 13);
  const excluded = evidence(0, "all", "resume").rows[0];
  assert.equal(excluded.origin, "excluded");
  assert.equal(excluded.matched, false);
  assert.equal(evidence(0, "all", "thread-0.jsonl").rows[1].origin, "unmatched");
  data = inference.withEvidenceDecision(data, project, records[4], "include");
  assert.equal(evidence().rows[0].origin, "included");
  assert.equal(evidence().rows[0].recordIndex, 4);
  assert.equal(evidence(0, "all", "conversation 5").rows[0].origin, "unmatched");

  data = { ...data, projects: [{ ...project, description: "New wording" }, otherProject], recordProjects: {} };
  assert.equal(evidence().totalMatches, 1);
  data = { ...data, recordProjects: { "0": [project.id, otherProject.id] } };
  const map = () => inference.snapshot(records, {}, 0, false, data.projects, data.recordProjects, data.projectEvidenceOverrides);
  assert.deepEqual(normalized(map().records[0].tags), ["Project: Independent project"]);
  assert.deepEqual(normalized(map().records[4].tags), ["Project: Lunar Telescope"]);
  data = inference.withEvidenceDecision(data, project, records[0], "automatic");
  assert.equal(evidence().totalMatches, 2);
  data = inference.withEvidenceDecision(data, project, records[0], "exclude");
  data = inference.withEvidenceDecision(data, project, records[4], "automatic");
  assert.equal(map().labels.find(label => label.name === "Project: Lunar Telescope").count, 0);
});

test("imports the selected conversation text and skips metadata and tools", () => {
  const codex = core.parseFile(lines(
    { type: "response_item", payload: { type: "message", role: "user", content: "<environment_context>machine</environment_context>" } },
    { type: "event_msg", payload: { type: "user_message", message: "Question" } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Question" }] } },
    { type: "response_item", payload: { type: "message", role: "assistant", content: "Answer" } },
  ) + "\nnot JSON", "codex", ".jsonl");
  assert.equal(codex.invalid, 1);
  assert.deepEqual(Array.from(codex.messages, message => message.text), ["Question", "Answer"]);
  const claude = core.parseFile(lines(
    { type: "user", isMeta: true, message: { content: "hidden data" } },
    { type: "user", message: { content: [{ type: "tool_result", content: "hidden data" }] } },
    { type: "assistant", message: { content: [{ type: "text", text: "Answer" }, { type: "thinking", text: "thought" }] } },
  ), "claudeCode", ".jsonl");
  assert.deepEqual(Array.from(claude.messages, message => message.text), ["Answer"]);
  const antigravity = core.parseFile(lines(
    { type: "USER_INPUT", source: "OTHER", content: "hidden data" },
    { type: "USER_INPUT", source: "USER_EXPLICIT", content: "<USER_REQUEST>Hello</USER_REQUEST><ADDITIONAL_METADATA>hidden</ADDITIONAL_METADATA>" },
    { type: "PLANNER_RESPONSE", status: "CLEARED", content: "hidden data" },
    { type: "PLANNER_RESPONSE", status: "DONE", content: "Answer" },
  ), "antigravity", ".jsonl");
  assert.deepEqual(Array.from(antigravity.messages, message => message.text), ["Hello", "Answer"]);
  const generic = core.parseFile(JSON.stringify({ messages: [
    { role: "system", content: "hidden data" }, { role: "human", content: "Question" },
    { role: "model", content: "Answer" },
  ] }), "genericFolder", ".json");
  assert.deepEqual(Array.from(generic.messages, message => message.text), ["Question", "Answer"]);
  assert.equal(core.parseFile("# Notes", "genericFolder", ".md").messages[0].role, "transcript");
});

test("Full Import detects supported local records and keeps manual import identities", async () => {
  const contents = lines(
    { type: "event_msg", payload: { type: "user_message", message: "Codex question" } },
    { type: "response_item", payload: { type: "message", role: "user", content: "Codex question" } },
    { type: "user", message: { content: "Claude metadata" }, isMeta: true },
    { type: "assistant", uuid: "a1", message: { content: [
      { type: "thinking", text: "Private thought" }, { type: "text", text: "Claude response" },
    ] } },
    { type: "USER_INPUT", source: "HARNESS", content: "Tool input" },
    { type: "PLANNER_RESPONSE", status: "DONE", content: "Antigravity response", step_index: 4 },
    { role: "model", content: "Generic response" },
  );
  const automatic = core.parseFile(contents, "fullImport", ".jsonl");
  assert.deepEqual(Array.from(automatic.messages, item => [item.sourceKind, item.text]), [
    ["codex", "Codex question"],
    ["claudeCode", "Claude response"],
    ["antigravity", "Antigravity response"],
    ["genericFolder", "Generic response"],
  ]);
  assert.equal(automatic.invalid, 0);
  const firstManual = core.parseFile(contents, "codex", ".jsonl").messages[0];
  const [firstAutomatic] = automatic.messages;
  assert.equal(
    await core.recordID(firstAutomatic.sourceKind, "agent.jsonl", firstAutomatic),
    await core.recordID(firstManual.sourceKind, "agent.jsonl", firstManual),
  );
  const note = core.parseFile("# Notes", "fullImport", ".markdown").messages[0];
  assert.equal(note.sourceKind, "genericFolder");
  assert.equal(note.text, "# Notes");
  assert.deepEqual(normalized(core.parseFile("binary\0content", "fullImport", ".txt")), {
    messages: [], invalid: 1,
  });
  assert.throws(() => core.parseFile("unsupported", "fullImport", ".png"), /file extension/);
});

test("imports Gemini session snapshots and applies JSONL updates before selecting visible messages", () => {
  const header = { sessionId: "test", projectHash: "fixture" };
  const user = { id: "user", type: "user", content: [{ text: "<session_context>private" }, { text: "Question" }] };
  const model = { id: "answer", type: "gemini", content: "Initial answer" };
  const snapshot = core.parseFile(JSON.stringify({ ...header, messages: [user, model] }), "fullImport", ".json");
  assert.deepEqual(Array.from(snapshot.messages, row => [row.sourceKind, row.text]), [
    ["geminiCLI", "Question"], ["geminiCLI", "Initial answer"],
  ]);
  const contents = lines(header, { $set: { messages: [user, model] } },
    { id: "removed", type: "user", content: "Rewound turn" },
    { $rewindTo: "removed" },
    { $patch: { updates: [{ id: "answer", content: [
      { thought: true, text: "Hidden thought" }, { functionResponse: { name: "internal" } }, { text: "Final answer" },
    ] }] } });
  const current = core.parseFile(contents, "fullImport", ".jsonl");
  assert.deepEqual(Array.from(current.messages, row => [row.role, row.text]), [
    ["user", "Question"], ["assistant", "Final answer"],
  ]);
});

test("imports Copilot CLI root conversation messages without tool and subagent data", () => {
  const event = (id, type, content, metadata = {}) => ({ id, type, data: { content }, ...metadata });
  const result = core.parseFile(lines(
    event("1", "user.message", "Question"),
    event("2", "assistant.message_delta", "Streaming fragment"),
    event("3", "assistant.message", "Subagent reply", { agentId: "subagent" }),
    event("4", "assistant.message", "Transient reply", { ephemeral: true }),
    event("5", "assistant.message", "Answer"),
  ), "fullImport", ".jsonl");
  assert.deepEqual(Array.from(result.messages, row => [row.sourceKind, row.text]), [
    ["githubCopilotCLI", "Question"], ["githubCopilotCLI", "Answer"],
  ]);
});

test("share drafts separate public listing terms from reviewed records", () => {
  const draft = {
    mode: "subscription", title: "Selected archive", preview: "This archive tracks a project.",
    monthlyUSD: "019.5", allowUpdates: true, reviewed: true,
    records: [{ role: "assistant", text: "Reviewed summary", id: "private", relativePath: "private" }],
  };
  const result = normalized(core.shareDraftPayload(draft));
  assert.deepEqual(result, {
    listing: { schema: "bymyself-share-v1", mode: "subscription", title: draft.title, preview: draft.preview,
      allowUpdates: true, dataRelease: "sellerApproval", monthlyUSD: "19.50" },
    data: { schema: "bymyself-share-v1", records: [{ role: "assistant", text: "Reviewed summary" }] },
  });
  assert.throws(() => core.shareDraftPayload({ ...draft, monthlyUSD: "0.00" }), /above zero/);
  assert.throws(() => core.shareDraftPayload({ ...draft, mode: "bid", records: [] }), /at least one record/);
  assert.throws(() => core.shareDraftPayload({ ...draft, mode: "question" }), /Enter the question/);
  const question = normalized(core.shareDraftPayload({
    ...draft, mode: "question", question: "How can this be improved?", records: [], allowUpdates: false,
  }));
  assert.equal(question.listing.question, "How can this be improved?");
  assert.equal(question.listing.allowUpdates, false);
  assert.ok(!Object.hasOwn(question.listing, "monthlyUSD"));
  assert.deepEqual(question.data.records, []);
});

test("aliases cover listing, question and records while passwords stay masked", async () => {
  const email = "user@example.org";
  const term = "Project+[Lunar]";
  const draft = core.shareDraftPayload({ mode: "question", title: term, preview: email, question: "About " + term,
    records: [{role: "user", text: email + " " + term + " [term 1] password=synthetic https://example.org/a /Users/fixture/path (415) 555-0142 https://service.invalid?api_key=never-store-me 192.0.2.25"}] });
  const masked = core.prepareShareText(draft);
  assert.equal(masked.payload.listing.preview, "[email]");
  assert.deepEqual(normalized(masked.entries), []);
  const {payload, entries} = core.prepareShareText(draft, true, [term]);
  assert.ok(!JSON.stringify(payload).includes("synthetic"));
  assert.ok(!JSON.stringify(entries).includes("synthetic"));
  assert.ok(!JSON.stringify(entries).includes("never-store-me"));
  assert.ok(!JSON.stringify(payload).includes("never-store-me"));
  for (const original of [email, term, "192.0.2.25", "https://example.org/a", "/Users/fixture/path", "(415) 555-0142"]) {
    assert.ok(!JSON.stringify(payload).includes(original));
    const entry = entries.find(entry => entry.original === original);
    assert.ok(entry && entry.alias !== "[term 1]");
    assert.ok(payload.data.records[0].text.includes(entry.alias));
  }
  assert.equal(payload.listing.question, "About " + payload.listing.title);
  const owner = await core.newVault(passphrase);
  const recipient = "a distinct recipient passphrase";
  await assert.rejects(core.sealShare(payload, passphrase, owner), /different/);
  await assert.rejects(core.sealShare(payload, "short", owner), /at least 12/);
  const envelope = await core.sealShare(payload, recipient, owner);
  assert.deepEqual(Object.keys(envelope).sort(), ["box", "salt", "schema"]);
  assert.deepEqual(normalized(await core.openShare(JSON.stringify(envelope), recipient)), normalized(payload));
  await assert.rejects(core.openShare(JSON.stringify(envelope), passphrase), /incorrect/);
  const box = Buffer.from(envelope.box, "base64");
  box[box.length - 1] ^= 1;
  await assert.rejects(core.openShare(JSON.stringify({...envelope, box: box.toString("base64")}), recipient), /damaged/);
  await assert.rejects(core.openShare(JSON.stringify({...envelope, schema:"other"}), recipient), /Choose an encrypted/);
  const maps = [{ id: sourceID, title: payload.listing.title, entries }];
  owner.data.shareCorrespondences = maps;
  owner.data.futureOwnerField = {retain: "private owner data"};
  const saved = await core.sealVault(owner.data, owner.key, owner.salt, reader);
  assert.ok(!saved.includes(email));
  const reopened = (await core.openVault(saved, passphrase)).data;
  assert.deepEqual(normalized(reopened.shareCorrespondences), normalized(maps));
  assert.equal(reopened.futureOwnerField.retain, "private owner data");
  assert.ok(!JSON.stringify(payload).includes("futureOwnerField"));
});

test("dataset search separates exact filters and quoted text from metadata",()=>{
  const labels=inference.topicLabels();
  const row={text:"Café mobile",role:"assistant",relativePath:"research.json",sourceName:"Copilot"};
  const find=(text,tags=[],role="",topic="",scope="all")=>searchEngine.match(row,
    searchEngine.parse(text,role,topic,scope,labels),tags,()=>["Wildflower"]);
  assert.equal(find("topic:unclassified").reason,"Topic · Unclassified");
  assert.equal(find("topic:Unclassified",null),null);
  assert.equal(find("topic:not-evaluated",[]),null);
  assert.equal(find("not",null),null,"the absence of a topic is only searchable as an explicit filter");
  assert.equal(find("topic:unevaluated",null).reason,"Topic · Not evaluated");
  assert.equal(find("topic:learning",["Learning"]).reason,"Topic · Learning");
  assert.equal(find("role:user"),null);
  assert.equal(find("role:Assistant topic:Unclassified café").index,0);
  assert.equal(find("role:Assistant topic:Unclassified",[],"user"),null);
  assert.equal(find("research").reason,"File · research.json");
  assert.equal(find("copilot").reason,"Source · Copilot");
  assert.equal(find("assistant").reason,"Role · assistant");
  assert.equal(find("wildflower").reason,"Project · Wildflower");
  assert.equal(find("finance",["Finance"]).reason,"Topic · Finance");
  assert.equal(find("assistant",[],"","","messages"),null);
  for (const [left,right] of [['"','"'],["“","”"],["‘","’"],["'","'"],["«","»"]]) {
    assert.equal(find(left+"copilot"+right),null);
    assert.equal(find("role:assistant "+left+"cafe mobile"+right).index,0);
  }
  assert.equal(searchEngine.parse("role:graphics", "any","any","all",labels).needle,"role:graphics");
  assert.equal(searchEngine.parse('"role:user"', "any","any","all",labels).needle,"role:user");
  assert.equal(find('""'),null);
});

test("dataset hits preserve UTF-16 offsets, decomposed marks and sparse jumps in long messages",()=>{
  const rows=["☀️ cafe\u0301","e\u0301Horizon","한글 note","🏕️ trail","🧑‍💻 launch","Æ བོད"];
  for (const source of rows) {
    const prefix="👩🏽‍🌾 Cafe\u0301 start \r\n"+"x".repeat(2100)+" ° ";
    const text=prefix+source+" · "+source;
    const needle=searchEngine.parse("“"+source+"”","","","",[]).needle;
    const hits=searchEngine.occurrences(text,needle);
    assert.equal(hits.total,2);
    for (let index=0;index<2;index++) {
      const range=hits.range(index);
      assert.equal(text.slice(range.start,range.end),source);
    }
    assert.equal(hits.range(-1),null);
    assert.equal(hits.range(2),null);
  }
  const repeated=searchEngine.occurrences("aa.".repeat(3211),"aa");
  assert.equal(repeated.total,3211);
  assert.deepEqual(normalized(repeated.range(3210)),{start:9630,end:9632});
  assert.equal(searchEngine.occurrences("aaaaa","aa").total,2);
});

function workspaceFixture({ desktop = false, classifier, activity, manualTopics } = {}) {
  const calls = { discoveries: 0, vaults: 0 };
  const nodes = new Map();
  let focused;
  const blobs = new Map();
  const downloads = [];
  let lastSaved;
  const inferenceTicks = [];
  class Element {
    constructor() {
      this.value = "";
      this.open = false;
      this.checked = false;
      this.textContent = "";
      this.attributes = {};
      this.children = [];
      this.dataset = {};
      this.files = [];
      this.handlers = {};
      this.classList = { toggle() {} };
    }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) {
      this.children = children;
      this.textContent=children.map(c=>typeof c==="string" ? c : c.textContent).join("");
    }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    removeAttribute(name) { delete this.attributes[name]; }
    querySelector(selector) {
      if (selector === '[aria-current="true"]') return this.children.find(item => item.attributes["aria-current"] === "true");
      return element("resume");
    }
    querySelectorAll() { return []; }
    focus() { focused = this; }
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatch("close"); }
    reset() {
      for (const id of ["share-offer-title", "share-preview", "share-question", "share-search"]) element(id).value = "";
      element("share-mode").value = "bid";
      element("share-price").value = "19.00";
      element("share-updates").checked = false;
      element("share-reviewed").checked = false;
    }
    click() { downloads.push({ name: this.download, blob: blobs.get(this.href) }); }
    addEventListener(type, handler) { this.handlers[type] = handler; }
    dispatch(type, extra = {}) {
      return this.handlers[type]({ target: this, preventDefault() {}, ...extra });
    }
  }
  function element(id) {
    if (!nodes.has(id)) nodes.set(id, Object.assign(new Element(),{ownerDocument:document}));
    return nodes.get(id);
  }
  const document = new Element();
  document.documentElement = {};
  document.getElementById = element;
  document.createElement = () => Object.assign(new Element(),{ownerDocument:document});
  const window = new Element();
  const records = Array.from({ length: 50 }, (_, index) => ({
    id: String(index), sourceID, sourceName: "Fixture", role: "assistant",
    relativePath: "fixture-" + (index === 2 ? 2 : index + 1), text: "Private text " + (index + 1),
  }));
  const inspector = vm.runInNewContext(readFileSync(file("../Sources/BYMYSELFCore/Resources/ModelActivity.js"),"utf8") +
    "\nModelActivity;");
  vm.runInNewContext(readFileSync(file("app.js"), "utf8"), {
    document, location: { protocol: "file:" }, window, crypto: webcrypto,
    AbortController, DOMException, DatasetSearch: searchEngine, ModelActivity: {...inspector,...activity}, ProjectNarrative: { classifier },
    bymyselfAIHistories: desktop ? { discover: async () => { calls.discoveries += 1; return {}; } } : undefined,
    Blob, URL: {
      createObjectURL(blob) {
        const url = "blob:fixture-" + blobs.size;
        blobs.set(url, blob);
        return url;
      },
      revokeObjectURL: url => blobs.delete(url),
    },
    setTimeout: (handler, milliseconds) => { if (milliseconds === 0) inferenceTicks.push(handler); },
    localInference: {
      ...inference,
      evaluate: (text, ...otherArguments) => {
        assert.equal(otherArguments.length, 0, "classification must not supply project matching inputs");
        return { tags: text === "Private text 3" ? [] : ["Engineering"], inputTokens: 2 };
      },
      projectEvidence: (...arguments_) => {
        assert.equal(arguments_.at(-1).explain, false, "manual review must not score legacy matches");
        return inference.projectEvidence(...arguments_);
      },
    },
    vaultCore: {
      ...core,
      decode: new TextDecoder(),
      fromBase64: () => new Uint8Array(),
      newVault: async password => {
        calls.vaults += 1;
        const vault = await core.newVault(password);
        vault.data.records = records;
        if (manualTopics) vault.data.manualTopics=manualTopics;
        vault.data.projects = [{ id: sourceID, name: "Legacy Project", description: "Saved project" }];
        vault.data.recordProjects = { "0": [sourceID] };
        vault.data.recordTags = { "0": ["Engineering"] };
        vault.data.inferenceEvents = [{ id: sourceID, recordID: "0", timestamp: 0,
          inputTokens: 3, tags: ["Engineering"], projectNames: ["Legacy Project"] }];
        return vault;
      },
      sealVault: (data, key, salt) => {
        lastSaved = normalized(data);
        return core.sealVault(data, key, salt, reader);
      },
    },
  });
  return { element, document, calls, downloads, blobs, inferenceTicks, get focused() { return focused; },
    get lastSaved() { return lastSaved; } };
}

test("model history distinguishes tagger evaluations, Qwen calls and skips without rescanning earlier rows", () => {
  const activity=vm.runInNewContext(readFileSync(file("../Sources/BYMYSELFCore/Resources/ModelActivity.js"),"utf8")+
    "\nModelActivity;");
  let reads=0;
  const saved=Array.from({length:3211},()=>({get engine(){reads++; return undefined;}, inputTokens:2}));
  const run=[{engine:"qwen",inputTokens:12,outputTokens:3},{engine:"qwen",skipped:true}];
  const first=activity.summary([saved,run]);
  assert.deepEqual(normalized(first), {length:3213,builtin:3211,qwen:1,invalid:0,skipped:1,terms:6422,input:12,output:3});
  const once=reads;
  run.push({engine:"qwen",inputTokens:22,outputTokens:1,invalidOutput:true});
  assert.deepEqual(normalized(activity.summary([saved,run])),
    {length:3214,builtin:3211,qwen:2,invalid:1,skipped:1,terms:6422,input:34,output:4});
  assert.equal(reads,once);
  run.length=0;
  assert.equal(activity.summary([saved,run]).length,3211);
  assert.equal(activity.summary([]).length,0);
});

test("message coverage stays independent of retries, manual choices, skips and session calls",()=>{
  const activity=vm.runInNewContext(readFileSync(file("../Sources/BYMYSELFCore/Resources/ModelActivity.js"),"utf8")+
    "\nModelActivity;");
  const data={records:["a","b","c","d","e"].map(id=>({id})),
    recordTags:{a:["Finance"],b:[],c:["Design"],d:["Data"]},
    recordTagEngines:{a:"qwen",c:"qwen",e:"qwen-skipped"},manualTopics:{c:[]}};
  const before=activity.coverage(data);
  assert.deepEqual(normalized(before),{total:5,manual:1,qwen:1,builtin:2,unchecked:1,unclassified:2,skipped:1,pending:2});
  assert.equal(activity.coverage(data),before);
  const events=activity.summary([[{engine:"qwen"},{engine:"qwen",invalidOutput:true},{engine:"qwen",skipped:true},{}]]);
  const explain=activity.describe(data,events,null);
  assert.match(explain.title,/5 messages.*2 remaining for Qwen.*1 protected/);
  assert.match(explain.events,/4 evaluations.*1 built-in.*2 Qwen.*1 invalid.*1 skipped/);
  assert.match(explain.callsText,/0 Qwen calls/);
  activity.invalidateCoverage(data);
  const after=activity.coverage(data,new Map([["e",["Finance"]]]));
  assert.equal(after.qwen,2);
  assert.equal(after.skipped,0);
});

test("Qwen estimates wait for observed processing and exclude loading, pauses and stopped runs", () => {
  let now=0;
  const {estimate}=vm.runInNewContext(readFileSync(file("../Sources/BYMYSELFCore/Resources/ModelActivity.js"),"utf8")+
    "\nModelActivity;",{Date:{now:()=>now}});
  const run={qwen:true,completed:0,total:109,skipped:0};
  assert.equal(estimate(run),"");
  now+=300000;
  run.completed++;
  assert.equal(estimate(run),"");
  for (let i=2;i<=8;i++) {
    now+=1000;
    run.completed=i;
    assert.equal(estimate(run),"");
  }
  run.paused=true;
  assert.equal(estimate(run),"");
  now+=600000;
  run.paused=false;
  assert.equal(estimate(run),"");
  now+=1000;
  run.completed++;
  assert.equal(estimate(run),"About 2 min left");
  run.skipped=6;
  assert.equal(estimate(run),"");
  run.skipped=0;
  run.canceled=true;
  assert.equal(estimate(run),"");
});

test("manual topic choices survive encryption, keep provenance and leave project membership alone",async()=>{
  const {topics}=vm.runInNewContext(readFileSync(file("../Sources/BYMYSELFCore/Resources/ModelActivity.js"),"utf8")+
    "\nModelActivity;");
  const {key,salt,data}=await core.newVault(passphrase);
  const record={id:"__proto__",sourceID,role:"user",sourceName:"Test",relativePath:"test.json",text:"Test note"};
  data.records=[record];
  data.projects=[{id:sourceID,name:"Manual review",description:"A private project"}];
  data.recordProjects={[record.id]:[sourceID]};
  data.recordTags={[record.id]:["Engineering"]};
  data.recordTagEngines={[record.id]:"qwen"};
  data.inferenceEvents=[{recordID:record.id,engine:"qwen",tags:["Engineering"]}];
  const labels=inference.topicLabels();
  assert.equal(topics.get(data,record),null);
  for(const values of [["Other"],["Data","Data"],labels.slice(0,4)]) {
    assert.throws(()=>topics.apply(data,record,values,labels),/supported/);
  }
  assert.throws(()=>topics.apply(data,{...record},["Data"],labels),/changed/);
  const corrected=topics.apply(data,record,["Finance","Design"],labels);
  const mapping=dataset=>normalized(inference.snapshot(dataset.records,dataset.recordTags,0,false,dataset.projects,
    dataset.recordProjects,dataset.projectEvidenceOverrides,dataset.manualTopics).records[0].tags);
  assert.deepEqual(mapping(corrected),["Finance","Design","Project: Manual review"]);
  const blank=topics.apply(corrected,record,[],labels);
  assert.deepEqual(mapping(blank),["Project: Manual review"]);
  assert.equal(data.manualTopics,undefined);
  const encrypted=await core.sealVault(blank,key,salt,reader);
  const reopened=(await core.openVault(encrypted,passphrase)).data;
  assert.deepEqual(normalized(topics.get(reopened,reopened.records[0])),[]);
  const reverted=topics.apply(reopened,reopened.records[0],null,labels);
  assert.deepEqual(normalized(reverted),normalized(data));
  assert.deepEqual(mapping(reverted),["Engineering","Project: Manual review"]);
  const deleted=await core.sealVault({...corrected,records:[]},key,salt,reader);
  assert.equal((await core.openVault(deleted,passphrase)).data.manualTopics,undefined);
  await assert.rejects(core.sealVault({...data,manualTopics:{x:"Finance"}},key,salt,reader),/unsupported topic/);
});

test("Qwen one and reclassify-all exclude manual and explicit unclassified records",async()=>{
  const env=qwenWorkspaceFixture({"0":["Finance"],"1":[]});
  await env.enter();
  env.choose();
  assert.match(env.element("inference-state").textContent,/^48 of 48/);
  assert.match(env.element("topics-protected").textContent,/2 corrected/);
  const one=env.element("classify-one").dispatch("click");
  await env.tick();
  await one;
  assert.equal(env.calls[0].passes[0].prompt,"Synthetic prompt: Private text 3");
  const all=env.element("reclassify-all").dispatch("click");
  for(let i=0;i<48;i++) await env.tick();
  await all;
  assert.equal(env.calls.length,49);
  const saved=env.fixture.lastSaved;
  assert.deepEqual(saved.manualTopics,{"0":["Finance"],"1":[]});
  assert.deepEqual(saved.recordTags["0"],["Engineering"]);
  assert.equal(saved.recordTags["1"],undefined);
  assert.equal(saved.inferenceEvents.filter(event=>event.engine==="qwen" && ["0","1"].includes(event.recordID)).length,0);
  const fallback=env.element("classify-one").dispatch("click");
  await env.tick();
  await fallback;
  assert.equal(env.calls.at(-1).passes[0].prompt,"Synthetic prompt: Private text 3");
});

function qwenWorkspaceFixture(manualTopics) {
  const calls = [];
  let setup, loads = 0, releases = 0;
  const activity = {
    configure(choose) { setup = choose; },
    clear() { calls.length = 0; },
    loading() {}, idle() {},
    start(kind, title) {
      const call = { kind, title, passes: [] };
      calls.push(call);
      return { receive: pass => call.passes.push(pass), finish: state => { call.state = state; } };
    },
  };
  const classifier = async (file, labels, signal, update) => {
    loads++;
    if (file.invalid) throw new Error("Unsupported weights");
    assert.ok(labels.includes("Finance"));
    update("loading", 100, 100);
    return {
      close() { releases++; },
      async classify(text, active, report, receive, wait) {
        assert.equal(active, signal);
        assert.equal(wait(), undefined);
        if (file.emptyEnvelope) return {skipped:true, valid:false, tags:[], inputTokens:0, outputTokens:0, cleaned:true, truncated:false};
        const prompt = "Synthetic prompt: " + text;
        receive({ prompt, response: "" });
        report("reading", 16, 16);
        if (file.holdSecond && calls.length === 2) {
          await new Promise(resolve => active.addEventListener("abort", resolve, { once: true }));
          receive({ prompt, response: "Stale response after cancel" });
          throw new DOMException("Canceled", "AbortError");
        }
        const valid = !file.badReply;
        receive({ prompt, response: valid ? "Finance" : "Invalid synthetic response" });
        return { tags: valid ? ["Finance"] : [], valid, inputTokens: 16, outputTokens: 1, truncated: true };
      },
    };
  };
  const fixture = workspaceFixture({ classifier, activity, manualTopics });
  const { element } = fixture;
  async function enter() {
    element("action").value = "create";
    element("passphrase").value = element("confirm").value = passphrase;
    await element("authenticate").dispatch("submit");
  }
  function choose(file = {}) {
    setup();
    assert.equal(element("classification-engine").value, "qwen");
    assert.equal(fixture.focused, element("classification-model"));
    element("classification-model").files = [file];
    element("classification-model").dispatch("change");
  }
  const tick = async () => {
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(fixture.inferenceTicks.length);
    fixture.inferenceTicks.shift()();
    await new Promise(resolve => setImmediate(resolve));
  };
  return { fixture, element, calls, enter, choose, tick, get loads() { return loads; }, get releases() { return releases; } };
}

test("Qwen classifies earlier statistical results, resumes after stop and keeps raw text out of history", async () => {
  const env = qwenWorkspaceFixture();
  const { fixture, element, calls, enter, choose, tick } = env;
  await enter();
  choose();
  assert.match(element("inference-state").textContent, /^50 of 50/);
  const first = element("classify-one").dispatch("click");
  await tick();
  await first;
  assert.equal(calls[0].kind, "classification");
  assert.ok(!calls[0].title.includes("Private text"));
  assert.equal(calls[0].passes.at(-1).response, "Finance");
  assert.equal(calls[0].state, "Completed");
  assert.equal(fixture.lastSaved.recordTagEngines["0"], "qwen");
  assert.deepEqual(fixture.lastSaved.recordTags["0"], ["Finance"]);
  assert.match(element("inference-state").textContent, /^49 of 50/);
  const batch = element("tag-new-records").dispatch("click");
  await tick();
  await tick();
  element("pause-inference").dispatch("click");
  await tick();
  assert.equal(calls.length, 3);
  assert.equal(calls[1].passes[0].prompt, "Synthetic prompt: Private text 2");
  element("cancel-inference").dispatch("click");
  await batch;
  assert.equal(env.loads, 2);
  assert.equal(env.releases, 2);
  assert.equal(fixture.lastSaved.recordTagEngines["2"], "qwen");
  assert.deepEqual(fixture.lastSaved.recordTags["2"], ["Finance"]);
  assert.equal(fixture.lastSaved.recordTags["3"], undefined);
  const history = fixture.lastSaved.inferenceEvents;
  assert.ok(history.slice(1).every(event => event.engine === "qwen" && event.outputTokens === 1 && event.truncated));
  assert.ok(!JSON.stringify(fixture.lastSaved).includes("Synthetic prompt"));
  assert.equal(element("llm-log-tokens").textContent, "48 in · 3 out");
  const resume = element("classify-one").dispatch("click");
  await tick();
  await resume;
  assert.equal(calls[3].passes[0].prompt, "Synthetic prompt: Private text 4");
  element("classification-engine").value = "statistical";
  element("classification-engine").dispatch("change");
  const fast = element("reclassify-all").dispatch("click");
  await tick();
  await tick();
  await tick();
  await fast;
  assert.deepEqual(fixture.lastSaved.recordTagEngines, {});
  assert.equal(calls.length, 4);
  element("lock").dispatch("click");
  assert.equal(calls.length, 0);
  assert.equal(element("classification-model").value, "");
});

test("invalid Qwen weights and invalid output never substitute statistical results or overwrite previous labels", async () => {
  const { fixture, element, calls, enter, choose, tick } = qwenWorkspaceFixture();
  await enter();
  choose({ invalid: true });
  await element("classify-one").dispatch("click");
  assert.match(element("classification-model-state").textContent, /Unsupported weights/);
  assert.equal(calls.length, 0);
  assert.equal(fixture.lastSaved.inferenceEvents.length, 1);
  choose({ badReply: true });
  const attempt = element("classify-one").dispatch("click");
  await tick();
  await attempt;
  assert.equal(calls[0].state, "Failed");
  assert.deepEqual(fixture.lastSaved.recordTags["0"], ["Engineering"]);
  assert.equal(fixture.lastSaved.recordTagEngines["0"], undefined);
  assert.equal(fixture.lastSaved.inferenceEvents.at(-1).invalidOutput, true);
  assert.ok(!JSON.stringify(fixture.lastSaved).includes("Invalid synthetic response"));
  assert.match(element("inference-state").textContent, /^50 of 50/);
});

test("locking during Qwen inference seals only completed results and drops late responses", async () => {
  const env = qwenWorkspaceFixture();
  const { fixture, element, calls, enter, choose, tick } = env;
  await enter();
  choose({ holdSecond: true });
  const batch = element("enable-inference").dispatch("click");
  await tick();
  await tick();
  assert.equal(calls.length, 2);
  const interrupted = calls[1];
  assert.equal(interrupted.passes.length, 1);
  element("lock").dispatch("click");
  await batch;
  assert.equal(calls.length, 0);
  assert.equal(interrupted.passes.length, 1);
  assert.equal(env.releases, 1);
  assert.equal(element("inference-log-count").textContent, "0");
  assert.deepEqual(fixture.lastSaved.recordTags, { "0": ["Finance"] });
  assert.deepEqual(fixture.lastSaved.recordTagEngines, { "0": "qwen" });
  assert.equal(fixture.lastSaved.inferenceEvents.length, 2);
  assert.ok(!JSON.stringify(fixture.lastSaved).includes("Synthetic prompt"));
});

test("sample Qwen classification is ephemeral and cannot resume a pending request after exit", async () => {
  const { fixture, element, calls, choose, tick } = qwenWorkspaceFixture();
  element("explore-sample").dispatch("click");
  choose();
  const batch = element("enable-inference").dispatch("click");
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(element("inference-log-count").textContent, "1");
  element("exit-sample").dispatch("click");
  await tick();
  await batch;
  assert.equal(calls.length, 0);
  assert.equal(fixture.lastSaved, undefined);
  assert.equal(element("inference-log-count").textContent, "0");
  assert.equal(element("classification-engine").value, "statistical");
});

test("the fictional library searches and reads in context while keeping a locked vault resumable", async () => {
  const fixture = workspaceFixture({ desktop: true });
  const { element, calls, downloads } = fixture;
  element("action").value = "open";
  element("action").dispatch("change");
  element("explore-sample").dispatch("click");
  assert.equal(element("workspace-title").textContent, "Sample dataset");
  assert.equal(element("import-panel").hidden, true);
  assert.equal(element("vault-actions").hidden, true);
  element("sample-search").dispatch("click");
  assert.equal(element("empty").textContent, "2 matching interactions.");
  element("results").children[1].children[0].dispatch("click");
  assert.equal(element("add-to-project").hidden, true);
  element("read-conversation").dispatch("click");
  const messages = element("project-conversation-messages");
  assert.equal(messages.children.length, 4);
  assert.equal(messages.children[1], fixture.focused);
  assert.match(messages.children[3].children[1].textContent, /gloves/);
  element("project-conversation-close").dispatch("click");
  await element("detect-ai").dispatch("click");
  await element("importer").dispatch("submit");
  await element("save").dispatch("click");
  await element("authenticate").dispatch("submit");
  assert.deepEqual(calls, { discoveries: 0, vaults: 0 });
  assert.equal(downloads.length, 0);
  assert.equal(fixture.lastSaved, undefined);
  element("exit-sample").dispatch("click");
  assert.equal(element("results").children.length, 0);
  assert.equal(element("search").value, "");
  assert.equal(element("gate").hidden, false);
  assert.equal(element("action").value, "open");
  assert.equal(element("open-fields").hidden, false);
  assert.equal(fixture.focused, element("explore-sample"));

  element("action").value = "create";
  element("passphrase").value = element("confirm").value = passphrase;
  await element("authenticate").dispatch("submit");
  assert.deepEqual(calls, { discoveries: 1, vaults: 1 });
  assert.equal(element("import-panel").hidden, false);
  assert.equal(element("vault-actions").hidden, false);
  assert.equal(fixture.lastSaved.records.length, 50);
  assert.ok(fixture.lastSaved.records.every(record => record.sourceName === "Fixture"));
  element("search").value = "Private text 3";
  element("search").dispatch("input");
  element("results").children[0].children[0].dispatch("click");
  element("read-conversation").dispatch("click");
  assert.equal(messages.children.length, 2);
  assert.equal(fixture.focused, messages.children[1]);
  assert.equal(messages.children[0].children[1].textContent, "Private text 2");
  fixture.document.hidden = true;
  fixture.document.dispatch("visibilitychange");
  assert.equal(element("project-conversation").open, false);
  assert.equal(messages.children.length, 0);
  assert.equal(element("action").value, "resume");
  fixture.document.hidden = false;
  element("explore-sample").dispatch("click");
  element("search").value = "Private text";
  element("search").dispatch("input");
  assert.equal(element("results").children.length, 0);
  element("exit-sample").dispatch("click");
  assert.equal(element("action").value, "resume");
  assert.equal(calls.discoveries, 1);
  element("passphrase").value = passphrase;
  await element("authenticate").dispatch("submit");
  assert.equal(element("workspace-title").textContent, "Your personal dataset");
  assert.equal(element("summary").textContent, "50 interactions");
  assert.equal(calls.discoveries, 2);
});

test("filing a library result adds its whole conversation to the project and survives locking", async () => {
  const { element } = workspaceFixture();
  element("action").value = "create";
  element("passphrase").value = element("confirm").value = passphrase;
  await element("authenticate").dispatch("submit");
  const selectMessage = query => {
    element("search").value = query;
    element("search").dispatch("input");
    element("results").children[0].children[0].dispatch("click");
  };
  selectMessage("Private text 3");
  assert.equal(element("add-to-project").hidden, false);
  await element("library-projects").children[0].dispatch("click");
  assert.equal(element("detail-text").textContent, "Private text 3");
  assert.equal(element("library-projects").children[0].disabled, true);
  assert.match(element("status").textContent, /Conversation added to Legacy Project/);
  selectMessage("Private text 2"); // Another message from the same source file.
  assert.equal(element("detail-projects").textContent, "Project: Legacy Project");
  element("lock").dispatch("click");
  assert.deepEqual(element("library-projects").children, []);
  assert.equal(element("detail-projects").textContent, "");
  element("passphrase").value = passphrase;
  await element("authenticate").dispatch("submit");
  selectMessage("Private text 2");
  assert.equal(element("library-projects").children[0].disabled, true);
  selectMessage("Private text 4");
  assert.equal(element("library-projects").children[0].disabled, false);
});

test("live classification, manual projects, and share drafts clear decrypted content when the vault locks", async () => {
  const fixture = workspaceFixture();
  const { element, downloads, blobs, inferenceTicks } = fixture;
  element("action").value = "create";
  element("passphrase").value = element("confirm").value = passphrase;
  await element("authenticate").dispatch("submit");
  const deck = element("spatial-deck");
  const front = () => deck.children.find(card => card.attributes["aria-current"] === "true");
  assert.equal(element("results").children.length, 30);
  element("spatial-mode").dispatch("click");
  assert.equal(element("results").children.length, 0);
  assert.equal(element("spatial-position").textContent, "1 of 50");
  deck.children[1].dispatch("click");
  assert.equal(element("spatial-position").textContent, "2 of 50");
  assert.equal(fixture.focused, front());
  deck.dispatch("keydown", { key: "End" });
  front().dispatch("click");
  assert.equal(element("detail-text").textContent, "Private text 50");
  element("spatial-jump").value = 25;
  element("spatial-jump").dispatch("input");
  assert.equal(deck.children.length, 5);
  assert.equal(element("detail-text").textContent, "");
  element("search").value = "not in this vault";
  element("search").dispatch("input");
  assert.equal(element("spatial-view").hidden, true);
  assert.equal(deck.children.length, 0);
  element("search").value = "fixture-50";
  element("search").dispatch("input");
  assert.equal(element("spatial-position").textContent, "1 of 1");
  front().dispatch("click");

  element("projects-tab").dispatch("click");
  element("project-name").value = "Fixture Project";
  element("project-description").value = "Synthetic description";
  await element("project-form").dispatch("submit");
  assert.equal(element("projects-list").children[1].children[0].textContent, "Fixture Project");
  assert.deepEqual(fixture.lastSaved.recordProjects, { "0": [sourceID] });
  element("classification-tab").dispatch("click");
  const pause = element("pause-inference");
  const progress = element("classification-progress");
  const ledger = element("inference-log-entries");
  const outcomes = () => ledger.children.flatMap(row => row.children[1].children.map(tag => tag.textContent));
  const tick = async () => {
    assert.ok(inferenceTicks.length);
    inferenceTicks.shift()();
    await new Promise(resolve => setImmediate(resolve));
  };
  assert.deepEqual(outcomes(), ["Engineering", "Previous project results · Legacy Project"]);
  const stopped = element("enable-inference").dispatch("click");
  await tick();
  assert.equal(progress.value, 24);
  assert.ok(outcomes().includes("Unclassified"));
  assert.ok(outcomes().includes("Engineering"));
  pause.dispatch("click");
  await tick();
  assert.equal(pause.textContent, "Resume");
  assert.equal(progress.value, 24);
  element("cancel-inference").dispatch("click");
  await stopped;
  assert.equal(element("inference-state").textContent, "Classification is off.");
  assert.equal(element("inference-log-count").textContent, "25");
  assert.equal(element("inference-log-tokens").textContent, "51");
  assert.deepEqual(fixture.lastSaved.recordTags, { "0": ["Engineering"] });
  assert.deepEqual(fixture.lastSaved.recordProjects, { "0": [sourceID] });

  const pass = element("enable-inference").dispatch("click");
  await tick();
  pause.dispatch("click");
  await tick();
  assert.equal(progress.value, 24);
  assert.match(element("inference-progress").textContent, /^Paused/);
  assert.equal(inferenceTicks.length, 0);
  pause.dispatch("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pause.textContent, "Pause");
  await tick();
  await pass;
  assert.equal(progress.value, 49);
  assert.match(element("inference-progress").textContent, /^Classification complete/);
  assert.equal(element("inference-log-count").textContent, "74");
  assert.equal(element("inference-log-tokens").textContent, "149");
  assert.equal(fixture.lastSaved.recordTags["2"].length, 0);
  assert.deepEqual(fixture.lastSaved.recordProjects, { "0": [sourceID] });
  assert.ok(fixture.lastSaved.inferenceEvents.slice(1).every(event => event.projectNames.length === 0));

  element("projects-tab").dispatch("click");
  const projects = element("projects-list");
  assert.match(projects.children[0].children[2].textContent, /1 included conversation/);
  assert.match(projects.children[1].children[2].textContent, /0 included conversations/);
  projects.children[0].children[3].children[0].dispatch("click");
  assert.match(element("project-evidence-entries").children[0].children[1].textContent, /Previous project match/);
  projects.children[1].children[3].children[0].dispatch("click");
  element("project-evidence-search").value = "fixture-2";
  element("project-evidence-search").dispatch("input");
  const evidence = element("project-evidence-entries");
  assert.equal(evidence.children[0].children[0].textContent, "fixture-2");
  const actions = () => evidence.children[0].children[3].children;
  actions()[0].dispatch("click");
  assert.equal(element("project-conversation").open, true);
  assert.deepEqual(element("project-conversation-messages").children.map(row => row.children[1].textContent),
    ["Private text 2", "Private text 3"]);
  element("project-conversation-close").dispatch("click");
  assert.equal(element("project-conversation-messages").children.length, 0);
  await actions()[1].dispatch("click");
  assert.match(element("project-evidence-summary").textContent, /1 included/);
  assert.deepEqual(fixture.lastSaved.recordProjects, { "0": [sourceID] });
  await actions()[1].dispatch("click");
  assert.match(element("project-evidence-summary").textContent, /0 included/);
  element("dataset-tab").dispatch("click");

  element("prepare-share").dispatch("click");
  assert.equal(element("share-dialog").open, true);
  assert.equal(element("share-editors").children.length, 0);
  assert.equal(element("share-choices").children.length, 8);
  const box = element("share-choices").children[1].children[0];
  box.checked = true;
  box.dispatch("change");
  const editor = element("share-editors").children[0].children[1];
  assert.equal(editor.value, "Private text 2");
  element("share-offer-title").value = "A reviewed archive";
  element("share-preview").value = "This is the listing";
  element("share-generate").dispatch("click");
  element("share-reviewed").checked = true;
  element("share-reviewed").dispatch("change");
  assert.equal(element("share-save-data").disabled, true);
  assert.equal(element("share-save-package").disabled, false);
  editor.value = "The final reviewed excerpt";
  editor.dispatch("input");
  assert.equal(element("share-reviewed").checked, false);
  assert.equal(element("share-save-data").disabled, true);
  element("share-save-data").dispatch("click");
  assert.equal(downloads.length, 0);
  element("share-generate").dispatch("click");
  assert.ok(element("share-exact").textContent.includes(editor.value));
  element("share-reviewed").checked = true;
  element("share-reviewed").dispatch("change");
  element("share-plaintext").checked = true;
  element("share-plaintext").dispatch("change");
  element("share-save-listing").dispatch("click");
  element("share-save-data").dispatch("click");
  assert.deepEqual(downloads.map(item => item.name), ["listing.json", "data.json"]);
  assert.deepEqual(JSON.parse(await downloads[0].blob.text()), {
    schema: "bymyself-share-v1", mode: "bid", title: "A reviewed archive", preview: "This is the listing",
    allowUpdates: false, dataRelease: "sellerApproval",
  });
  assert.deepEqual(JSON.parse(await downloads[1].blob.text()), {
    schema: "bymyself-share-v1", records: [{ role: "assistant", text: "The final reviewed excerpt" }],
  });
  element("share-aliases").checked = true;
  element("share-aliases").dispatch("change");
  element("share-private-terms").value = "excerpt";
  element("share-generate").dispatch("click");
  const reviewedPayload = JSON.parse(element("share-exact").textContent);
  assert.ok(!JSON.stringify(reviewedPayload).includes("excerpt"));
  assert.equal(element("share-reviewed").disabled, true);
  await element("share-save-map").dispatch("click");
  const ownerCopy = downloads.at(-1);
  assert.equal(ownerCopy.name, "index.html");
  element("share-map-copy").files = [new Blob(["unrelated vault"])];
  await element("share-map-copy").dispatch("change");
  assert.equal(element("share-reviewed").disabled, true);
  element("share-map-copy").files = [ownerCopy.blob];
  await element("share-map-copy").dispatch("change");
  assert.equal(element("share-reviewed").disabled, false);
  const recipient = "recipient-only passphrase";
  element("share-password").value = element("share-confirm").value = recipient;
  element("share-reviewed").checked = true;
  element("share-reviewed").dispatch("change");
  await element("share-save-package").dispatch("click");
  const recipientFile = downloads.at(-1);
  assert.equal(recipientFile.name, "share.bymyself.json");
  element("lock").dispatch("click");
  assert.equal(element("classification-panel").hidden, true);
  assert.equal(element("inference-log-entries").children.length, 0);
  assert.equal(element("project-evidence-entries").children.length, 0);
  assert.equal(element("project-evidence-search").value, "");
  assert.equal(element("project-conversation-messages").children.length, 0);
  assert.equal(element("share-dialog").open, false);
  assert.equal(element("share-choices").children.length, 0);
  assert.equal(element("share-editors").children.length, 0);
  assert.equal(element("share-offer-title").value, "");
  assert.equal(element("share-preview").value, "");
  assert.equal(element("share-reviewed").checked, false);
  assert.equal(blobs.size, 0);
  assert.equal(deck.children.length, 0);
  assert.equal(element("results").children.length, 0);
  assert.equal(element("detail-text").textContent, "");
  assert.equal(element("search").value, "");
  assert.equal(element("spatial-position").textContent, "");
  assert.equal(element("list-mode").attributes["aria-pressed"], "true");
  assert.equal(element("workspace").hidden, true);
  element("share-reader-open").dispatch("click");
  element("share-reader-file").files = [recipientFile.blob];
  element("share-reader-password").value = recipient;
  await element("share-reader-form").dispatch("submit");
  assert.deepEqual(JSON.parse(element("share-reader-output").textContent), reviewedPayload);
  element("share-reader-file").dispatch("change");
  assert.equal(element("share-reader-output").textContent, "");
  element("share-reader-close").dispatch("click");
  assert.equal(element("share-reader-output").textContent, "");

  element("action").value = "open";
  element("vault-file").files = [ownerCopy.blob];
  element("passphrase").value = passphrase;
  await element("authenticate").dispatch("submit");
  element("prepare-share").dispatch("click");
  element("share-saved-maps").open = true;
  element("share-saved-maps").dispatch("toggle");
  assert.equal(JSON.parse(element("share-map-history").textContent)[0].entries[0].original, "excerpt");
  element("lock").dispatch("click");
  assert.equal(element("share-map-history").textContent, "");

});

test("builds a reproducible, closed single-file app with verified CSP hashes", () => {
  const folder = mkdtempSync(join(tmpdir(), "bymyself-portable-test-"));
  try {
    const output = join(folder, "bymyself.ai.html");
    const second = join(folder, "Compare.html");
    for (const path of [output, second]) {
      const result = spawnSync("python3", [fileURLToPath(file("build.py")), "--output", path], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
    }
    const app = readFileSync(output, "utf8");
    assert.equal(app, readFileSync(second, "utf8"));
    assert.ok(app.includes("<title>bymyself.ai portable</title>"));
    const plist = readFileSync(file("../packaging/Info.plist"), "utf8");
    const version = /<key>CFBundleShortVersionString<\/key>\s*<string>([0-9.]+)<\/string>/.exec(plist)[1];
    assert.ok(app.includes('<small id="version">Version ' + version + "</small>"));
    const encodedReader = /const reader = vaultCore\.decode\.decode\(vaultCore\.fromBase64\("([A-Za-z0-9+/=]+)"\)\)/.exec(app);
    assert.equal(Buffer.from(encodedReader[1], "base64").toString("utf8"), reader);
    for (const document of [app, reader]) {
      assert.ok(document.includes("const ProjectNarrative"));
      assert.ok(document.includes("const ProjectDiscoveryEngine"));
      assert.ok(document.includes("function ProjectDiscoveryView"));
      assert.ok(document.includes("const ProjectDiscovery ="));
      assert.ok(document.includes("const NarrativeModel"));
      assert.ok(document.includes("'wasm-unsafe-eval'"));
      assert.ok(!document.includes("'unsafe-eval'"));
      assert.ok(!document.includes("{{NARRATIVE_KERNEL}}"));
      const kernel = readFileSync(file("../Sources/BYMYSELFCore/Resources/NarrativeKernel.wasm")).toString("base64");
      assert.ok(document.includes(kernel));
      for (const resource of ["style", "script"]) {
        const embedded = new RegExp("<" + resource + ">([\\s\\S]*?)</" + resource + ">").exec(document);
        const digest = createHash("sha256").update(embedded[1], "utf8").digest("base64");
        assert.ok(document.includes(resource + "-src 'sha256-" + digest + "'"));
      }
      assert.ok(document.includes("default-src 'none'; connect-src 'none'"));
      assert.ok(document.includes("const ProjectBriefEngine"));
      assert.ok(document.includes("const DatasetSearch"));
      assert.ok(document.includes("function ProjectBriefView"));
      assert.ok(!document.includes("{{PROJECT_BRIEF"));
    }
    assert.ok(app.includes('location.protocol !== "file:"'));
    assert.equal(/<(?:script|iframe|img|link)[^>]+(?:src|href)=/i.test(app), false);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

// The real GGUF and browser permission workflow also run in verify-projects.cjs.
// These fixtures can interrupt the picker, storage and header read independently.
function installerFixture({ persist = true, picker, checkHeader } = {}) {
  const weights = { size: 42, lastModified: 1,
    slice: (start, end) => ({ arrayBuffer: async () => new Uint8Array([start, end]).buffer }) };
  const storage = new Map();
  const handle = {
    kind: "file", access: "granted", reads: 0,
    queryPermission: async ({mode}) => { assert.equal(mode, "read"); return handle.access; },
    requestPermission: async ({mode}) => { assert.equal(mode, "read"); return handle.access = "granted"; },
    getFile: async () => { handle.reads++; return weights; },
  };
  const indexedDB = {
    open() {
      const request = { result: {
        close() {},
        transaction() {
          const tx = {
            objectStore() {
              return {
                get(key) { return {result: storage.get(key)}; },
                put(value, key) { storage.set(key, value); return {}; },
                delete(key) { storage.delete(key); return {}; },
              };
            },
          };
          queueMicrotask(() => tx.oncomplete());
          return tx;
        }
      }};
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
  const context = {
    indexedDB, DOMException, Uint8Array,
    showOpenFilePicker: !persist ? undefined : picker || (async () => [handle]),
    NarrativeModel: { formatError: "Invalid GGUF", supportsSize: n => n === weights.size, headerBytes: 2 },
    ProjectNarrative: { topicLabels: () => ["Finance"], classificationPlan: checkHeader || ((header, size, labels) => {
      assert.deepEqual([...header], [0,2]);
      assert.equal(size, weights.size);
      assert.deepEqual(labels, ["Finance"]);
    }) },
    document: { createElement: () => ({
      handlers: {}, classList: { toggle() {} },
      setAttribute() {}, click() { return this.handlers.click?.(); },
      addEventListener(event, handler) { this.handlers[event] = handler; },
    }) },
  };
  const installer = vm.runInNewContext(
    readFileSync(file("../Sources/BYMYSELFCore/Resources/ModelActivity.js"), "utf8") + "\nModelInstaller;", context);
  const controls = {};
  const host = { append(...items) { for (const item of items) controls[item.className] = item; } };
  const unmount = installer.mount(host);
  const input = controls["install-file"];
  const choose = async selection => {
    await controls["install-model"].click();
    input.files = [selection];
    await input.handlers.change();
  };
  return { installer, storage, weights, handle, choose, unmount, install: controls["install-model"],
    remove: controls["remove-model"], state: controls["install-state"] };
}

test("a model installation persists only an authorized handle and rechecks permission before use", async () => {
  const {installer, handle, weights, storage, state, install, remove} = installerFixture();
  await installer.unlock();
  await install.click();
  assert.equal(installer.file, weights);
  assert.deepEqual([...storage.values()], [handle]);
  assert.match(state.textContent, /Installed.*linked/);
  installer.lock();
  assert.equal(installer.file, null);
  handle.access = "prompt";
  await installer.unlock();
  assert.equal(install.textContent, "Reconnect");
  assert.equal(handle.reads, 1);
  await install.click();
  assert.equal(await installer.resolve(), weights);
  handle.access = "denied";
  await assert.rejects(installer.resolve(), /Reconnect/);
  assert.equal(installer.file, null);
  assert.equal(handle.reads, 3);
  await remove.click();
  assert.equal(storage.size, 0);
  assert.equal(install.textContent, "Install model");
});

test("session installs reject invalid headers, share a local file, and clear on lock or removal", async () => {
  const {installer, weights, storage, choose, remove, state} = installerFixture({persist:false});
  await installer.unlock();
  await choose({size:1});
  assert.match(state.textContent, /Invalid GGUF/);
  assert.equal(installer.file, null);
  await choose(weights);
  assert.match(state.textContent, /this session/);
  assert.equal(await installer.resolve(), weights);
  assert.equal(storage.size, 0);
  await remove.click();
  assert.equal(installer.file, null);
  await choose(weights);
  installer.lock();
  await installer.unlock();
  assert.equal(installer.file, null);
  const bad = installerFixture({persist:false, checkHeader: () => { throw new Error("Wrong model"); }});
  await bad.installer.unlock();
  await bad.choose(bad.weights);
  assert.equal(bad.installer.file, null);
  assert.match(bad.state.textContent, /Invalid GGUF/);
});

test("closing the installer or locking rejects delayed model selection without storing a link", async () => {
  for (const close of ["unmount","lock"]) {
    let finish;
    const {installer, handle, storage, install, unmount} = installerFixture({
      picker: () => new Promise(resolve => { finish = resolve; }),
    });
    await installer.unlock();
    const opening = install.click();
    if (close === "unmount") unmount();
    else installer.lock();
    finish([handle]);
    await opening;
    assert.equal(handle.reads, 0);
    assert.equal(installer.file, null);
    assert.equal(storage.size, 0);
  }
});

test("blocked native picker falls back to explicit session installation", async () => {
  const result = installerFixture({picker: async () => { throw new DOMException("Denied", "SecurityError"); }});
  await result.installer.unlock();
  await result.install.click();
  assert.match(result.state.textContent, /blocked/);
  await result.choose(result.weights);
  assert.equal(result.installer.file, result.weights);
  assert.equal(result.storage.size, 0);
});

test("an empty review envelope cannot start a model call or overwrite an existing tag", async () => {
  const {fixture, element, calls, enter, choose, tick} = qwenWorkspaceFixture();
  await enter();
  choose({emptyEnvelope:true});
  const run = element("classify-one").dispatch("click");
  await tick();
  await run;
  assert.equal(calls.length, 0);
  assert.deepEqual(fixture.lastSaved.recordTags["0"], ["Engineering"]);
  assert.equal(fixture.lastSaved.recordTagEngines["0"], "qwen-skipped");
  const last = fixture.lastSaved.inferenceEvents.at(-1);
  assert.equal(last.skipped, true);
  assert.equal(last.invalidOutput, false);
  assert.equal(last.inputTokens, 0);
  assert.equal(last.outputTokens, 0);
  assert.match(element("inference-state").textContent, /^49 of 50/);
});

test("Claude progress and metadata cannot supply author roles to Full Import or manual imports", () => {
  const rows = lines(
    {type:"progress",cwd:"/private/ignored/tracker",message:{role:"user",content:"Hidden"}},
    {type:"system",message:{role:"assistant",content:"Hidden"}},
    {type:"summary",message:{role:"user",content:"Hidden"}},
    {isMeta:true,message:{role:"user",content:"Hidden"}},
    {type:"user",message:{role:"tool",content:"Hidden"}},
    {type:"assistant",message:{type:"thinking",content:"Hidden"}},
    {type:"user",uuid:"u",cwd:"/project/Acacia",message:{content:"First request"}},
    {type:"message",message:{role:"assistant",content:"Forwarded reply"}},
    {type:"forwarded",message:{type:"user",text:"Second request"}},
    {role:"assistant",message:{message:{content:"Nested reply"}}},
    {type:"assistant",message:{role:"user",content:"Quoted user words"}},
    {type:"message",role:"user",step:4,text:"Last request"});
  for (const kind of ["claudeCode","fullImport","genericFolder"]) {
    const parsed=core.parseFile(rows,kind,".jsonl");
    assert.deepEqual(Array.from(parsed.messages,r=>[r.role,r.text]),[
      ["user","First request"],["assistant","Forwarded reply"],["user","Second request"],
      ["assistant","Nested reply"],["assistant","Quoted user words"],["user","Last request"]]);
    assert.equal(parsed.projectHint,"Acacia");
    if (kind!=="genericFolder") assert.equal(parsed.messages[0].key,"u");
  }
});

test("Codex pairs adjacent copies, preserves legitimate repeats and refuses ambiguous cwd hints", async () => {
  const event={type:"event_msg",payload:{type:"user_message",message:"Continue."}};
  const response={type:"response_item",payload:{type:"message",role:"user",content:"Continue."}};
  const rows=[{type:"session_meta",payload:{cwd:"/workspace/Alpha/service"}},event,response,
    {type:"event_msg",payload:{type:"agent_message",message:"Which release?"}},response,
    {type:"turn_context",payload:{cwd:"/workspace/Alpha/service/"}}];
  const initial=core.parseFile(lines(...rows),"fullImport",".jsonl");
  assert.deepEqual(Array.from(initial.messages,m=>[m.text,m.key]),[["Continue.","2"],["Which release?","4"],["Continue.","5"]]);
  assert.equal(initial.projectHint,"service");
  for (const cwd of ["/workspace/Beta/service","/workspace/Alpha/render"]) {
    const update=core.parseFile(lines(...rows,{type:"turn_context",payload:{cwd}},event),"fullImport",".jsonl");
    assert.equal(update.mixedWorkspace,true);
    assert.equal(update.projectHint,undefined);
    assert.equal(update.messages.length,4);
    assert.equal(JSON.stringify(update).includes("Alpha"),false);
    for (let i=0;i<3;i++) assert.equal(await core.recordID("codex","rollout.jsonl",update.messages[i]),
      await core.recordID("codex","rollout.jsonl",initial.messages[i]));
  }
  const gap=Array.from({length:15},()=>({type:"response_item",payload:{type:"function_call_output"}}));
  assert.equal(core.parseFile(lines(event,...gap,response),"codex",".jsonl").messages.length,2);
  for (const cwd of ["/Users/Fictional","C:\\Users\\Fictional","/home/Fictional"])
    assert.equal(core.parseFile(lines({type:"session_meta",payload:{cwd}},event),"codex",".jsonl").projectHint,undefined);
});

test("Gemini replay keeps anonymous messages and alternate visible formats", () => {
  const rows=lines(
    {sessionId:"example",projectHash:"garden"},
    {id:"first",type:"user",content:[{text:"Prompt"}]},
    {type:"gemini",content:{text:"No id response"}},
    {id:"draft",type:"gemini",content:"Draft"},
    {$patch:{updates:[{id:"draft",content:[{thought:true,text:"Internal"},{text:"Revised answer"}]}]}},
    {id:"temp",type:"user",content:"Removed question"},
    {$rewindTo:"temp"},
    {role:"assistant",text:"Final reply"});
  for (const kind of ["geminiCLI","fullImport"])
    assert.deepEqual(Array.from(core.parseFile(rows,kind,".jsonl").messages,r=>[r.role,r.text]),
      [["user","Prompt"],["assistant","No id response"],["assistant","Revised answer"],["assistant","Final reply"]]);
});

test("Codex timestamp gaps preserve intentional repeats and ordinary adjacent pairs in either order deduplicate", () => {
  const event=(timestamp,message)=>({type:"event_msg",timestamp,payload:{type:"user_message",message}});
  const response=(timestamp,content)=>({type:"response_item",timestamp,payload:{type:"message",role:"user",content}});
  const rows=lines(
    event("2026-05-01T03:00:00Z","Continue."),
    response("2026-05-01T06:00:00Z","Continue."),
    event("2026-05-01T06:00:01Z","Continue."),
    event("2026-05-01T06:00:04Z","More details."),
    response("2026-05-01T06:00:04.002Z","More details."));
  for (const kind of ["codex","fullImport"])
    assert.deepEqual(Array.from(core.parseFile(rows,kind,".jsonl").messages,r=>[r.text,r.key]),
      [["Continue.","1"],["Continue.","2"],["More details.","4"]]);
});

test("Gemini session markers preserve message rows and a forwarded Claude record cannot change file type", () => {
  const metadata={sessionId:"run",projectHash:"demo"};
  const rows=lines(
    {...metadata,type:"user",id:"a",content:"Question"},
    {...metadata,type:"gemini",id:"b",content:[{type:"tool_result",text:"Hidden"},{text:"Answer"}]},
    {type:"message",message:{role:"user",content:"Follow-up"}});
  for (const kind of ["geminiCLI","fullImport"])
    assert.deepEqual(Array.from(core.parseFile(rows,kind,".jsonl").messages,r=>[r.role,r.text]),
      [["user","Question"],["assistant","Answer"],["user","Follow-up"]]);
  const mixed=lines(
    {...metadata,type:"user",uuid:"u",message:{content:"Retain the original request."}},
    {type:"event_msg",payload:{type:"agent_message",message:"Retain the reply."}});
  assert.deepEqual(Array.from(core.parseFile(mixed,"fullImport",".jsonl").messages,r=>[r.sourceKind,r.key]),
    [["claudeCode","u"],["codex","2"]]);
});
