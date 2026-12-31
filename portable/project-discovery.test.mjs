import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const resources = new URL("../Sources/BYMYSELFCore/Resources/", import.meta.url);
const code = ["ProjectMembership", "ProjectBriefEngine", "ProjectBrief", "ProjectDiscoveryEngine", "ProjectDiscovery"]
  .map(name => readFileSync(new URL(name + ".js", resources), "utf8")).join("\n");

function runtime(bindings = {}) {
  return vm.runInNewContext(code + "\n({ ProjectDiscovery, ProjectBrief, ProjectMembership })",
    { crypto: webcrypto, DOMException, TextEncoder, performance, setTimeout, ...bindings });
}

const ids = data => data.projects.map(p => p.id);
const topic = (items, label) => items.find(item => item.label.toLowerCase() === label);

test("the offline example distinguishes shared knowledge from personal experience and supports scoping", async () => {
  const { ProjectDiscovery, ProjectBrief } = runtime();
  const data = ProjectDiscovery.sample();
  const before = JSON.stringify(data);
  const selected = ids(data);
  const report = await ProjectDiscovery.build(data, selected);
  assert.equal(report.projectCount, 3);
  assert.equal(report.conversationCount, 6);
  assert.equal(topic(report.knowledge, "soil moisture").projectCount, 3);
  assert.equal(topic(report.knowledge, "rainwater collection").projectCount, 2);
  assert.equal(topic(report.expertise, "soil moisture"), undefined);
  const work = topic(report.expertise, "drip irrigation");
  assert.equal(work.projectCount, 3);
  assert.equal(new Set(work.sources.map(s => s.key)).size, 3);
  assert.ok(work.sources.every(s => s.role === "user" && s.kind === "practice"));
  for (const group of [...report.knowledge, ...report.expertise]) {
    for (const citation of group.sources) {
      const hit = await ProjectBrief.resolve(citation, data);
      assert.equal(hit.record.text.slice(hit.start, hit.end), citation.quote);
      assert.ok(selected.includes(citation.project.id));
    }
  }
  const lastTwo = await ProjectDiscovery.build(data, selected.slice(1).map(id => id.toUpperCase()));
  assert.equal(lastTwo.projectCount, 2);
  assert.equal(lastTwo.conversationCount, 4);
  assert.equal(topic(lastTwo.knowledge, "rainwater collection"), undefined);
  assert.ok(!JSON.stringify(lastTwo).includes(data.projects[0].name));
  const repeated = await ProjectDiscovery.build(data, [selected[0], selected[0], "absent"]);
  assert.equal(repeated.knowledge.length + repeated.expertise.length, 0);
  assert.equal(JSON.stringify(data), before);
});

test("one source filed twice and copied messages cannot inflate expertise", async () => {
  const { ProjectDiscovery, ProjectMembership } = runtime();
  const data = ProjectDiscovery.sample();
  const [one, two] = data.projects;
  data.records = data.records.slice(0, 1);
  data.recordProjects = { [data.records[0].id]: [one.id, two.id] };
  const single = await ProjectDiscovery.build(data, ids(data));
  assert.equal(single.conversationCount, 1);
  assert.equal(single.expertise.length + single.knowledge.length, 0);
  const copy = { ...data.records[0], id: "copy", relativePath: "another-file.jsonl" };
  data.records.push(copy);
  data.recordProjects.copy = [two.id];
  const duplicate = await ProjectDiscovery.build(data, ids(data));
  assert.equal(duplicate.conversationCount, 2);
  assert.equal(duplicate.knowledge.length + duplicate.expertise.length, 0);

  const distinct = { ...copy, text: "I repaired the drip irrigation lines in the greenhouse." };
  data.records[1] = distinct;
  const independent = await ProjectDiscovery.build(data, ids(data));
  assert.equal(topic(independent.expertise, "drip irrigation").projectCount, 2);
  // An exclusion overrides earlier assignments even for a multi-project thread.
  const filtered = { ...data, projectEvidenceOverrides: { [two.id]: { [ProjectMembership.conversationKey(distinct)]: false } } };
  assert.equal((await ProjectDiscovery.build(filtered, ids(data))).expertise.length, 0);
});

test("only selected conversation text reaches extraction and citations survive reordering but reject edits", async () => {
  const { ProjectDiscovery, ProjectBrief, ProjectMembership } = runtime();
  const data = ProjectDiscovery.sample();
  const [first, second] = data.projects;
  const one = data.records[0], two = data.records[4];
  const quote = "I repaired drip irrigation for the Cafe\u0301 planters 🌱.";
  const prefix = "> " + quote + "\n\n" + "🌱".repeat(75000) + "\n\n- ";
  const late = { ...one, id: "late", text: prefix + quote };
  const excluded = { ...two, id: "excluded", relativePath: "hidden", get text() { throw Error("Excluded record read"); } };
  const outside = { ...two, id: "outside", relativePath: "private" };
  Object.defineProperty(outside, "text", { get: () => { throw Error("Unselected record read"); } });
  const filler = Array.from({ length: 260 }, (_, i) => ({ ...one, id: "empty" + i, text: "OK." }));
  data.records = [{ ...one, text: "First turn." }, two, ...filler, excluded, outside, late];
  data.recordProjects = { [one.id]: [first.id], excluded: [second.id], outside: [data.projects[2].id] };
  data.projectEvidenceOverrides = { [second.id]: {
    [ProjectMembership.conversationKey(two)]: true, [ProjectMembership.conversationKey(excluded)]: false,
  } };
  const result = await ProjectDiscovery.build(data, [first.id, second.id]);
  const hit = topic(result.expertise, "drip irrigation").sources.find(source => source.recordID === "late");
  assert.equal(hit.quote, quote);
  assert.equal(hit.start, prefix.length);
  const restored = await ProjectBrief.resolve(hit, { ...data, records: [...data.records].reverse() });
  assert.equal(restored.record, late);
  assert.equal(restored.conversation.length, 262);
  assert.equal(await ProjectBrief.resolve(hit, { ...data, projects: [second] }), null);
  assert.equal(await ProjectBrief.resolve(hit, { ...data, recordProjects: {} }), null);
  assert.equal(await ProjectBrief.resolve(hit, { ...data, records: data.records.slice(0, -1) }), null);
  late.text += " An edit outside the cited words.";
  assert.equal(await ProjectBrief.resolve(hit, data), null);
});

test("a lock aborts discovery during a long single message, without returning partial topics", async () => {
  const controller = new AbortController();
  let now = 0;
  const { ProjectDiscovery } = runtime({
    performance: { now: () => now += 3 }, setTimeout: resume => { controller.abort(); resume(); },
  });
  const data = ProjectDiscovery.sample();
  data.records = [data.records[0], data.records[4]];
  data.records[0].text = "I installed drip irrigation in the garden. ".repeat(2500);
  await assert.rejects(ProjectDiscovery.build(data, ids(data), controller.signal), { name: "AbortError" });
  await assert.rejects(ProjectDiscovery.build(data, ids(data), controller.signal), { name: "AbortError" });
});
