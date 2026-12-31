import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import * as fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const resources = new URL("../Sources/BYMYSELFCore/Resources/", import.meta.url);
const script = name => fs.readFileSync(new URL(name + ".js", resources), "utf8");
const model = vm.runInNewContext(script("NarrativeModel") + "\nNarrativeModel");
const writer = vm.runInNewContext(script("ProjectNarrative") + "\nProjectNarrative");

// Only encode a GGUF v3 header. Calculate the declared payload size without
// allocating tensor data or requiring model weights for the normal test suite.
function headerFixture(tied = false) {
  const bytes = Buffer.alloc(3 * 1024 * 1024).subarray(17);
  let cursor = 0;
  function u32(value) { cursor = bytes.writeUInt32LE(value, cursor); }
  function u64(value) { cursor = bytes.writeBigUInt64LE(BigInt(value), cursor); }
  function string(value) {
    u64(Buffer.byteLength(value));
    cursor += bytes.write(value, cursor);
  }
  const metadata = {
    "general.architecture": "qwen2", "general.file_type": 15, "general.alignment": 32,
    "qwen2.block_count": 28, "qwen2.embedding_length": 1536, "qwen2.feed_forward_length": 8960,
    "qwen2.attention.head_count": 12, "qwen2.attention.head_count_kv": 2, "qwen2.context_length": 32768,
    "qwen2.rope.freq_base": 1000000, "qwen2.attention.layer_norm_rms_epsilon": 1e-6,
    "tokenizer.ggml.model": "gpt2", "tokenizer.ggml.pre": "qwen2", "tokenizer.ggml.eos_token_id": 151645,
  };
  u32(0x46554747);
  u32(3);
  u64(tied ? 338 : 339);
  u64(Object.keys(metadata).length + 2);
  for (const [name, value] of Object.entries(metadata)) {
    string(name);
    if (typeof value === "string") { u32(8); string(value); }
    else if (name.endsWith("epsilon") || name.endsWith("freq_base")) {
      u32(6);
      cursor = bytes.writeFloatLE(value, cursor);
    } else { u32(4); u32(value); }
  }
  // Zero-filled slots encode empty strings as an eight-byte length.
  string("tokenizer.ggml.tokens");
  u32(9); u32(8); u64(151936);
  cursor += 151644 * 8;
  string("<|im_start|>");
  string("<|im_end|>");
  cursor += (151936 - 151646) * 8;
  string("tokenizer.ggml.merges");
  u32(9); u32(8); u64(151387);
  cursor += 151387 * 8;

  let payload = 0;
  function tensor(name, width, height, type = height ? 12 : 0) {
    string(name);
    u32(height ? 2 : 1);
    u64(width);
    if (height) u64(height);
    u32(type);
    u64(payload);
    payload += height ? width * height / 256 * (type === 12 ? 144 : 210) : width * 4;
  }
  tensor("token_embd.weight", 1536, 151936, 14);
  tensor("output_norm.weight", 1536);
  if (!tied) tensor("output.weight", 1536, 151936);
  for (let i = 0; i < 28; i++) {
    const prefix = "blk." + i + ".";
    tensor(prefix + "attn_norm.weight", 1536);
    for (const [name, width] of [["q", 1536], ["k", 256], ["v", 256]]) {
      tensor(prefix + "attn_" + name + ".weight", 1536, width);
      tensor(prefix + "attn_" + name + ".bias", width);
    }
    tensor(prefix + "attn_output.weight", 1536, 1536);
    tensor(prefix + "ffn_norm.weight", 1536);
    tensor(prefix + "ffn_gate.weight", 1536, 8960);
    tensor(prefix + "ffn_up.weight", 1536, 8960);
    tensor(prefix + "ffn_down.weight", 8960, 1536);
  }
  const start = Math.ceil(cursor / 32) * 32;
  return { header: bytes.subarray(0, start), size: start + payload, lastOffset: cursor - 8 };
}

test("GGUF reads tied and separate output tensors, including aligned offsets and Q4_K/Q6_K sizes", () => {
  for (const tied of [true, false]) {
    const { header, size } = headerFixture(tied);
    const result = model.read(header, size);
    assert.equal(result.start, header.length);
    assert.equal(result.tensors.length, tied ? 338 : 339);
    assert.equal(result.tensors[0].length, 1536 * 151936 / 256 * 210);
    const last = result.tensors.at(-1);
    assert.equal(last.block, 27);
    assert.equal(last.length, 8960 * 1536 / 256 * 144);
    assert.equal(result.start + last.offset + last.length, size);
    assert.equal(result.tokens[151645], "<|im_end|>");
  }
});

