"use strict";

const vaultCore = (() => {
  const encode = new TextEncoder();
  const decode = new TextDecoder("utf-8", { fatal: true });
  const legacyVersion = 1;
  const currentVersion = 2;
  const legacyContext = encode.encode("Coompose vault format 1");
  const context = encode.encode("bymyself.ai vault format 2 | AES-256-GCM | Argon2id v=19,m=65536,t=3,p=4");
  const openSlot = '<template id="vault-payload">';
  const closeSlot = "</template>";
  const slot = openSlot + closeSlot;

  const kinds = Object.freeze({
    codex: "Codex",
    claudeCode: "Claude Code",
    antigravity: "Antigravity",
    genericFolder: "Generic transcripts",
  });
  const textExtensions = [".txt", ".md", ".markdown"];
  const supportedExtensions = Object.freeze([...textExtensions, ".json", ".jsonl"]);
  const maxDocument = 96 * 1024 * 1024;
  const limits = Object.freeze({ files: 1000, perFile: 32 * 1024 * 1024, total: 64 * 1024 * 1024, records: 50000 });
  const blank = () => ({ sources: [], records: [], coverWhenInactive: true });
  const clean = value => typeof value === "string" && value.trim() ? value : null;
  const lower = value => typeof value === "string" ? value.toLowerCase() : "";
  const guid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

  function base64(bytes) {
    let binary = "";
    for (let start = 0; start < bytes.length; start += 16384) {
      binary += String.fromCharCode(...bytes.subarray(start, start + 16384));
    }
    return btoa(binary);
  }

  function fromBase64(value) {
    if (typeof value !== "string" || value.length > maxDocument || value.length % 4 !== 0) {
      throw new Error("The encrypted vault data is invalid.");
    }
    return Uint8Array.from(atob(value), byte => byte.charCodeAt(0));
  }

  async function keyFor(passphrase, salt, version) {
    const bytes = encode.encode(passphrase);
    try {
      if (version === legacyVersion) {
        const material = await crypto.subtle.importKey("raw", bytes, "PBKDF2", false, ["deriveKey"]);
        return await crypto.subtle.deriveKey(
          { name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" },
          material, { name: "AES-GCM", length: 256 }, false, ["decrypt"],
        );
      }
      const rawKey = await vaultArgon2id(bytes, salt);
      try {
        if (rawKey.length !== 32) throw new Error("Vault encryption is unavailable.");
        return await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt", "decrypt"]);
      } finally {
        rawKey.fill(0);
      }
    } finally {
      bytes.fill(0);
    }
  }

  function validate(dataset) {
    const sources = dataset?.sources;
    const records = dataset?.records;
    if (!Array.isArray(sources) || !Array.isArray(records) || typeof dataset.coverWhenInactive !== "boolean" ||
      sources.length > limits.records || records.length > limits.records ||
      !sources.every(source => source && typeof source.id === "string" && guid.test(source.id) &&
        typeof source.name === "string" && typeof source.path === "string" && Object.hasOwn(kinds, source.kind) &&
        (source.fullImport == null || typeof source.fullImport === "boolean") &&
        (source.fullImport !== true || source.kind === "genericFolder")) ||
      !records.every(record => record && ["id", "sourceName", "relativePath", "role", "text"].every(
        field => typeof record[field] === "string") && typeof record.sourceID === "string" && guid.test(record.sourceID) &&
        (record.timestamp == null || Number.isFinite(record.timestamp)))) {
      throw new Error("This vault contains an unsupported dataset.");
    }
    return dataset;
  }

  async function newCredentials(passphrase) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return { key: await keyFor(passphrase, salt, currentVersion), salt };
  }

  async function newVault(passphrase) {
    return { ...(await newCredentials(passphrase)), data: blank() };
  }

  async function openVault(document, passphrase) {
    const begin = document.indexOf(openSlot);
    const end = document.indexOf(closeSlot, begin + openSlot.length);
    if (document.length > maxDocument || begin < 0 || end < 0) throw new Error("Choose a supported bymyself.ai vault file.");
    let envelope, salt, box;
    try {
      envelope = JSON.parse(document.slice(begin + openSlot.length, end));
      salt = fromBase64(envelope.salt);
      box = fromBase64(envelope.box);
    } catch {
      throw new Error("The encrypted vault data is invalid.");
    }
    const version = envelope.version;
    const legacy = version === legacyVersion;
    if ((!legacy && version !== currentVersion) || salt.length !== 16 || box.length < 28) {
      throw new Error("Unsupported bymyself.ai vault format.");
    }
    const key = await keyFor(passphrase, salt, version);
    let plaintext;
    try {
      plaintext = new Uint8Array(await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: box.subarray(0, 12), additionalData: legacy ? legacyContext : context },
        key, box.subarray(12),
      ));
    } catch {
      throw new Error("The passphrase is incorrect or the vault is damaged.");
    }
    let data;
    try {
      data = validate(JSON.parse(decode.decode(plaintext)));
    } finally {
      plaintext.fill(0);
    }
    if (legacy) return { ...(await newCredentials(passphrase)), data, encryptionUpgradePending: true };
    return { key, salt, data };
  }

  async function sealVault(data, key, salt, reader) {
    if (!reader.includes(slot)) throw new Error("The offline reader is unavailable.");
    const plaintext = encode.encode(JSON.stringify(validate(data)));
    if (plaintext.length > (maxDocument * 2 / 3)) {
      plaintext.fill(0);
      throw new Error("This vault would exceed the portable size limit.");
    }
    try {
      const nonce = crypto.getRandomValues(new Uint8Array(12));
      const sealed = new Uint8Array(await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce, additionalData: context }, key, plaintext,
      ));
      const box = new Uint8Array(nonce.length + sealed.length);
      box.set(nonce);
      box.set(sealed, nonce.length);
      const envelope = { version: currentVersion, salt: base64(salt), box: base64(box) };
      return reader.replace(slot, openSlot + JSON.stringify(envelope) + closeSlot);
    } finally {
      plaintext.fill(0);
    }
  }

  function replaceLikelyIdentifiers(value) {
    return value
      .replace(/\b(?:https?:\/\/|www\.)[^\s<>"']+/gi, "[link]")
      .replace(/\b[\w.!#$%&'*+/=?^_{|}~-]+@[\w-]+(?:\.[\w-]+)+\b/g, "[email]")
      .replace(/(?:\b[A-Z]:[\\/]|\\\\|~\/|\/(?:Users|home|private|var|tmp|Volumes)\/)[^\s<>"']+/gi, "[path]")
      .replace(/[+(]?\d[\d ().-]{6,}\d/g, match => {
        const digits = match.match(/\d/g).length;
        return digits >= 7 && digits <= 15 ? "[phone]" : match;
      });
  }

  function normalizeMonthlyUSD(value) {
    const parts = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
    if (!parts) throw new Error("Enter a monthly price in USD with up to two decimal places.");
    const dollars = parts[1].replace(/^0+(?=\d)/, "");
    const cents = (parts[2] ?? "").padEnd(2, "0");
    if (dollars === "0" && cents === "00") throw new Error("Enter a monthly price above zero.");
    return dollars + "." + cents;
  }

  function shareRole(role) {
    return ["user", "assistant", "transcript"].includes(role) ? role : "transcript";
  }

  function reviewedShareDraft({ mode, title, preview, question, monthlyUSD, allowUpdates, reviewed, records }) {
    if (reviewed !== true) throw new Error("Review the listing and selected text before saving.");
    if (!["bid", "subscription", "question"].includes(mode)) throw new Error("Choose a sharing option.");
    if (!clean(title) || !clean(preview)) throw new Error("Enter a title and a public preview.");
    if (mode !== "question" && !records.length) throw new Error("Choose at least one record for this offer.");
    const schema = "bymyself-share-v1";
    const listing = { schema, mode, title, preview,
      allowUpdates: allowUpdates === true, dataRelease: "sellerApproval" };
    if (mode === "question") {
      if (!clean(question)) throw new Error("Enter the question you want answered.");
      listing.question = question;
    }
    if (mode === "subscription") listing.monthlyUSD = normalizeMonthlyUSD(monthlyUSD);
    const data = { schema, records: records.map(({ role, text }) => {
      if (!clean(text)) throw new Error("Fill in or remove each empty reviewed record.");
      return { role: shareRole(role), text };
    }) };
    return { listing, data };
  }

  function roleFor(value) {
    const role = lower(value);
    if (["human", "user"].includes(role)) return "user";
    if (["assistant", "agent", "model"].includes(role)) return "assistant";
    return null;
  }

  function textFor(value) {
    if (!Array.isArray(value)) return clean(value);
    return clean(value.filter(block => ["text", "input_text", "output_text"].includes(block?.type))
      .map(block => clean(block.text)).filter(Boolean).join("\n\n"));
  }

  function detectKind(row) {
    if (!row || typeof row !== "object") return "genericFolder";
    if (row.payload && typeof row.payload === "object" &&
        ["event_msg", "response_item", "session_meta", "turn_context", "compacted"].includes(row.type)) return "codex";
    if (["USER_INPUT", "PLANNER_RESPONSE"].includes(row.type) || Number.isInteger(row.step_index ?? row.step)) {
      return "antigravity";
    }
    if (row.message && typeof row.message === "object" && ["user", "assistant"].includes(row.type)) return "claudeCode";
    return "genericFolder";
  }

  function parseMessage(row, kind, rowIndex) {
    if (!row || typeof row !== "object") return null;
    let role = null, content = null, format = null, key = String(rowIndex + 1);
    if (kind === "codex") {
      const payload = row.payload;
      if (row.type === "event_msg") {
        role = { user_message: "user", agent_message: "assistant" }[payload?.type];
        content = clean(payload?.message);
        format = "event";
      } else if (row.type === "response_item" && payload?.type === "message") {
        role = roleFor(payload.role);
        content = textFor(payload.content);
        format = "response";
      }
      const stripped = content?.trim() ?? "";
      if (role === "user" && ((stripped.startsWith("<environment_context>") && stripped.endsWith("</environment_context>")) ||
        (stripped.startsWith("# AGENTS.md instructions") && stripped.includes("<INSTRUCTIONS>")))) return null;
    } else if (kind === "claudeCode") {
      if (row.isMeta === true || row.isCompactSummary === true) return null;
      role = roleFor(row.type);
      content = textFor(row.message?.content);
      key = typeof row.uuid === "string" ? row.uuid : key;
    } else if (kind === "antigravity") {
      if (row.status === "CLEARED") return null;
      role = { USER_INPUT: "user", PLANNER_RESPONSE: "assistant" }[row.type];
      if (role === "user" && typeof row.source === "string" && row.source !== "USER_EXPLICIT") return null;
      content = clean(row.content);
      const step = row.step_index ?? row.step;
      key = Number.isInteger(step) ? "step-" + step : key;
      if (role === "user" && content) {
        const request = /^<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(content.trim());
        if (request) content = clean(request[1].replace(/^\r?\n|\r?\n$/g, ""));
      }
    } else if (kind === "genericFolder") {
      const message = row.message && typeof row.message === "object" ? row.message : row;
      role = roleFor(message.role ?? row.sender ?? row.type);
      content = textFor(message.content ?? message.text ?? message.message);
      key = typeof row.id === "string" ? row.id : key;
    }
    if ((role !== "user" && role !== "assistant") || !content) return null;
    const date = row.timestamp ?? row.created_at ?? row.createdAt ?? row.at;
    const parsed = typeof date === "string" ? Date.parse(date) : NaN;
    return { role, text: content, timestamp: Number.isFinite(parsed) ? parsed : null, format, key, sourceKind: kind };
  }

  function parseFile(text, kind, extension) {
    const automatic = kind === "fullImport";
    if (!automatic && !Object.hasOwn(kinds, kind)) throw new Error("Choose a supported transcript format.");
    if ((automatic || kind === "genericFolder") && textExtensions.includes(extension)) {
      if (automatic && text.includes("\0")) return { messages: [], invalid: 1 };
      const messages = clean(text) ? [
        { role: "transcript", text, timestamp: null, key: "document", sourceKind: "genericFolder" },
      ] : [];
      return { messages, invalid: 0 };
    }
    let lines, invalid = 0;
    if ((automatic || kind === "genericFolder") && extension === ".json") {
      let decoded;
      try {
        decoded = JSON.parse(text);
      } catch {
        return { messages: [], invalid: 1 };
      }
      lines = Array.isArray(decoded) ? decoded : decoded?.messages ?? decoded?.conversation ?? [decoded];
      if (!Array.isArray(lines)) return { messages: [], invalid: 1 };
    } else if (extension === ".jsonl") {
      lines = text.split(/\r?\n/).map(line => {
        if (!line.trim()) return null;
        try {
          return JSON.parse(line);
        } catch {
          invalid += 1;
          return null;
        }
      });
    } else {
      throw new Error("The chosen format does not support this file extension.");
    }
    const messages = [];
    const equivalent = new Map();
    lines.forEach((row, index) => {
      const parsed = parseMessage(row, automatic ? detectKind(row) : kind, index);
      if (!parsed) return;
      if (parsed.format) {
        const match = parsed.role + "\0" + parsed.text;
        const other = parsed.format === "event" ? "response" : "event";
        const formats = equivalent.get(match) ?? { event: 0, response: 0 };
        if (formats[other]) {
          formats[other] -= 1;
          return;
        }
        formats[parsed.format] += 1;
        equivalent.set(match, formats);
      }
      messages.push(parsed);
    });
    return { messages, invalid };
  }

  async function recordID(kind, relativePath, message) {
    const material = encode.encode(JSON.stringify([kind, relativePath, message.key, message.role, message.text]));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", material));
    return "portable:" + Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  return {
    blank, fromBase64, decode, kinds, limits, maxDocument, newVault, openVault, parseFile, recordID, sealVault,
    replaceLikelyIdentifiers, reviewedShareDraft, shareRole, supportedExtensions,
  };
})();
