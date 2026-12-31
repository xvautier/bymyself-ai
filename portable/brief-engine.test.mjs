import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// No DOM, text encoders, clocks, or platform bindings in the engine.
const source = new URL("../Sources/BYMYSELFCore/Resources/ProjectBriefEngine.js", import.meta.url);
const engine = vm.runInNewContext(readFileSync(source, "utf8") + "\nProjectBriefEngine;");
const project = { name: "Atlas", description: "Offline search and encrypted storage" };

function brief(records) {
  const run = engine.create(project);
  for (const [index, message] of records.entries()) run.add(message, index, message.conversation ?? index);
  const results = JSON.parse(JSON.stringify(run.finish()));
  assert.deepEqual(JSON.parse(JSON.stringify(run.finish())), results);
  return results.map(item => {
    assert.deepEqual(Object.keys(item).sort(), ["end", "index", "kind", "start"]);
    const { text } = records[item.index];
    assert.ok(item.start >= 0 && item.start < item.end && item.end <= text.length);
    return { ...item, quote: text.slice(item.start, item.end) };
  });
}

test("sorts by source time, preserving explicit reversals and separating suggestions from reports", () => {
  const records = [
    { role: "user", text: "Do not use cloud storage for Atlas.", timestamp: 2300 },
    { role: "user", text: "Can we validate the encrypted backup?", timestamp: null },
    { role: "assistant", text: "I recommend local storage instead.", timestamp: 2000 },
    { role: "user", text: "Use cloud storage for Atlas.", timestamp: 0 },
    { role: "transcript", text: "Atlas covers two separate research groups." },
    { role: "assistant", text: "The migration failed on the offline machine.", timestamp: 2300 },
  ];
  const result = brief(records);
  assert.deepEqual(result.map(x => x.kind), ["instruction", "proposal", "instruction", "report", "question", "context"]);
  assert.deepEqual(result.map(x => x.quote), [3, 2, 0, 5, 1, 4].map(index => records[index].text));
});

test("returns exact UTF-16 ranges across CRLF, non-BMP and combining text, including late evidence", () => {
  const first = "Use Café 🚀 for Atlas v1.3.";
  const second = "Do not delete the Cafe\u0301 backup yet!";
  const text = "🌕 " + "noise ".repeat(3500) + "\r\n   - " + first + "   " + second + "  ";
  const results = brief([{ role: "user", text }]);
  assert.deepEqual(results.map(item => item.quote), [first, second]);
  assert.equal(results[1].start, text.indexOf(second));
  assert.equal(results[1].end, text.indexOf(second) + second.length);
});

test("preserves wrapped negations, distinct versions and multiline paragraph boundaries", () => {
  const instructions = [
    "Do not\r\nship Atlas v1.0 until the audit passes.",
    "Ship Atlas v1.1 after the final review.",
    "Keep the public beta on v1.0",
  ];
  const results = brief([
    { role: "user", text: instructions.join("\r\n\r\n") },
    { role: "assistant", text: "Test results confirmed that all Atlas builds passed." },
    { role: "assistant", text: "If the releases failed, investigate the storage issue." },
  ]);
  assert.deepEqual(results.slice(0, 3).map(item => item.quote), instructions);
  assert.deepEqual(results.map(item => item.kind), ["instruction", "instruction", "instruction", "report", "context"]);
});

test("filters boilerplate, fenced code and quoted material, leaving repeated instructions once", () => {
  const message = [
    "# Build instructions", "", "Thanks for your help!", "> Use cloud storage for Atlas.", "```text",
    "Do not ship Atlas.", "```", "const store = createStorage();", "1. Keep the encrypted Atlas index offline.",
    "2. Please keep the encrypted Atlas index offline!", "I’ll check the current setup.",
  ].join("\n");
  const results = brief([{ role: "user", text: message }, { role: "assistant", text: message }]);
  assert.equal(results.length, 1);
  assert.equal(results[0].index, 0);
  assert.equal(results[0].kind, "instruction");
  assert.match(results[0].quote, /keep the encrypted Atlas index offline/i);
  assert.deepEqual(brief([]), []);
  assert.deepEqual(brief([{ role: "user", text: "    \n OK. \r\n" }]), []);
});