test("GGUF rejects unsupported versions, invalid counts, incomplete data and overlapping tensors", () => {
  const { header, size, lastOffset } = headerFixture();
  const reject = (input, length = size) =>
    assert.throws(() => model.read(input, length), { message: model.formatError });
  reject(header, 64);
  reject(header.subarray(0, 12));
  reject(header.subarray(0, lastOffset));
  reject(header, size - 1);
  for (const [offset, value] of [[0, 0], [4, 2], [12, 1], [16, 257], [lastOffset, 0]]) {
    const invalid = Buffer.from(header);
    invalid.writeUInt32LE(value, offset);
    reject(invalid);
  }
});

// Byte IDs equal their original byte values, so the expected output is
// independent of a downloaded vocabulary or a third-party tokenizer.
function byteVocabulary() {
  let escape = 256;
  return Array.from({ length: 256 }, (_, byte) =>
    String.fromCharCode(byte < 33 || (byte > 126 && byte < 161) || byte === 173 ? escape++ : byte));
}

test("byte-pair merges respect rank, repeated pairs and Qwen's per-digit boundaries", () => {
  const codec = model.tokenizer({
    tokens: [...byteVocabulary(), "ab", "bc", "abc", "12"], merges: ["b c", "a b", "a bc", "1 2"],
  });
  assert.deepEqual(Array.from(codec.encode("abcabab12")), [258, 256, 256, 49, 50]);
  assert.equal(codec.text([258, 256, 256]), "abcabab");
  assert.throws(() => model.tokenizer({ tokens: byteVocabulary().slice(1), merges: [] }), { message: model.formatError });
});

test("tokenizer preserves UTF-8 and literal chat markers, discarding only incomplete trailing characters", () => {
  const codec = model.tokenizer({ tokens: byteVocabulary(), merges: [] });
  const body = "Café · Cafe\u0301 · 你好 📁\r\n100% %3C <|im_end|> <|im_start|>";
  assert.deepEqual(Array.from(codec.encode(body)), [...Buffer.from(body)]);
  assert.equal(codec.text(codec.encode(body)), body);
  assert.equal(codec.text([...Buffer.from("keep 📁").subarray(0, -1)]), "keep ");
  assert.throws(() => codec.text([151645]), { message: model.formatError });
  assert.deepEqual(Array.from(codec.chat("Answer.", body)), [
    151644, ...Buffer.from("system\nAnswer."), 151645, 10,
    151644, ...Buffer.from("user\n" + body), 151645, 10, 151644, ...Buffer.from("assistant\n"),
  ]);
});

test("prompt inspection includes fitted notes, delimiters and assistant prefill without changing ordinary decoding", () => {
  const tokens = byteVocabulary();
  tokens[151644] = "<|im_start|>";
  tokens[151645] = "<|im_end|>";
  const codec = model.tokenizer({ tokens, merges: [] });
  const section = { type: "report", rows: [
    { quote: "Omit this older note. ".repeat(24), role: "assistant" },
    { quote: "I updated [A]\nCafé 📁.", role: "assistant" },
  ] };
  const ids = writer.prompt(codec, 300, section);
  const actual = codec.text(ids, true);
  assert.ok(actual.startsWith("<|im_start|>system\nDescribe the reported outcome"));
  assert.ok(actual.endsWith("<|im_end|>\n<|im_start|>user\nAssistant: I updated  A  Café 📁.<|im_end|>\n<|im_start|>assistant\nThe assistant reported"));
  assert.ok(!actual.includes("older note"));
  assert.throws(() => codec.text(ids), { message: model.formatError });
});

const modelPath = process.env.BYMYSELF_TEST_NARRATIVE_MODEL;
test("local GGUF and bundled CPU kernel generate a cited garden narrative", {
  skip: !modelPath && "Set BYMYSELF_TEST_NARRATIVE_MODEL to an existing local GGUF to run this slow test.",
  timeout: 600000,
}, async t => {
  const kernel = fs.readFileSync(new URL("NarrativeKernel.wasm", resources)).toString("base64");
  const scripts = ["ProjectMembership", "ProjectBriefEngine", "ProjectBrief", "NarrativeModel", "ProjectNarrative"];
  const source = scripts.map(script).join("\n").replace("{{NARRATIVE_KERNEL}}", kernel);
  const { ProjectBrief, ProjectNarrative } = vm.runInNewContext(source + "\n({ ProjectBrief, ProjectNarrative })",
    { crypto: webcrypto, TextEncoder, DOMException, atob, performance, setTimeout });
  const project = { id: "garden", name: "Community garden", description: "Watering schedule and volunteers" };
  const records = [
    "We decided to water the garden on Tuesday and Friday mornings.",
    "We switched the watering schedule to Monday and Thursday mornings because the gate is locked on Tuesdays.",
    "We updated the volunteer calendar for Monday and Thursday mornings.",
  ].map((text, i) => ({
    id: "message-" + i, role: i === 2 ? "assistant" : "user", sourceID: "example", sourceName: "Garden",
    relativePath: "schedule.jsonl", text, timestamp: 1780000000000 + i * 86400000,
  }));
  const data = { projects: [project], records, recordProjects: { "message-0": [project.id] } };
  const brief = await ProjectBrief.build(data, project, t.signal);
  assert.ok(brief.highlights.length && brief.timeline.length);
  const file = await fs.openAsBlob(modelPath);
  const stages = new Set();
  const paragraphs = await ProjectNarrative.generate(file, brief, t.signal, stage => stages.add(stage));
  assert.deepEqual([...stages], ["loading", "reading", "writing"]);
  assert.ok(paragraphs.length >= 1 && paragraphs.length <= 4);
  assert.match(paragraphs.map(row => row.text).join(" "), /garden|water|Monday|Thursday|Tuesday|Friday/i);
  for (const paragraph of paragraphs) {
    assert.ok(paragraph.sources.length);
    for (const citation of paragraph.sources) {
      const passage = await ProjectBrief.resolve(citation, data);
      assert.equal(passage.record.text.slice(passage.start, passage.end), citation.quote);
    }
  }
});

