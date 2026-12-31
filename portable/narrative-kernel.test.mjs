import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const file = new URL("../Sources/BYMYSELFCore/Resources/NarrativeKernel.wasm", import.meta.url);
const module = new WebAssembly.Module(readFileSync(file));
const width = 1536, q4 = 12, q6 = 14;

test("kernel runs without imports and refuses unsupported sizes, invalid tensor ranges and incomplete requests", () => {
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const k = new WebAssembly.Instance(module).exports;
  assert.equal(k.init(896, 4864, 24, 14, 2, 151936, 64), 0);
  assert.equal(k.init(width, 8960, 28, 12, 2, 151936, 2049), 0);
  assert.equal(k.init(width, 8960, 28, 12, 2, 151936, 64), 1);
  assert.equal(k.tensor(-1, 0, k.base(), q6), 0);
  k.memory.grow(1);
  assert.equal(k.tensor(-1, 1, k.base() - 4, 0), 0);
  assert.equal(k.tensor(0, 0, k.base() + 2, 0), 0);
  assert.equal(k.tensor(0, 0, k.base(), q4), 0);
  assert.equal(k.tensor(0, 0, k.base(), 0), 1);
  assert.equal(k.tensor(28, 0, k.base(), 0), 0);
  assert.equal(k.tensor(0, 12, k.base(), 0), 0);
  assert.ok(k.begin(0, 1) < 0);
  assert.ok(k.step() < 0);
  assert.ok(k.finish(1) < 0);
});

// Two synthetic tokens decode to rows of all +1 and all -1 respectively.
// The FFN and attention matrices share one zero-filled region, so residuals
// preserve these known rows through all 28 layers without using model files.
function fixture(format) {
  const k = new WebAssembly.Instance(module).exports;
  assert.equal(k.init(width, 8960, 28, 12, 2, 2, 4), 1);
  k.memory.grow(192);
  const start = k.base(), norm = start + 4096, zero = start + 16384;
  const bytes = new Uint8Array(k.memory.buffer);
  for (let row = 0; row < 2; row++) {
    for (let i = 0; i < width / 256; i++) {
      const p = start + (row * 6 + i) * (format === q4 ? 144 : 210);
      if (format === q4) {
        // Unit half scales and all nibbles 1. Packed scale 17 minus minimum 16 or 18.
        const min = 16 + row * 2;
        bytes.set([0, 0x3c, 0, 0x3c], p);
        bytes.fill(17 | 64, p + 4, p + 8);
        bytes.fill(min | 64, p + 8, p + 12);
        bytes.fill(1 | ((min & 15) << 4), p + 12, p + 16);
        bytes.fill(0x11, p + 16, p + 144);
      } else {
        // Q6 codes [33,31,31,33] with compensating signed group scales.
        for (const offset of [0, 64]) {
          bytes.fill(0xf1, p + offset, p + offset + 32);
          bytes.fill(0x1f, p + offset + 32, p + offset + 64);
        }
        bytes.fill(0x96, p + 128, p + 192);
        for (let s = 0; s < 16; s++) {
          const group = (s >> 1) & 3;
          bytes[p + 192 + s] = (group === 0 || group === 3 ? 1 : -1) * (row ? -1 : 1);
        }
        bytes.set([0, 0x3c], p + 208);
      }
    }
  }
  new Float32Array(k.memory.buffer, norm, width).fill(1);
  assert.equal(k.tensor(-1, 0, start, format), 1);
  assert.equal(k.tensor(-1, 1, norm, 0), 1);
  for (let layer = 0; layer < 28; layer++) {
    for (let slot = 0; slot < 12; slot++) {
      const rms = slot === 0 || slot === 8;
      const vector = rms || [2, 4, 6].includes(slot);
      assert.equal(k.tensor(layer, slot, rms ? norm : zero, vector ? 0 : format), 1);
    }
  }
  return k;
}

for (const [name, format] of [["Q4_K", q4], ["Q6_K", q6]]) {
  test(name + " synthetic prefill, greedy logits, replay and cancellation", () => {
    const k = fixture(format);
    const buffer = k.memory.buffer;
    const input = new Int32Array(buffer, k.input(), 16);
    const logits = new Float32Array(buffer, k.logits(), 2);
    input[0] = 2;
    assert.ok(k.run(0, 1, 1) < 0);
    input.set([0, 1]);
    assert.ok(k.run(0, 5, 1) < 0);
    assert.equal(k.begin(0, 2), 1);
    assert.equal(k.step(), 27);
    assert.ok(k.finish(1) < 0);
    assert.equal(k.begin(0, 2), 1);
    for (let layer = 0; layer < 28; layer++) assert.equal(k.step(), 27 - layer);
    assert.equal(k.finish(1), 1);
    assert.ok(Math.abs(logits[0] + width) < 0.01 && Math.abs(logits[1] - width) < 0.01);
    const batched = logits.slice();
    input[0] = 1;
    assert.equal(k.run(1, 1, 1), 1);
    assert.deepEqual(logits, batched);
    input[0] = 0;
    assert.equal(k.run(2, 1, 1), 0);
    assert.ok(Math.abs(logits[0] - width) < 0.01 && Math.abs(logits[1] + width) < 0.01);
    assert.equal(k.run(3, 1, 0), 0);
    assert.ok(k.run(4, 1, 1) < 0);
    assert.equal(k.memory.buffer, buffer);
  });
}
