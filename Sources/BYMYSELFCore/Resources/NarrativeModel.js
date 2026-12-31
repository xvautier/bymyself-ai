"use strict";

// The GGUF file supplies data, never code or instructions. Only the bundled CPU kernel
// is instantiated. The same bounded reader and tokenizer run in JavaScriptCore and the browser.
const NarrativeModel = (() => {
  const headerBytes = 12 * 1024 * 1024;
  const context = 768;
  const maxOutput = 64;
  const formatError = "Choose a complete Qwen2.5 1.5B Instruct Q4_K_M GGUF file.";
  const runtimeError = "This device could not run the local model. Check available memory and WebAssembly SIMD support.";
  const guard = valid => { if (!valid) throw new Error(formatError); };
  const available = valid => { if (!valid) throw new Error(runtimeError); };
  const globals = [
    ["token_embd.weight", 1536, 151936], ["output_norm.weight", 1536], ["output.weight", 1536, 151936],
  ];
  const layer = [
    ["attn_norm.weight", 1536], ["attn_q.weight", 1536, 1536], ["attn_q.bias", 1536],
    ["attn_k.weight", 1536, 256], ["attn_k.bias", 256], ["attn_v.weight", 1536, 256],
    ["attn_v.bias", 256], ["attn_output.weight", 1536, 1536], ["ffn_norm.weight", 1536],
    ["ffn_gate.weight", 1536, 8960], ["ffn_up.weight", 1536, 8960], ["ffn_down.weight", 8960, 1536],
  ];

  // JavaScriptCore does not expose the DOM's TextEncoder or TextDecoder.
  function utf8(text) {
    const encoded = encodeURIComponent(text);
    return encoded.replace(/%([0-9a-f]{2})/gi, (_, byte) => String.fromCharCode(parseInt(byte, 16)));
  }
  function decode(binary) {
    return decodeURIComponent(binary.replace(/[%\x80-\xff]/g, ch => "%" + ch.charCodeAt(0).toString(16)));
  }

  const supportsSize = size => Number.isSafeInteger(size) && size > 850 * 1024 * 1024 && size < 1250 * 1024 * 1024;
  function read(bytes, size) {
    guard(supportsSize(size));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    let pos = 0;
    function take(n) {
      const start = pos;
      pos += n;
      guard(Number.isSafeInteger(n) && n >= 0 && pos <= bytes.length && pos <= headerBytes);
      return start;
    }
    function u32() { return view.getUint32(take(4), true); }
    function u64() {
      const value = u32();
      guard(!u32()); // All supported offsets and counts fit in 32 bits.
      return value;
    }
    function string(limit = 4096) {
      const length = u64();
      guard(length <= limit);
      const start = take(length);
      let binary = "";
      for (let i = start; i < pos; i += 2048) {
        binary += String.fromCharCode(...bytes.subarray(i, Math.min(pos, i + 2048)));
      }
      return decode(binary);
    }
    const widths = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8];
    guard(u32() === 0x46554747 && u32() === 3);
    const count = u64(), fields = u64(), meta = new Map();
    guard((count === 338 || count === 339) && fields <= 256);
    for (let i = 0; i < fields; i++) {
      const key = string(255), type = u32();
      guard(!meta.has(key));
      let value;
      if (type === 4) value = u32();
      else if (type === 6) value = view.getFloat32(take(4), true);
      else if (type === 8) value = string(256 * 1024);
      else if (type === 9) {
        const element = u32(), length = u64();
        guard(length <= 160000);
        if (element === 8) value = Array.from({ length }, () => string());
        else {
          guard(widths[element]);
          take(length * widths[element]);
        }
      } else {
        guard(widths[type]);
        take(widths[type]);
      }
      meta.set(key, value);
    }
    guard(meta.get("general.architecture") === "qwen2" && meta.get("general.file_type") === 15 &&
      meta.get("qwen2.block_count") === 28 && meta.get("qwen2.embedding_length") === 1536 &&
      meta.get("qwen2.feed_forward_length") === 8960 && meta.get("qwen2.attention.head_count") === 12 &&
      meta.get("qwen2.attention.head_count_kv") === 2 && meta.get("qwen2.rope.freq_base") === 1000000 &&
      Math.abs(meta.get("qwen2.attention.layer_norm_rms_epsilon") - 1e-6) < 1e-10 &&
      meta.get("qwen2.context_length") >= context && meta.get("tokenizer.ggml.model") === "gpt2" &&
      meta.get("tokenizer.ggml.pre") === "qwen2" && meta.get("tokenizer.ggml.eos_token_id") === 151645 &&
      (meta.get("general.alignment") ?? 32) === 32);
    const tokens = meta.get("tokenizer.ggml.tokens"), merges = meta.get("tokenizer.ggml.merges");
    guard(Array.isArray(tokens) && tokens.length === 151936 && tokens[151644] === "<|im_start|>" &&
      tokens[151645] === "<|im_end|>" && Array.isArray(merges) && merges.length === 151387);

    const expected = new Map();
    function register(block, specs) {
      const prefix = block < 0 ? "" : "blk." + block + ".";
      specs.forEach(([name, width, height], slot) => {
        expected.set(prefix + name, { block, slot, width, height });
      });
    }
    register(-1, count === 338 ? globals.slice(0, 2) : globals);
    for (let i = 0; i < 28; i++) register(i, layer);
    const tensors = [];
    for (let i = 0; i < count; i++) {
      const name = string(128);
      const spec = expected.get(name);
      guard(spec && expected.delete(name));
      guard(u32() === (spec.height ? 2 : 1) && u64() === spec.width);
      if (spec.height) guard(u64() === spec.height);
      const type = u32(), offset = u64();
      guard(spec.height ? type === 12 || type === 14 : type === 0);
      const length = spec.height ? spec.width / 256 * spec.height * (type === 12 ? 144 : 210) : spec.width * 4;
      tensors.push({ block: spec.block, slot: spec.slot, type, offset, length });
    }
    const start = Math.ceil(pos / 32) * 32;
    let end = 0;
    for (const tensor of tensors.sort((a, b) => a.offset - b.offset)) {
      guard(tensor.offset === end);
      end += tensor.length;
    }
    guard(start + end === size && !expected.size);
    return { start, tensors, tokens, merges };
  }

  function tokenizer({ tokens, merges }) {
    const vocabulary = new Map(), rank = new Map();
    tokens.forEach((token, index) => { if (index < 151643) vocabulary.set(token, index); });
    merges.forEach((pair, index) => rank.set(pair, index));
    const bytes = [], reverse = new Map();
    let substitute = 256;
    for (let n = 0; n < 256; n++) {
      const code = (n >= 33 && n <= 126) || (n >= 161 && n <= 172) || n >= 174 ? n : substitute++;
      bytes.push(String.fromCharCode(code));
      reverse.set(bytes[n], String.fromCharCode(n));
      guard(vocabulary.has(bytes[n]));
    }
    // Qwen byte-pair pre-tokenization. Special tokens are inserted only by chat().
    function encode(text) {
      const pieces = text.match(/'(?:s|t|re|ve|m|ll|d)|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/giu);
      const ids = [];
      for (const piece of pieces || []) {
        let symbols = Array.from(utf8(piece), byte => bytes[byte.charCodeAt(0)]);
        while (symbols.length > 1) {
          let best = Infinity, left, right;
          for (let i = 1; i < symbols.length; i++) {
            const score = rank.get(symbols[i - 1] + " " + symbols[i]);
            if (score < best) { best = score; left = symbols[i - 1]; right = symbols[i]; }
          }
          if (best === Infinity) break;
          const next = [];
          for (let i = 0; i < symbols.length; i++) {
            if (symbols[i] === left && symbols[i + 1] === right) { next.push(left + right); i++; }
            else next.push(symbols[i]);
          }
          symbols = next;
        }
        for (const symbol of symbols) {
          const id = vocabulary.get(symbol);
          guard(id !== undefined);
          ids.push(id);
        }
      }
      return ids;
    }
    function chat(system, user) {
      return [151644, ...encode("system\n" + system), 151645, ...encode("\n"),
        151644, ...encode("user\n" + user), 151645, ...encode("\n"),
        151644, ...encode("assistant\n")];
    }
    function text(ids, asPrompt = false) {
      let binary = "";
      for (const id of ids) {
        // Decode control tokens only when inspecting the exact fitted input.
        if (asPrompt && (id === 151644 || id === 151645)) {
          binary += tokens[id];
          continue;
        }
        guard(id >= 0 && id < 151643 && tokens[id].length <= 512);
        for (const ch of tokens[id]) {
          guard(reverse.has(ch));
          binary += reverse.get(ch);
        }
      }
      // The output limit may split the last UTF-8 character.
      for (let i = 0; i <= 3; i++) {
        try { return decode(binary.slice(0, binary.length - i)); } catch {}
      }
      return "";
    }
    return { encode, chat, text };
  }

  // Parse and tokenize the GGUF vocabulary once for an entire job.
  function setup(bytes, size) {
    const spec = read(bytes, size);
    const codec = tokenizer(spec);
    return { start: spec.start, tensors: spec.tensors, context, codec,
      decode: codec.text, decodePrompt: ids => codec.text(ids, true) };
  }

  function plan(bytes, size, makePrompt) {
    const { codec, ...layout } = setup(bytes, size);
    const prompts = makePrompt(codec, context - maxOutput);
    guard(prompts.length > 0 && prompts.length <= 3 && prompts.every(ids => ids.length && ids.length <= context - maxOutput));
    function stop(token, previous) {
      if (token >= 151643) return true;
      const piece = codec.text([token]);
      // Do not stop at a decimal point or version separator.
      if (previous != null && piece === "." && /\d$/.test(codec.text([previous]))) return false;
      return /[.!?。！？]["'”)]?\s*$/.test(piece);
    }
    return { ...layout, prompts, maxOutput, stop };
  }

  // The browser copies the payload straight into the kernel's linear memory.
  function prepare(spec, size, program) {
    const { maxOutput } = spec;
    const module = new WebAssembly.Module(program);
    available(!WebAssembly.Module.imports(module).length);
    const kernel = new WebAssembly.Instance(module).exports;
    available(kernel.init(1536, 8960, 28, 12, 2, 151936, context) === 1);
    const base = kernel.base();
    const required = base + size - spec.start;
    const growth = Math.ceil((required - kernel.memory.buffer.byteLength) / 65536);
    if (growth > 0) kernel.memory.grow(growth);
    for (const tensor of spec.tensors) {
      guard(kernel.tensor(tensor.block, tensor.slot, base + tensor.offset, tensor.type) === 1);
    }
    const buffer = new Uint8Array(kernel.memory.buffer);
    const ids = new Int32Array(buffer.buffer, kernel.input(), 16);
    // The caller can reuse a completed run's fixed chat prefix. A new begin()
    // discards the old attention cache from position onward, including all user text.
    function startRun(prompts, activity, position = 0) {
      const finished = [], output = [];
      const scores = spec.allowedNext ? new Float32Array(buffer.buffer, kernel.logits(), 151936) : null;
      let options = spec.allowedNext?.([]);
      let batch = 0, prompt = null;
      function emit(isComplete) {
        const input = prompts[finished.length];
        activity({ index: finished.length + 1, total: prompts.length, prompt,
          inputTokens: input.length, response: spec.decode(output), outputTokens: output.length,
          isComplete, cleaned: !!spec.cleaned, truncated: !!spec.truncated, preview: spec.preview || "" });
      }
      return function tick() {
        const input = prompts[finished.length];
        if (activity && prompt === null) {
          prompt = spec.decodePrompt(input);
          emit(false);
        }
        const prefill = position < input.length;
        if (!batch) {
          batch = prefill ? Math.min(16, input.length - position) : 1;
          if (prefill) ids.set(input.slice(position, position + batch));
          else ids[0] = output[output.length - 1];
          available(kernel.begin(position, batch) === 1);
        }
        const remaining = kernel.step();
        available(remaining >= 0);
        if (remaining) return null;
        position += batch;
        batch = 0;
        const select = position >= input.length;
        let next = kernel.finish(select ? 1 : 0);
        available(next >= 0 && next < 151936);
        if (select && options) {
          available(options.length > 0 && options.every(id => Number.isInteger(id) && id >= 0 && id < 151643));
          next = options.reduce((best, id) => scores[id] > scores[best] ? id : best);
        }
        if (select && next < 151643) {
          output.push(next);
          if (activity) emit(false);
          if (options) options = spec.allowedNext(output);
        }
        if (select && (output.length === maxOutput || (options ? !options.length : spec.stop(next, output.at(-2))))) {
          if (activity) emit(true);
          finished.push(output.slice());
          if (finished.length === prompts.length) return ["done", finished];
          output.length = position = 0;
          prompt = null;
          return ["reading", 0, prompts[finished.length].length];
        }
        return prefill ? ["reading", position, input.length] : ["writing", output.length, maxOutput];
      };
    }
    return { start: spec.start, base, buffer, startRun, clear: () => buffer.fill(0, 0, base) };
  }

  return { headerBytes, formatError, runtimeError, supportsSize, read, tokenizer, setup, plan, prepare };
})();
