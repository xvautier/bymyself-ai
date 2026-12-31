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
