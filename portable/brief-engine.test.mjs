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
