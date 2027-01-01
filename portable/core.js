"use strict";

const vaultCore = (() => {
  const encode = new TextEncoder();
  const decode = new TextDecoder("utf-8", { fatal: true });
  // Preserve the original authenticated encryption format so earlier vaults still open.
  const context = encode.encode("Coompose vault format 1");
  const openSlot = '<template id="vault-payload">';
  const closeSlot = "</template>";
  const slot = openSlot + closeSlot;

  const kinds = Object.freeze({
    codex: "Codex",
    claudeCode: "Claude Code",
    geminiCLI: "Gemini CLI",
    githubCopilotCLI: "GitHub Copilot CLI",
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
  const jsonSize = value => encode.encode(JSON.stringify(value)).length;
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

  async function keyFor(passphrase, salt) {
    const bytes = encode.encode(passphrase);
    try {
      const material = await crypto.subtle.importKey("raw", bytes, "PBKDF2", false, ["deriveKey"]);
      return await crypto.subtle.deriveKey(
        { name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" },
        material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
      );
    } finally {
      bytes.fill(0);
    }
  }

  function validShareMaps(maps) {
    return maps == null || (Array.isArray(maps) && maps.every(map =>
      guid.test(map?.id) && typeof map.title === "string" && Array.isArray(map.entries) &&
      map.entries.every(entry => typeof entry?.alias === "string" && typeof entry.original === "string")));
  }

  function validate(dataset) {
    const sources = dataset?.sources;
    const records = dataset?.records;
    if (!validShareMaps(dataset?.shareCorrespondences) || !Array.isArray(sources) || !Array.isArray(records) || typeof dataset.coverWhenInactive !== "boolean" ||
      sources.length > limits.records || records.length > limits.records ||
      !sources.every(source => source && typeof source.id === "string" && guid.test(source.id) &&
        typeof source.name === "string" && typeof source.path === "string" && Object.hasOwn(kinds, source.kind) &&
        (source.fullImport == null || typeof source.fullImport === "boolean") &&
        (source.isAutomatic == null || typeof source.isAutomatic === "boolean") &&
        (source.transcriptKind == null || (source.kind === "genericFolder" && typeof source.transcriptKind === "string")) &&
        (source.additionalPaths == null || (Array.isArray(source.additionalPaths) &&
          source.additionalPaths.every(path => typeof path === "string"))) &&
        (source.fullImport !== true || source.kind === "genericFolder")) ||
      (dataset.historyFingerprints != null && (!Array.isArray(dataset.historyFingerprints) ||
        dataset.historyFingerprints.length > limits.records ||
        !dataset.historyFingerprints.every(value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value)))) ||
      !records.every(record => record && ["id", "sourceName", "relativePath", "role", "text"].every(
        field => typeof record[field] === "string") && typeof record.sourceID === "string" && guid.test(record.sourceID) &&
        (record.importAnchor == null || typeof record.importAnchor === "string" && /^portable:[0-9a-f]{64}$/.test(record.importAnchor)) &&
        (record.timestamp == null || Number.isFinite(record.timestamp)))) {
      throw new Error("This vault contains an unsupported dataset.");
    }
    if (dataset.manualTopics != null) {
      const manual = dataset.manualTopics;
      if (typeof manual !== "object" || Array.isArray(manual) || Object.keys(manual).length > limits.records ||
          Object.values(manual).some(labels => !Array.isArray(labels) || labels.length > 3 ||
            new Set(labels).size !== labels.length || labels.some(label=>typeof label!=="string" || !label.trim() || label.length > 80))) {
        throw new Error("This vault contains unsupported topic corrections.");
      }
      // A removed message must never pass its correction on to a later import.
      const ids=new Set(records.map(record=>record.id));
      const retained=Object.entries(manual).filter(([id])=>ids.has(id));
      if (retained.length!==Object.keys(manual).length) {
        return {...dataset,manualTopics:retained.length ? Object.fromEntries(retained) : undefined};
      }
    }
    return dataset;
  }

  async function newVault(passphrase) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return { key: await keyFor(passphrase, salt), salt, data: blank() };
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
    if (envelope.version !== 1 || salt.length !== 16 || box.length < 28) throw new Error("Unsupported bymyself.ai vault format.");
    const key = await keyFor(passphrase, salt);
    let plaintext;
    try {
      plaintext = new Uint8Array(await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: box.subarray(0, 12), additionalData: context },
        key, box.subarray(12),
      ));
    } catch {
      throw new Error("The passphrase is incorrect or the vault is damaged.");
    }
    try {
      return { key, salt, data: validate(JSON.parse(decode.decode(plaintext))) };
    } finally {
      plaintext.fill(0);
    }
  }

  async function sealVault(data, key, salt, reader) {
    if (!reader.includes(slot)) throw new Error("The offline reader is unavailable.");
    data=validate(data);
    const prepared = data.projectBriefCache ? ProjectBrief.pruned(data) : data;
    let plaintext = encode.encode(JSON.stringify(prepared));
    // An optional derived index must never prevent the owner from saving their data.
    if (plaintext.length > maxDocument * 2 / 3 && prepared.projectBriefCache) {
      plaintext.fill(0);
      plaintext = encode.encode(JSON.stringify({ ...prepared, projectBriefCache: undefined }));
    }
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
      const envelope = { version: 1, salt: base64(salt), box: base64(box) };
      return reader.replace(slot, openSlot + JSON.stringify(envelope) + closeSlot);
    } finally {
      plaintext.fill(0);
    }
  }

  const shareSchema = "bymyself-share-encrypted-v1";
  const shareContext = encode.encode(shareSchema);
  const identifierPatterns = [
    ["secret", /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|$)/],
    ["secret", /\b(?:bearer\s+|(?:api[._ -]?(?:key|token)|(?:access|auth|refresh|session|security)[._ -]?token|password|passwd|passphrase|(?:client[._ -]?)?secret)["']?\s*[:=]\s*)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"?|'(?:\\[^\r\n]|[^'\\\r\n])*'?|“[^”\r\n]*”?|‘[^’\r\n]*’?|\x60[^\x60\r\n]*\x60?|[^\s"',;}\x60“‘]+)/],
    ["secret", /\b(?:bearer\s+[\w.+/=-]+|(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[a-z0-9_-]{8,}|AKIA[A-Z0-9]{16})\b/],
    ["link", /\b(?:(?:https?|ftp|file):\/\/|www\.)[^\s<>"']+/],
    ["email", /\b[\w.!#$%&'*+/=?^_`{|}~-]+@[\w-]+(?:\.[\w-]+)+\b/],
    ["path", /(?:\b[A-Z]:[\\/]|\\\\|~\/|\/(?:Users|home|private|var|tmp|Volumes|Applications|opt|etc|mnt|workspace)\/)[^\s<>"']+/],
    ["ip", /(?<![\w])(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?![\w])/],
    ["phone", /[+(]?\d[\d ().-]{6,}\d/],
  ];

  function prepareShareText(draft, useAliases = false, customTerms = []) {
    if (jsonSize(draft) > maxDocument * 2 / 3) throw new Error("This share exceeds the portable size limit.");
    const terms = [...new Set(customTerms.map(value => value.trim()).filter(Boolean))];
    if (terms.length > 128 || terms.some(term => term.length > 256)) {
      throw new Error("Use up to 128 private terms of at most 256 characters each.");
    }
    const patterns = [...identifierPatterns];
    if (useAliases && terms.length) {
      const escaped = terms.sort((a, b) => b.length - a.length).map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      patterns.push(["term", new RegExp(escaped.join("|"))]);
    }
    const reserved = new Set();
    for (const text of [draft.listing.title, draft.listing.preview, draft.listing.question ?? "", ...draft.data.records.map(record => record.text)]) {
      for (const match of text.matchAll(/\[(?:email|link|path|phone|ip|term) \d+\]/gi)) reserved.add(match[0].toLowerCase());
    }
    const entries = new Map();
    let sequence = 0;
    const transform = value => {
      const hits = [];
      for (const [category, pattern] of patterns) {
        for (const match of value.matchAll(new RegExp(pattern, "gi"))) {
          if (category === "phone" && match[0].replace(/\D/g, "").length > 15) continue;
          if (hits.length >= 100000) throw new Error("Review a smaller excerpt or fewer private terms at a time.");
          hits.push({start: match.index, end: match.index + match[0].length, category});
        }
      }
      hits.sort((a, b) => a.start - b.start || b.end - a.end);
      const merged = [];
      for (const hit of hits) {
        const previous = merged.at(-1);
        if (previous && previous.end > hit.start) {
          previous.end = Math.max(previous.end, hit.end);
          if (hit.category === "secret") previous.category = "secret";
        } else merged.push(hit);
      }
      const parts = [];
      let offset = 0;
      for (const {start, end, category} of merged) {
        parts.push(value.slice(offset, start));
        if (!useAliases || category === "secret") parts.push("[" + category + "]");
        else {
          const original = value.slice(start, end);
          if (!entries.has(original)) {
            let alias;
            do { alias = "[" + category + " " + (++sequence) + "]"; } while (reserved.has(alias));
            entries.set(original, {alias, original});
          }
          parts.push(entries.get(original).alias);
        }
        offset = end;
      }
      parts.push(value.slice(offset));
      return parts.join("");
    };
    const listing = { ...draft.listing, title: transform(draft.listing.title), preview: transform(draft.listing.preview) };
    if (Object.hasOwn(listing, "question")) listing.question = transform(listing.question);
    const data = { ...draft.data, records: draft.data.records.map(({role, text}) => ({ role, text: transform(text) })) };
    return { payload: { listing, data }, entries: [...entries.values()] };
  }

  async function sealShare(payload, passphrase, owner) {
    if (Array.from(passphrase).length < 12) throw new Error("Use a recipient passphrase of at least 12 characters.");
    // An empty authenticated challenge checks for vault-passphrase reuse without retaining the original passphrase.
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const challenge = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: shareContext }, owner.key, new Uint8Array());
    const candidate = await keyFor(passphrase, owner.salt);
    const reused = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: shareContext }, candidate, challenge)
      .then(() => true, error => { if (error.name !== "OperationError") throw error; return false; });
    if (reused) throw new Error("Choose a recipient passphrase different from your vault passphrase.");
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const key = await keyFor(passphrase, salt);
    const bytes = encode.encode(JSON.stringify(payload));
    try {
      if (bytes.length > maxDocument * 2 / 3) throw new Error("This share exceeds the portable size limit.");
      const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: shareContext }, key, bytes);
      const box = new Uint8Array(nonce.length + encrypted.byteLength);
      box.set(nonce);
      box.set(new Uint8Array(encrypted), nonce.length);
      return { schema: shareSchema, salt: base64(salt), box: base64(box) };
    } finally { bytes.fill(0); }
  }

  async function openShare(document, passphrase) {
    if (document.length > maxDocument) throw new Error("This share exceeds the portable size limit.");
    const envelope = JSON.parse(document);
    if (envelope?.schema !== shareSchema) throw new Error("Choose an encrypted bymyself.ai share.");
    const salt = fromBase64(envelope.salt), box = fromBase64(envelope.box);
    if (salt.length !== 16 || box.length < 28 || box.length > maxDocument * 2 / 3 + 28) throw new Error("Invalid encrypted share.");
    const key = await keyFor(passphrase, salt);
    let bytes;
    try {
      bytes = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: box.subarray(0, 12),
        additionalData: shareContext }, key, box.subarray(12)));
      const payload = JSON.parse(decode.decode(bytes));
      if (payload?.listing?.schema !== "bymyself-share-v1" || payload.listing.dataRelease !== "sellerApproval" ||
          payload.data?.schema !== "bymyself-share-v1" ||
          !Array.isArray(payload.data.records)) throw new Error();
      return shareDraftPayload({ ...payload.listing, records: payload.data.records });
    } catch {
      throw new Error("The recipient passphrase is incorrect or the share is damaged.");
    } finally { bytes?.fill(0); }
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

  function shareDraftPayload({ mode, title, preview, question, monthlyUSD, allowUpdates, records }) {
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

  // Forwarded records may carry an author inside message, while Claude
  // progress/system wrappers can also contain a copy of an existing turn.
  // Decide provenance before reading text, including for Full Import.
  const metadataTypes = new Set(["progress","summary","queue-operation","file-history-snapshot","last-prompt",
    "system","developer","tool","tool_result","tool_use","function_call","function_call_output","thinking",
    "assistant.message_delta","run_command"]);
  function isMetadata(row) {
    return row?.isMeta === true || row?.isCompactSummary === true ||
      metadataTypes.has(lower(row?.type)) || metadataTypes.has(lower(row?.role));
  }

  function authorMessage(row) {
    let message=row, role=null;
    for (let depth=0;depth<5;depth++) {
      if (isMetadata(message)) return null;
      for (const value of [message.role,message.sender,message.type]) {
        const speaker=roleFor(value);
        // A forwarded assistant reply must not become a user's own decision.
        if (speaker && role!=="assistant") role=speaker;
      }
      if (message.message && typeof message.message==="object" && !Array.isArray(message.message)) {
        message=message.message;
        continue;
      }
      const text=textFor(message.content ?? message.text ?? message.message);
      return role && text ? {role,text} : null;
    }
    return null;
  }

  // Compare full paths only in this temporary parser. An ambiguous file
  // must not attach its first workspace to every conversation record.
  function workspaceHint() {
    let previous, mixed=false, leaf;
    function observe(row) {
      if (mixed || isMetadata(row)) return;
      for (const cwd of [row?.cwd,row?.payload?.cwd,row?.context?.cwd,row?.message?.cwd]) {
        if (typeof cwd!=="string" || !cwd.trim()) continue;
        if (cwd.length>4096) { mixed=true; return; }
        const parts=cwd.split(/[\\/]/).filter(Boolean);
        if (!parts.length) continue;
        const key=parts.join("/");
        if (previous!==undefined && previous!==key) { mixed=true; return; }
        previous=key;
        const name=parts.at(-1);
        if (name.length<=80 && !/^(?:[.]|[a-z]:$|(?:users|home|tmp|desktop|documents|downloads|projects|dev)$)/i.test(name)
            && !/[\u0000-\u001f]/.test(name) && !/^(users|home)$/i.test(parts.at(-2))) leaf=name;
      }
    }
    return {observe, result:()=>mixed ? {mixedWorkspace:true} : leaf ? {projectHint:leaf} : {}};
  }

  function detectKind(row) {
    if (!row || typeof row !== "object") return "genericFolder";
    if (row.payload && typeof row.payload === "object" &&
        ["event_msg", "response_item", "session_meta", "turn_context", "compacted"].includes(row.type)) return "codex";
    if (["user.message", "assistant.message"].includes(row.type) && row.data) return "githubCopilotCLI";
    if (["USER_INPUT", "PLANNER_RESPONSE", "RUN_COMMAND"].includes(row.type)) {
      return "antigravity";
    }
    if (row.type==="gemini") return "geminiCLI";
    if (row.message && typeof row.message === "object" && ["user", "assistant"].includes(row.type)) return "claudeCode";
    return "genericFolder";
  }

  function geminiText(value, skipContext) {
    const parts = Array.isArray(value) ? value : [value];
    return clean(parts.map(part => clean(part) ?? (part?.thought === true || isMetadata(part) ? null : clean(part?.text)))
      .filter(text => text && (!skipContext || !/^<(?:session|hook)_context>/.test(text.trimStart())))
      .join("\n\n"));
  }

  function isGeminiSession(value) {
    return typeof value?.sessionId === "string" && typeof value?.projectHash === "string";
  }

  function geminiLogMessages(lines) {
    const messages = new Map();
    const add = message => {
      if (!message || !(typeof message.id==="string" || message.type==="gemini" || roleFor(message.type) ||
          roleFor(message.role) || message.message != null)) return;
      // Only an explicit string ID can be patched or rewound by ID.
      messages.set(typeof message.id==="string" ? message.id : Symbol(), message);
    };
    for (const row of lines) {
      if (typeof row?.$rewindTo === "string") {
        let remove = !messages.has(row.$rewindTo);
        for (const id of messages.keys()) {
          if (id === row.$rewindTo) remove = true;
          if (remove) messages.delete(id);
        }
      } else if (row?.$patch && typeof row.$patch === "object") {
        const patch = row.$patch;
        const updates = Array.isArray(patch.updates) ? [patch, ...patch.updates] : [patch];
        for (const update of updates) {
          if (messages.has(update?.id) && Object.hasOwn(update, "content")) {
            messages.set(update.id, { ...messages.get(update.id), content: update.content });
          }
        }
        if (Array.isArray(patch.removeIds)) patch.removeIds.forEach(id => messages.delete(id));
        if (Array.isArray(patch.orderIds)) {
          for (const id of new Set(patch.orderIds)) {
            const message = messages.get(id);
            if (!message) continue;
            messages.delete(id);
            messages.set(id, message);
          }
        }
      } else if (Array.isArray(row?.$set?.messages)) {
        messages.clear();
        row.$set.messages.forEach(add);
      } else if (Array.isArray(row?.messages) && isGeminiSession(row)) {
        row.messages.forEach(add);
      } else {
        add(row);
      }
    }
    return [...messages.values()];
  }

  function parseMessage(row, kind, rowIndex) {
    if (!row || typeof row !== "object" || isMetadata(row)) return null;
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
        (stripped.startsWith("# AGENTS.md instructions") && stripped.includes("<INSTRUCTIONS>") &&
         (!stripped.includes("</INSTRUCTIONS>") || stripped.endsWith("</INSTRUCTIONS>"))))) return null;
    } else if (kind === "claudeCode") {
      const author=authorMessage(row);
      if (!author) return null;
      role=author.role;
      content=author.text;
      key = typeof row.uuid === "string" ? row.uuid : key;
    } else if (kind === "geminiCLI") {
      const forwarded = row.message != null ? authorMessage(row) : null;
      role = row.type==="gemini" ? "assistant" : forwarded?.role ?? roleFor(row.role) ?? roleFor(row.type);
      const raw = row.content ?? row.text ?? forwarded?.text;
      content = geminiText(role === "user" ? row.displayContent ?? raw : raw, role === "user");
      key = typeof row.id === "string" ? row.id : key;
    } else if (kind === "githubCopilotCLI") {
      if (row.ephemeral === true || row.agentId != null) return null;
      role = { "user.message": "user", "assistant.message": "assistant" }[row.type];
      content = clean(row.data?.content);
      key = typeof row.id === "string" ? row.id : key;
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
      const author=authorMessage(row);
      if (!author) return null;
      role=author.role;
      content=author.text;
      key = typeof row.id === "string" ? row.id : key;
    }
    if ((role !== "user" && role !== "assistant") || !content) return null;
    const date = row.timestamp ?? row.created_at ?? row.createdAt ?? row.at;
    const parsed = typeof date === "string" ? Date.parse(date) : NaN;
    // Row positions change when a transcript is reordered or truncated.
    // Only provider-issued IDs or entire standalone notes can identify edits.
    const external = kind === "claudeCode" ? row.uuid :
      ["genericFolder", "githubCopilotCLI", "geminiCLI"].includes(kind) ? row.id : null;
    const stable = typeof external === "string" && external.trim().length > 0 && external.length <= 512;
    // A Server export can include many independent contributors. Do not
    // treat the entire file as one chat or grant authorship to imported text.
    const serverEntry = kind==="genericFolder" && row.bymyself_entry===1 && typeof row.source_kind==="string" &&
      typeof row.id==="string" && /^[0-9]{1,20}$/.test(row.id);
    return { role:serverEntry ? "transcript" : role, text: content, timestamp: Number.isFinite(parsed) ? parsed : null,
      ...(serverEntry ? {entryID:row.id} : {}), format, key, sourceKind: kind, stable };
  }

  function parseFile(text, kind, extension) {
    const automatic = kind === "fullImport";
    if (!automatic && !Object.hasOwn(kinds, kind)) throw new Error("Choose a supported transcript format.");
    if ((automatic || kind === "genericFolder") && textExtensions.includes(extension)) {
      if (automatic && text.includes("\0")) return { messages: [], invalid: 1 };
      const messages = clean(text) ? [
        { role: "transcript", text, timestamp: null, key: "document", sourceKind: "genericFolder", stable: true },
      ] : [];
      return { messages, invalid: 0 };
    }
    let lines, invalid = 0;
    let gemini = kind === "geminiCLI";
    const workspace=workspaceHint();
    if ((automatic || gemini || kind === "genericFolder") && extension === ".json") {
      let decoded;
      try {
        decoded = JSON.parse(text);
      } catch {
        return { messages: [], invalid: 1 };
      }
      gemini ||= automatic && isGeminiSession(decoded);
      if (Array.isArray(decoded?.messages) || Array.isArray(decoded?.conversation)) workspace.observe(decoded);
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
      // A non-Gemini record can carry sessionId and projectHash as ordinary
      // metadata. Do not reinterpret the rest of a mixed transcript for it.
      const header=lines.find(row=>row && typeof row==="object" && !isMetadata(row));
      gemini ||= automatic && isGeminiSession(header) && header.message==null && header.payload==null;
      if (gemini) {
        for (const row of lines) if (isGeminiSession(row)) workspace.observe(row);
        lines = geminiLogMessages(lines);
      }
    } else {
      throw new Error("The chosen format does not support this file extension.");
    }
    const messages = [];
    let previous;
    lines.forEach((row, index) => {
      const format=gemini ? "geminiCLI" : automatic ? detectKind(row) : kind;
      if (format==="codex" && ["session_meta","turn_context"].includes(row?.type)) {
        workspace.observe(row);
        previous=undefined;
      }
      const parsed = parseMessage(row, format, index);
      if (!parsed) return;
      workspace.observe(row);
      // The two Codex representations are adjacent visible copies. Never
      // collapse the same request on opposite sides of another user turn.
      if (parsed.format && previous && index-previous.index<=12 &&
          (previous.message.timestamp==null || parsed.timestamp==null ||
            Math.abs(parsed.timestamp-previous.message.timestamp)<=5000) &&
          previous.message.format!==parsed.format && previous.message.role===parsed.role &&
          previous.message.text===parsed.text) {
        previous=undefined;
        return;
      }
      previous=parsed.format ? {index,message:parsed} : undefined;
      messages.push(parsed);
    });
    return {messages,invalid,...workspace.result()};
  }

  async function recordID(kind, relativePath, message) {
    const material = encode.encode(JSON.stringify([kind, relativePath, message.key, message.role, message.text]));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", material));
    return "portable:" + Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  return {
    blank, fromBase64, decode, jsonSize, kinds, limits, maxDocument, newVault, openVault, parseFile, recordID, sealVault,
    prepareShareText, sealShare, openShare, shareDraftPayload, shareRole, supportedExtensions,
  };
})();