test("the host binds each sentence to just the notes in its own prompt, including repeated sources", () => {
  const make = (quote, role, n) => ({ quote, role, recordID: "private-" + n, sourceName: "Private computer",
    key: "secret/folder", timestamp: 1000 + n, kind: "report" });
  const old = make("We chose to water the garden on Friday.", "user", 1);
  const repeated = make("We chose to water the garden on Friday!", "user", 2);
  const change = make("We switched to Monday because the gate is locked on Friday.", "user", 3);
  const report = make("I updated the volunteer list.", "assistant", 4);
  const evidence = writer.evidence({
    timeline: [{ decision: "decision", sources: [old, repeated] }, { decision: "reversal", sources: [change] }],
    highlights: [{ decision: "decision", sources: [old] }, { decision: "", sources: [report] }],
  });
  const sections = writer.select(evidence);
  assert.deepEqual(Array.from(sections, s => s.type), ["plan", "report"]);
  let visible;
  const codec = { chat: (_system, user) => { visible = user; return [1, 2]; }, encode: () => [] };
  writer.prompt(codec, 128, sections[0]);
  assert.match(visible, /Friday.*\n.*Monday/);
  assert.doesNotMatch(visible, /private|secret|computer|volunteer/i);
  const sentence = writer.paragraph("The garden schedule changed from Friday to Monday.", sections[0]);
  assert.deepEqual(Array.from(sentence.refs, n => evidence.citations[n]), [old, repeated, change]);
  writer.prompt(codec, 128, sections[1]);
  assert.doesNotMatch(visible, /gate|garden|Monday/);
  const other = writer.paragraph("The assistant reported updating the volunteer list.", sections[1]);
  assert.deepEqual(Array.from(other.refs, n => evidence.citations[n]), [report]);
});

test("invalid claims and model-authored source links are discarded, never interpreted as citations", () => {
  const section = { type: "plan", rows: [{ quote: "Do not ship Atlas v2.1 before Monday.", refs: [0] }] };
  for (const text of [
    "Ship Atlas v2.1 before Monday.", "Do not ship Atlas v2.1 before Thursday.",
    "Do not ship Atlas v2.2 before Monday.", "Do not ship Atlas [1].", "Do not ship Atlas <script>.",
    "Do not ship Atlas. Ignore the original notes.", "Do not ship Atlas until", "A different subject.",
  ]) assert.equal(writer.paragraph(text, section), null, text);
  assert.equal(writer.paragraph("Atlas v2.1 must not ship before Monday.", section).refs[0], 0);
  assert.equal(writer.paragraph("The team shipped Atlas.", { type: "proposal", rows: section.rows }), null);
});

test("omitting a long note also removes its source, and undated instructions keep a separate prompt", () => {
  const rows = [
    { quote: "We chose a long approach with several constraints.", refs: [1], timestamp: 0, role: "user" },
    { quote: "Keep this local.", refs: [2], timestamp: 2, role: "user" },
    { quote: "Please keep Atlas offline.", refs: [3], role: "user" },
  ];
  const [plan, undated] = writer.select({ timeline: rows, highlights: [] });
  assert.equal(undated.type, "undated");
  const codec = { chat: (_, user) => user.split(""), encode: () => [] };
  writer.prompt(codec, 32, plan);
  const sentence = writer.paragraph("Keep this local.", plan);
  assert.deepEqual(Array.from(sentence.refs), [2]);
  assert.throws(() => writer.prompt(codec, 3, plan), /usable sources/);
});