test("limits the result, retaining diverse topical evidence across map pages and crowded conversations", () => {
  const records = Array.from({ length: 820 }, (_, index) => ({
    role: "assistant", timestamp: index, conversation: 1,
    text: "The daily check passed on build " + index + ".",
  }));
  for (const index of [2, 241, 513, 819]) {
    records[index] = { role: "user", conversation: index, timestamp: index,
      text: "Keep Atlas offline search enabled for device " + index + "." };
  }
  records.push({ role: "user", text: "Do not enable Atlas offline search until the migration." });
  const result = brief(records);
  assert.ok(result.length <= 16);
  for (const index of [2, 241, 513, 819]) assert.ok(result.some(item => item.index === index));
  assert.equal(result.at(-1).index, 820);
  assert.deepEqual(brief(records), result);
});

test("arbitrary source text remains data and a lengthy condition cannot turn into a clipped instruction", () => {
  const text = [
    "Keep Atlas " + "very ".repeat(90) + "private unless the user expressly agrees.",
    "~~~js", "throw new Error('project text executed');", "~~~", "Can we publish the Atlas launch plan?",
  ].join("\n");
  assert.deepEqual(brief([{ text, role: "user" }]).map(item => item.quote), ["Can we publish the Atlas launch plan?"]);
});

function analyze(records) {
  const run = engine.create(project), replay = engine.create(project);
  for (const [index, record] of records.entries()) {
    const tuples = run.add(record, index, record.conversation ?? index);
    const cached = JSON.parse(JSON.stringify(tuples));
    assert.ok(replay.replay(record, index, record.conversation ?? index, cached));
  }
  const result = JSON.parse(JSON.stringify(run.summary()));
  assert.deepEqual(JSON.parse(JSON.stringify(replay.summary())), result);
  assert.deepEqual(JSON.parse(JSON.stringify(run.finish())), result.highlights.map(g => g.sources[0]));
  for (const group of [...result.highlights, ...result.timeline]) {
    assert.ok(group.count >= group.sources.length && group.sources.length > 0 && group.sources.length <= 5);
    for (const { index, start, end } of group.sources) {
      const source = records[index].text;
      assert.ok(start >= 0 && end <= source.length && start < end);
    }
  }
  return result;
}

test("a dated decision history preserves A to B to A, repeated directions and an undated tail", () => {
  const user = (text, timestamp) => ({ text, timestamp, role: "user" });
  const records = [
    user("Use the Atlas index.", 300),
    user("Use the Atlas index.", null),
    user("Please use the Atlas index!", 101),
    user("We switched to the remote catalog.", 200),
    user("Use the Atlas index.", 100),
    user("We rejected third-party indexing.", 400),
    user("We rejected third-party indexing."),
    user("We decided to keep our own index.", 500),
  ];
  const { timeline, omitted } = analyze(records);
  assert.equal(omitted, 0);
  assert.deepEqual(timeline.map(group => group.decision),
    ["direction", "reversal", "direction", "decision", "decision", "direction", "decision"]);
  assert.deepEqual(timeline.map(group => group.sources.map(s => s.index)), [[4, 2], [3], [0], [5], [7], [1], [6]]);
  assert.equal(timeline[0].count, 2);
});

test("only user directions and choices enter the history, and suggestions cannot corroborate them", () => {
  const records = [
    { role: "assistant", text: "We decided to adopt an encrypted database." },
    { role: "assistant", text: "Use the new Atlas index." },
    { role: "transcript", text: "Decision: keep the service online." },
    { role: "user", text: "Should we switch the index again?" },
    { role: "user", text: "I recommend the new Atlas index." },
    { role: "user", text: "Please consider whether to support a remote index." },
    { role: "user", text: "Use the new Atlas index." },
    { role: "user", text: "We haven't decided on local storage." },
    { role: "user", text: "If we rejected this we might miss the deadline." },
  ];
  const result = analyze(records);
  assert.deepEqual(result.timeline.map(group => group.sources.map(span => span.index)), [[6]]);
  assert.deepEqual(result.highlights.filter(g => g.decision).map(g => g.sources.map(s => s.index)), [[6]]);
  assert.ok(result.highlights.some(g => g.sources[0].kind === "proposal"));
});

