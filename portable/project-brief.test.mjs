import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const resources = new URL("../Sources/BYMYSELFCore/Resources/", import.meta.url);
const source = ["ProjectMembership", "ProjectBriefEngine", "ProjectBrief", "ProjectBriefView"]
  .map(name => readFileSync(new URL(name + ".js", resources), "utf8")).join("\n");

const project = { id: "2A7647BF-BA1F-4351-B9D2-4735538787D2", name: "Atlas", description: "Offline backups" };
const sourceID = "8C938424-7B88-47D2-9B87-7CAB77B57909";
const signal = new AbortController().signal;
const projectKey = project.id.toLowerCase();
const id = sourceID.toLowerCase();
const quote = "Do not\r\nship the Cafe\u0301 backup 📁 until the audit passes.";
const prefix = "```\r\n" + quote + "\r\n```\r\n" + "💡".repeat(80000) + "\r\n\r\n- ";

function fixture() {
  const message = (id, text, extra) =>
    ({ id, sourceID, role: "user", sourceName: "Test source", relativePath: "test/session.jsonl", text, ...extra });
  const records = [
    message("intro", "Can we test the Atlas backup?"),
    message("private", "Keep this confidential Atlas secret.", { sourceID: project.id }),
    message("other", "Use the unfiled backup instead.", { relativePath: "" }),
    ...Array.from({ length: 250 }, (_, index) => message("f" + index, "OK.")),
    message("late", prefix + quote, { timestamp: 42000 }),
    message("manual", "I recommend keeping Atlas offline.", { role: "assistant", relativePath: "" }),
  ];
  return { projects: [project], records, recordProjects: { intro: [projectKey], private: [projectKey] },
    projectEvidenceOverrides: { [projectKey]: {
      [projectKey + ":path:test/session.jsonl"]: false, [id + ":record:manual"]: true,
    } } };
}

function runtime(options = {}) {
  return vm.runInNewContext(source + "\n({ProjectBrief, ProjectBriefView})",
    { TextEncoder, crypto: webcrypto, performance, setTimeout, AbortController, DOMException, ...options });
}

test("citations use complete, curated threads and exact UTF-16 spans, regardless of pagination", async () => {
  const data = fixture();
  const { ProjectBrief } = runtime();
  const original = JSON.stringify(data);
  const citations = await ProjectBrief.generate(data, project, signal);
  assert.equal(JSON.stringify(data), original);
  assert.deepEqual(Array.from(citations, c => c.recordID), ["late", "intro", "manual"]);
  assert.deepEqual(Array.from(citations, c => c.kind), ["instruction", "question", "proposal"]);
  const hit = await ProjectBrief.resolve(citations[0], data);
  assert.equal(hit.start, prefix.length);
  assert.equal(hit.record.text.slice(hit.start, hit.end), quote);
  assert.equal(hit.conversation.length, 252);
  assert.equal(hit.conversation.at(-1), hit.record);
  assert.equal((await ProjectBrief.resolve(citations[2], data)).conversation.length, 1);
  assert.equal((await ProjectBrief.generate({ ...data, projects: [] }, project, signal)).length, 0);
});

test("exclude, delete, edit and stale ranges invalidate citations, even if the quote remains", async () => {
  const data = fixture();
  const { ProjectBrief } = runtime();
  const [citation] = await ProjectBrief.generate(data, project, signal);
  const updated = change => ({ ...data, records: data.records.map(r => r.id === "late" ? { ...r, ...change } : r) });
  assert.equal((await ProjectBrief.resolve(citation, { ...data, records: [...data.records].reverse() })).record.id, "late");
  for (const current of [
    { ...data, projects: [] }, { ...data, projects: [{ ...project, name: "Another name" }] },
    { ...data, recordProjects: {} }, { ...data, records: data.records.slice(0, -2) },
    { ...data, projectEvidenceOverrides: { [projectKey]: { [id + ":path:test/session.jsonl"]: false } } },
    updated({ timestamp: 99 }), updated({ text: prefix + quote + " changed" }),
    updated({ role: "assistant" }), updated({ sourceID: project.id }), updated({ relativePath: "" }),
  ]) assert.equal(await ProjectBrief.resolve(citation, current), null);
  assert.equal(await ProjectBrief.resolve({ ...citation, end: citation.end - 1 }, data), null);
  assert.equal(await ProjectBrief.resolve(citation, null), null);
  data.records.splice(-2, 1);
  assert.equal(await ProjectBrief.resolve(citation, data), null);
});

