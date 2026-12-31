"use strict";

// Shared by JavaScriptCore and the offline browser. Keep offsets in UTF-16 code
// units of the unmodified message. Only the scoring copy is normalized.
const ProjectBriefEngine = (() => {
  const limit = 16;
  const perMessage = 6;
  const stopWords = new Set(("and are but for from has have how into our that the their this to was were " +
    "what when where which who why will with would you your").split(" "));
  function terms(text) {
    return new Set((text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) || [])
      .filter(word => word.length > 1 && !stopWords.has(word)));
  }

  // Classify the wording of an excerpt, never the truth or status of a claim.
  const actions = new Set(("use keep switch make create build implement add fix update replace remove change " +
    "avoid allow run check verify test ship deploy stop revert cancel disable enable move save show include " +
    "support ensure").split(" "));
  const request = /^(?:please|let's|i (?:want|need)|we need|do not|don't|never|always)\b/;
  const proposed = /\b(?:recommend|suggest|propose|should|could|might|would|proposal|i'll|we'll|i'd|we'd|(?:i|we) (?:can|will|plan to))\b/;
  const reported = /\b(?:agreed|chose|decided|confirmed|approved|rejected|reversed|reverted|replaced|removed|switched|changed|implemented|added|updated|completed|fixed|resolved|shipped|deployed|installed|restored|tested|verified|passed|failed|blocked|cancelled|canceled|rolled back)\b/;
  const correction = /\b(?:instead|actually|no longer|revert(?:ed)?|reversed|replaced|supersedes|stop|cancel|never|do not|don't|roll(?:ed)? back)\b/;
  function classify(text, role) {
    if (/[?？]["')\]”]*$/.test(text)) return "question";
    const opening = text.replace(/^(?:no|actually|instead),? /, "");
    const imperative = request.test(opening) || actions.has(opening.split(" ", 1)[0]);
    if (role === "user" && imperative) return "instruction";
    if (proposed.test(text)) return "proposal";
    if (reported.test(text) && !/^(?:if|unless|when)\b/.test(text)) return "report";
    if (role === "assistant" && imperative) return "proposal";
    return "context";
  }

  // Omit oversized sentences rather than truncating a condition or negation.
  function* sentences(paragraph, base, visit) {
    let scanned = 0;
    let cursor = 0;
    function emit(end) {
      const offset = cursor;
      cursor = end;
      const source = paragraph.slice(offset, end);
      const excerpt = source.trim();
      if (excerpt.length < 8 || excerpt.length > 400) return;
      const start = base + offset + source.indexOf(excerpt);
      visit(excerpt, start, start + excerpt.length);
    }
    for (const part of paragraph.matchAll(/[.!?]["'’”*)\]]*(?=\s|$)|[。！？]/g)) {
      if (++scanned % 256 === 0) yield;
      const before = paragraph.slice(Math.max(0, part.index - 5), part.index);
      if (part[0] === "." && /\b(?:e\.g|i\.e|mr|ms|dr|vs|[a-z])$/i.test(before)) continue;
      emit(part.index + part[0].length);
    }
    emit(paragraph.length);
  }

  // Walk the entire record. Keep wrapped lines together, including cases like
  // "Do not\nship this", and treat list items as separate paragraphs.
  function* passages(text, visit) {
    let lines = 0;
    let fence = "", start = -1, end = 0;
    function* flush() {
      if (start !== -1) yield* sentences(text.slice(start, end), start, visit);
      start = -1;
    }
    for (const line of text.matchAll(/[^\r\n]+/g)) {
      if (++lines % 256 === 0) yield;
      const raw = line[0];
      const marker = /^\s*(```|~~~)/.exec(raw);
      if (marker) {
        yield* flush();
        if (!fence || marker[1] === fence) fence = fence ? "" : marker[1];
        continue;
      }
      if (fence) continue;
      if (/^\s*(?:$|[>#|{}<$]|\[\{|https?:\/\/|(?:const|let|var|function|import|export|class|def)\s+\w+\s*[=(.:{])/.test(raw)) {
        yield* flush();
        continue;
      }
      const bullet = /^\s*(?:[-*+]|\d+[.)])\s+/.exec(raw);
      const gap = line.index - end;
      if (bullet || gap > 2 || (gap === 2 && text.slice(end, line.index) !== "\r\n")) yield* flush();
      if (start === -1) start = line.index + (bullet ? bullet[0].length : 0);
      end = line.index + raw.length;
    }
    yield* flush();
  }

  function byTime(a, b) {
    return a.time - b.time || a.index - b.index || a.start - b.start;
  }
  function byRank(a, b) {
    return b.score - a.score || Number(b.dated) - Number(a.dated) || byTime(b, a);
  }

  // Bound both a very long message and a large vault. Collapse repeated quotes
  // before trimming so a pasted transcript cannot occupy the whole shortlist.
  function retain(pool, item, capacity) {
    const previous = pool.get(item.key);
    if (previous && byRank(previous, item) <= 0) return;
    pool.set(item.key, item);
    if (pool.size < 2 * capacity) return;
    const ordered = [...pool.values()].sort(byRank);
    pool.clear();
    const counts = new Map();
    for (const entry of ordered) {
      const count = counts.get(entry.conversation) || 0;
      if (count >= limit) continue;
      pool.set(entry.key, entry);
      counts.set(entry.conversation, count + 1);
      if (pool.size === capacity) break;
    }
  }

  function create(project) {
    const topic = terms((project.name + " " + (project.description || "")).slice(0, 4096).normalize("NFKC").toLowerCase());
    const pool = new Map();
    // Checkpoints let the caller cancel inside one large transcript without splitting
    // sentences or losing the state of a code fence across chunks.
    function* scan({ text, role, timestamp }, index, conversationOrdinal) {
      const record = new Map();
      const dated = Number.isFinite(timestamp);
      const time = dated ? timestamp : Infinity;
      yield* passages(text, (excerpt, start, end) => {
        const normalized = excerpt.normalize("NFKC").toLowerCase().replace(/[’]/g, "'")
          .replace(/[`*_]/g, "").replace(/\s+/g, " ").trim();
        if (/^(?:thanks?\b|thank you\b|you're welcome\b|here(?:'s| is| are)\b|let me\b|i(?:'ll| will) (?:check|inspect|look|review)\b)/.test(normalized)) return;
        if (/[{}]|=>|^\w+\s*=|^[\w.]+\(.*\);?$|^[a-z0-9+/=-]{64}/.test(normalized)) return;
        const words = terms(normalized);
        let hits = 0;
        for (const word of words) if (topic.has(word)) hits++;
        const kind = classify(normalized, role);
        if (!words.size || (words.size < 3 && !hits && kind === "context" && !/[\p{Script=Han}\p{Script=Thai}]/u.test(normalized))) return;
        const score = Math.min(4, hits) * 2 + (kind === "context" ? 0 : 3)
          + (role === "user" ? 1 : 0) + (correction.test(normalized) ? 4 : 0)
          + (excerpt.length >= 24 && excerpt.length <= 240 ? 1 : 0);
        const key = normalized.replace(/^please /, "").replace(/[.!]$/, "");
        retain(record, { index, start, end, kind, conversation: conversationOrdinal, key, score, dated, time }, perMessage);
      });
      for (const item of [...record.values()].sort(byRank).slice(0, perMessage)) retain(pool, item, 256);
    }

    function add(message, index, conversationOrdinal) {
      const steps = scan(message, index, conversationOrdinal);
      while (!steps.next().done) { /* synchronous caller */ }
    }

    function finish() {
      // Reward new conversations and types without imposing a quota on sparse projects.
      const candidates = [...pool.values()].sort(byRank);
      const selected = [];
      while (selected.length < limit && candidates.length) {
        let best = 0, highest = -Infinity;
        for (const [i, item] of candidates.entries()) {
          let value = item.score;
          for (const prior of selected) {
            if (item.conversation === prior.conversation) value -= 4;
            if (item.index === prior.index) value -= 3;
            if (item.kind === prior.kind) value -= 1;
          }
          if (value > highest) { best = i; highest = value; }
        }
        selected.push(candidates.splice(best, 1)[0]);
      }
      return selected.sort(byTime).map(({ index, start, end, kind }) => ({ index, start, end, kind }));
    }
    return { scan, add, finish };
  }
  return { create };
})();