test("grouping keeps modifiers, exact identifiers, numeric versions and negation distinct", () => {
  const instructions = [
    "Use Atlas_ID v1.0 in region 1.", "Use AtlasID v1.0 in region 1.",
    "Use AtlasId v1.0 in region 1.", "Use AtlasId v1.1 in region 1.",
    "Use AtlasId v1.1 in region 2.", "Use AtlasId v1.1 in region 2 only.",
    "Do not use AtlasId v1.1 in region 2 only.", "Don't use AtlasId v1.1 in region 2 only!",
  ];
  const records = instructions.map(text => ({ role: "user", text }));
  const result = analyze(records);
  assert.equal(result.timeline.length, 7);
  assert.equal(result.highlights.length, 7);
  for (const group of [result.timeline.at(-1), result.highlights.at(-1)]) {
    assert.equal(group.count, 2);
    assert.deepEqual(group.sources.map(s => records[s.index].text.slice(s.start, s.end)).sort(), instructions.slice(-2).sort());
  }
});

test("one long message retains independent, bounded chronological decisions beyond the highlight limit", () => {
  const text = Array.from({ length: 170 }, (_, index) => "Enable Atlas for device " + index + ".").join(" ");
  const { timeline, highlights, omitted } = analyze([{ role: "user", text }]);
  assert.equal(highlights.length, 16);
  assert.equal(timeline.length, 150);
  assert.equal(omitted, 20);
  const recorded = timeline.map(({ sources: [{ start, end }] }) => text.slice(start, end));
  assert.equal(recorded[0], "Enable Atlas for device 20.");
  assert.equal(recorded.at(-1), "Enable Atlas for device 169.");
});

test("undated overflow cannot displace a recent dated event", () => {
  const records = Array.from({ length: 170 }, (_, i) => ({
    role: "user", text: "Keep Atlas offline on device " + i + ".",
  }));
  records.push({ role: "user", text: "We switched to local storage.", timestamp: 42 });
  const { timeline, omitted } = analyze(records);
  assert.equal(omitted, 21);
  assert.equal(timeline.length, 150);
  assert.equal(timeline[0].sources[0].index, 170);
  assert.equal(timeline[1].sources[0].index, 21);
  assert.equal(timeline.at(-1).sources[0].index, 169);
});

test("repeated evidence counts every occurrence and exposes distinct source links, up to five", () => {
  const records = Array.from({ length: 9 }, (_, index) => ({
    text: index % 2 ? "Please keep the saved data offline!" : "Keep the saved data offline.",
    role: "user", timestamp: index,
  }));
  const result = analyze(records);
  for (const list of [result.highlights, result.timeline]) {
    assert.equal(list.length, 1);
    assert.equal(list[0].count, records.length);
    assert.equal(new Set(list[0].sources.map(s => s.index)).size, 5);
  }
});

test("the cache contains no words and rebinds positions after a reorder, with no partial invalid replay", () => {
  const message = { text: "Keep AtlasProjectX offline. We rejected the second payment service.", role: "user" };
  const builder = engine.create(project);
  const step = builder.scan(message, 99, 3).next();
  assert.equal(step.done, true);
  const cache = JSON.parse(JSON.stringify(step.value));
  assert.equal(cache.length, 2);
  assert.ok(!JSON.stringify(cache).includes("AtlasProjectX"));
  const replay = engine.create(project);
  for (const [i, replacement] of [[0, -1], [1, 1e5], [2, "question"], [3, 999], [4, "reversal"]]) {
    const bad = structuredClone(cache);
    bad[1][i] = replacement;
    assert.equal(replay.replay(message, 0, 1, bad), false);
  }
  assert.equal(replay.replay({ ...message, role: "assistant" }, 0, 1, cache), false);
  assert.equal(replay.replay(message, 0, 1, [cache[0], cache[0]]), false);
  assert.equal(replay.summary().highlights.length, 0);
  assert.equal(replay.summary().timeline.length, 0);
  assert.equal(replay.replay(message, 0, 1, cache), true);
  assert.deepEqual(Array.from(replay.summary().timeline, g => g.sources[0].index), [0, 0]);
});

test("a saturated record reports all omissions and requests a rescan instead of dropping overflow silently", () => {
  const builder = engine.create(project);
  const message = { role: "user", text: Array.from({ length: 550 }, (_, i) => "Use Atlas target " + i + ".").join(" ") };
  const tuples = builder.add(message, 0, 0);
  assert.equal(tuples.length, 512);
  assert.equal(builder.summary().omitted, 400);
  assert.equal(builder.summary().timeline.length, 150);
  assert.equal(engine.create(project).replay(message, 0, 0, tuples), false);
});