test("large projects yield to lock and discard work", async () => {
  const controller = new AbortController();
  let now = 0;
  const { ProjectBrief } = runtime({
    performance: { now: () => ++now },
    setTimeout: resume => { controller.abort(); resume(); },
  });
  await assert.rejects(ProjectBrief.generate(fixture(), project, controller.signal), { name: "AbortError" });
});

test("one long message can be cancelled before the entire transcript is processed", async () => {
  const controller = new AbortController();
  const { ProjectBrief } = runtime({
    performance: { now: (() => { let now = 0; return () => now += 5; })() },
    setTimeout: resume => { controller.abort(); resume(); },
  });
  const data = fixture();
  data.records = [{ ...data.records[0], text: "Please run the backup tests. ".repeat(2000) }];
  await assert.rejects(ProjectBrief.generate(data, project, controller.signal), { name: "AbortError" });
});

test("the source view renders text literally, highlights only the cited range and clears on lock", async () => {
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.handlers = {};
    }
    setAttribute() {}
    addEventListener(type, action) { this.handlers[type] = action; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    showModal() { this.open = true; }
    close() { this.open = false; this.handlers.close(); }
    focus() {}
    scrollIntoView() { this.scrolled = true; }
    find(fn) { return fn(this) ? this : this.children.map(item => item.find?.(fn)).find(Boolean); }
  }
  const { ProjectBriefView } = runtime({ document: { createElement: tag => new Element(tag) } });
  const dialog = new Element("dialog");
  const view = ProjectBriefView(dialog);
  const data = fixture();
  data.records.at(-2).text += "\n\n<img src='https://example.invalid/test'>";
  await view.open(data, project);
  await dialog.find(n => n.className === "brief-source").handlers.click();
  const mark = dialog.find(n => n.tag === "mark");
  assert.equal(mark.textContent, quote);
  assert.ok(mark.scrolled);
  assert.deepEqual(dialog.find(n => n.children.includes(mark)).children, [prefix, mark, "\n\n<img src='https://example.invalid/test'>"]);
  view.clear();
  assert.equal(dialog.open, false);
  assert.equal(dialog.children.length, 0);
  const pending = view.open(data, project);
  view.clear();
  await pending;
  assert.equal(dialog.children.length, 0);
});

function decisionData() {
  const messages = [
    ["Use the Atlas index 📁.", 10],
    ["Please use the Atlas index 📁!", 20],
    ["We switched to the Atlas archive instead.", 30],
    ["Use the Atlas index 📁.", 40],
    ["Use the Atlas index 📁.", 50, "assistant"],
    ["Should we change our approach?", null],
  ];
  const records = messages.map(([text, timestamp, role = "user"], i) => ({
    id: "msg" + i, role, sourceID, sourceName: "Example", relativePath: "thread-" + i, text, timestamp,
  }));
  return { projects: [project], records, recordProjects: Object.fromEntries(records.map(r => [r.id, [project.id]])) };
}

const plain = value => JSON.parse(JSON.stringify(value));

test("updates only altered messages and recomputes chronological groups with exact source variants", async () => {
  const { ProjectBrief } = runtime();
  const data = decisionData();
  const first = await ProjectBrief.build(data, project, signal);
  assert.deepEqual(plain(first.stats), { first: true, added: 6, changed: 0, reused: 0, removed: 0 });
  assert.deepEqual(plain(first.timeline.map(g => [g.decision, g.count])),
    [["direction", 2], ["reversal", 1], ["direction", 1]]);
  assert.equal(first.highlights.find(g => g.decision === "direction").count, 3);
  for (const citation of first.timeline[0].sources) {
    const source = await ProjectBrief.resolve(citation, data);
    assert.equal(source.record.text.slice(source.start, source.end), citation.quote);
  }

  const saved = ProjectBrief.remember(data, project, first.cache);
  const current = { ...saved, records: [...saved.records].reverse() };
  const unchanged = await ProjectBrief.build(current, project, signal);
  assert.equal(unchanged.stats.reused, 6);
  assert.deepEqual(unchanged.timeline, first.timeline);
  const [question, assistant, restored, replacement, second, initial] = current.records;
  current.records = [restored, replacement, second, initial,
    { ...assistant, role: "user", text: "We chose to use the Atlas index.", timestamp: 60 },
    { ...question, id: "new", relativePath: initial.relativePath, text: "Use encrypted storage too." }];
  current.projectEvidenceOverrides = { [projectKey]: { [id + ":path:" + second.relativePath]: false } };
  const update = await ProjectBrief.build(current, project, signal);
  assert.deepEqual(plain(update.stats), { first: false, added: 1, changed: 1, reused: 3, removed: 2 });
  const fresh = await ProjectBrief.build({ ...current, projectBriefCache: undefined }, project, signal);
  for (const key of ["timeline", "highlights", "omitted", "cache"]) assert.deepEqual(update[key], fresh[key]);
  assert.equal(await ProjectBrief.resolve(first.timeline[0].sources[1], current), null);
  assert.equal(update.timeline.at(-1).sources[0].recordID, "new");
  const cached = ProjectBrief.remember(current, project, update.cache);
  const newer = { ...project, description: "Different search terms" };
  const retagged = await ProjectBrief.build({ ...cached, projects: [newer] }, newer, signal);
  assert.equal(retagged.stats.reused, 0);
  assert.equal(retagged.stats.changed, 5);
  assert.equal((await ProjectBrief.build(cached, project, signal)).stats.removed, 0);
});

test("an invalid or incompatible index is rebuilt and cancellation never commits partial results", async () => {
  const { ProjectBrief } = runtime();
  const data = decisionData();
  const initial = await ProjectBrief.build(data, project, signal);
  const indexed = ProjectBrief.remember(data, project, initial.cache);
  initial.cache.entries.msg0.spans[0][1] += 500;
  const fixed = await ProjectBrief.build(indexed, project, signal);
  assert.equal(fixed.stats.changed, 1);
  assert.equal(fixed.stats.reused, 5);
  assert.deepEqual(fixed.timeline, initial.timeline);
  initial.cache.version++;
  const upgraded = await ProjectBrief.build(indexed, project, signal);
  assert.equal(upgraded.stats.reused, 0);
  assert.deepEqual(upgraded.timeline, initial.timeline);
  const before = JSON.stringify(indexed);
  const controller = new AbortController();
  const building = ProjectBrief.build(indexed, project, controller.signal);
  controller.abort();
  await assert.rejects(building, { name: "AbortError" });
  assert.equal(JSON.stringify(indexed), before);
});

test("encrypted owner vault reuses the index after unlock and prunes exclusions and deleted projects", async () => {
  const directory = new URL(".", import.meta.url);
  const kdf = readFileSync(new URL("core.js", directory), "utf8");
  const loader = kdf.includes("vaultArgon2id")
    ? readFileSync(new URL("VaultKDF.js", resources), "utf8").replace("{{ARGON2_WASM}}",
      readFileSync(new URL("VaultKDF.wasm", resources)).toString("base64")) : "";
  const { ProjectBrief, vaultCore } = vm.runInNewContext(
    loader + "\n" + kdf + "\n" + source + "\n({ ProjectBrief, vaultCore })",
    { TextEncoder, TextDecoder, Uint8Array, crypto: webcrypto, atob, btoa, performance, setTimeout, AbortController, DOMException });
  const reader = '<template id="vault-payload"></template>';
  const password = "synthetic cache fixture only";
  const { key, salt, data } = await vaultCore.newVault(password);
  Object.assign(data, decisionData());
  const initial = await ProjectBrief.build(data, project, signal);
  const stored = ProjectBrief.remember(data, project, initial.cache);
  assert.doesNotMatch(JSON.stringify(stored.projectBriefCache), /Atlas|📁|thread-/);
  const html = await vaultCore.sealVault(stored, key, salt, reader);
  assert.doesNotMatch(html, /msg0|Atlas|📁|thread-|projectBriefCache/);
  const unlocked = (await vaultCore.openVault(html, password)).data;
  const restored = await ProjectBrief.build(unlocked, project, signal);
  assert.deepEqual(restored.timeline, initial.timeline);
  assert.equal(restored.stats.reused, 6);
  unlocked.projectEvidenceOverrides = { [projectKey]: { [id + ":path:thread-0"]: false } };
  unlocked.records.splice(1, 1);
  const edited = await vaultCore.sealVault(unlocked, key, salt, reader);
  const pruned = (await vaultCore.openVault(edited, password)).data;
  assert.doesNotMatch(JSON.stringify(pruned.projectBriefCache), /msg0|msg1/);
  const updated = await ProjectBrief.build(pruned, project, signal);
  assert.equal(updated.stats.removed, 2);
  assert.equal(updated.stats.reused, 4);
  pruned.projects = [];
  const removed = await vaultCore.sealVault(pruned, key, salt, reader);
  assert.equal((await vaultCore.openVault(removed, password)).data.projectBriefCache, undefined);
});
