"use strict";

// Shared by JavaScriptCore and the offline browser. Keep offsets in UTF-16 code
// units of the unmodified message. Only the scoring copy is normalized.
const ProjectBriefEngine = (() => {
  const limit = 16;
  const perMessage = 6;
  const eventLimit = 150;
  const eventsPerMessage = 512;
  const sourcesPerGroup = 5;
  const stopWords = new Set(("and are but for from has have how into our that the their this to was were " +
    "what when where which who why will with would you your").split(" "));
  function terms(text) {
    return new Set((text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) || [])
      .filter(word => word.length > 1 && !stopWords.has(word)));
  }

  // Classify the wording of an excerpt, never the truth or status of a claim.
  const actions = new Set(("use keep switch make create build implement add fix update replace remove change " +
    "avoid allow run check verify test ship deploy stop revert cancel disable enable move save show include " +
    "support ensure choose adopt approve reject drop retain store set migrate roll require publish send " +
    "water schedule follow stick go").split(" "));
  const request = /^(?:please|kindly|let's|let us|i (?:want|need)|we need|do not|don't|never|always)\b/;
  const proposed = /\b(?:recommend|suggest|propose|should|could|might|would|proposal|i'll|we'll|i'd|we'd|(?:i|we) (?:can|will|plan to))\b/;
  const reported = /\b(?:agreed|chose|decided|confirmed|approved|rejected|reversed|reverted|replaced|removed|switched|changed|implemented|added|updated|completed|fixed|resolved|shipped|deployed|installed|restored|tested|verified|passed|failed|blocked|cancelled|canceled|rolled back|selected|adopted|abandoned|dropped)\b/;
  const correction = /\b(?:instead|actually|no longer|revert(?:ed)?|reversed|replaced|supersedes|stop|cancel|never|do not|don't|roll(?:ed)? back)\b/;
  function classify(text, role) {
    if (/[?？]["')\]”]*$/.test(text)) return "question";
    const opening = text.replace(/^(?:no|actually|instead),? /, "");
    const imperative = request.test(opening) || actions.has(opening.split(" ", 1)[0]);
    if (proposed.test(text)) return "proposal";
    if (role === "user" && imperative) return "instruction";
    if (reported.test(text) && !/^(?:if|unless|when)\b/.test(text)) return "report";
    if (role === "assistant" && imperative) return "proposal";
    return "context";
  }

  // Only a user's own explicit choices and firm instructions enter the timeline.
  // Reports by assistants, proposed alternatives and quoted text remain highlights.
  const choice = /^(?:(?:we|i)(?:'ve| have)? )?(?:decided|agreed|chose|chosen|selected|approved|adopted|rejected|ruled out|settled on|went with)\b/;
  const change = /^(?:(?:we|i)(?:'ve| have)? )?(?:reversed|switched|reverted|replaced|abandoned|dropped|rolled back|changed (?:my|our) mind|no longer|stopped using)\b/;
  // Rescheduling is also a change when the original date isn't repeated.
  // Keep incidental actions ("we moved some files") out of the timeline.
  const rescheduled = /^(?:(?:we|i)(?:'ve| have)? )?(?:(?:rescheduled|postponed)\b|(?:moved|changed) .{0,90}\b(?:to|from) \S)|^(?:nous avons |on a |j'ai )(?:reporté|déplacé|modifié|changé) /u;
  const changeCue = /\b(?:instead|no longer|switch(?:ing)?|revert|reverse|replace|roll back|go back to|abandon)\b/;
  function eventFor(text, role, kind) {
    if (role !== "user" || kind === "question" || kind === "proposal") return "";
    const opening = text.replace(/^(?:no|actually|instead|now),? /, "");
    if (change.test(opening) || rescheduled.test(opening) || /^(?:reversal|correction):/.test(opening)) return "reversal";
    if (choice.test(opening) || /^(?:(?:our|my|the) )?(?:final )?decision(?: is|:)|^(?:we|i) (?:choose|approve|reject)\b/.test(opening)) {
      return changeCue.test(text) ? "reversal" : "decision";
    }
    if (kind !== "instruction" || /\b(?:consider|explore|maybe|perhaps|whether|wonder|think about)\b/.test(text)) return "";
    return changeCue.test(text) ? "reversal" : "direction";
  }

  // Match polite wrappers and sentence punctuation. Retain names, case within
  // identifiers, operators, versions, conditions and every negation.
  function restatementKey(excerpt) {
    const wording = excerpt.normalize("NFC").replace(/\s+/g, " ")
      .replace(/^(?:please|kindly) /i, "").replace(/, please([.!]?)$/i, "$1")
      .replace(/^(?:don't|don’t) /i, "do not ").replace(/[.!]$/, "");
    return wording.replace(/^[A-Z][a-z]*\b/, first => {
      const lower = first.toLowerCase();
      return actions.has(lower) || /^(?:we|do|never|always|decision|let)$/.test(lower) ? lower : first;
    });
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
      if (excerpt.length < 5 || excerpt.length > 400) return;
      const start = base + offset + source.indexOf(excerpt);
      visit(excerpt, start, start + excerpt.length);
    }
    for (const part of paragraph.matchAll(/[.!?]["'’”*)\]]*(?=\s|$)|[。！？]/g)) {
      if (++scanned % 256 === 0) yield;
      const before = paragraph.slice(Math.max(0, part.index - 5), part.index);
      if (part[0] === "." && /\b(?:e\.g|i\.e|mr|ms|dr|vs|[a-z]\.[a-z])$/i.test(before)) continue;
      emit(part.index + part[0].length);
    }
    emit(paragraph.length);
  }

  // The same unmodified UTF-16 offsets feed Home, briefs and discovery.
  // A Codex approval record is one imported message containing several
  // speakers. Only its explicitly marked root-user lines are evidence.
  // All callers can pause even while walking a long, ignored tool transcript.
  const rootStart = /^>>> ROOT CONVERSATION START[ \t]*$/i;
  const codexHeader = /^The following is the Codex agent (?:conversation )?history\b/i;
  const metadata = /<(INSTRUCTIONS|environment_context|app-context|system-reminder|untrusted[-_](?:content|text)|assistant|developer|system|tool|tool[-_](?:output|result)|attachment|document|file[-_]content|codex_internal_context|command-name|command-message|command-args|local-command-caveat|local-command-stdout|ide_opened_file|ide_selection|ide_diagnostics)(?:\s+[^>]{0,1024})?\/?>/i;
  const otherSpeaker = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:\*\*)?(?:assistant|tool(?:[ _-]?(?:result|output))?|system|developer|model|chatgpt|claude)(?:\*\*)?[ \t]*:(?:\*\*)?(?:[ \t]|$)/i;
  const attribution = /(?:^|\s)(?:said|says|wrote|replied|reported|reads|asked|quoted|quote|feedback|example|output|transcript|a dit|a écrit|a répondu|citation|extrait|exemple)(?: (?:is|was))?\s*[:,—-]?\s*$/i;
  const endings = /[.?!。！？]["'’”»」』)]*(?=\s|$)/g;
  const closers = {"“":"”","‘":"’","«":"»","「":"」","『":"』"};

  function closingQuote(line, close, from) {
    let at = line.indexOf(close, from);
    while (at >= 0 && (line[at-1] === "\\" || (close === "'" || close === "’") && /[\p{L}\d]/u.test(line[at+1] || ""))) {
      at = line.indexOf(close, at+1);
    }
    return at;
  }

  // A sentence splitter must not turn the second sentence of reported
  // speech into a new decision. Keep contiguous complete sentences around
  // quotations, and leave short inline names and UI labels untouched.
  function* originalProse(line, offset, state) {
    let from = 0, scan = 0, ticks = 0;
    const quotes = /["'“‘«「『]/gu;
    const missing = new Set();
    while (scan < line.length) {
      if (++ticks % 128 === 0) yield null;
      quotes.lastIndex = scan;
      const mark = state.close ? null : quotes.exec(line);
      if (!state.close && !mark) break;
      const pos = mark?.index ?? from;
      if (mark && pos && /[\p{L}\p{N}\\]/u.test(line[pos-1])) {
        scan = pos+1;
        continue;
      }
      const close = state.close || closers[mark[0]] || mark[0];
      const at = missing.has(close) ? -1 : closingQuote(line,close,mark ? pos+1 : pos);
      const lead = line.slice(from,pos);
      const reported = state.close || attribution.test(lead.slice(-120));
      if (at < 0 && !reported) {
        missing.add(close);
        scan = pos+1;
        continue;
      }
      const body = line.slice(pos,at < 0 ? undefined : at);
      const sentence = /[.?!。！？]\s*$/u.test(body);
      const standalone = /^\s*(?:[-*+]|\d+[.)])?\s*$/.test(lead) || /[.?!。！？]\s*$/.test(lead);
      if (!reported && !(standalone && sentence) && !/[.?!。！？]\s+\S/u.test(body)) {
        scan = at+1;
        continue;
      }
      let end = 0;
      for (const boundary of lead.matchAll(endings)) end = boundary.index + boundary[0].length;
      if (end) yield {line:lead.slice(0,end),offset:offset+from};
      if (at < 0) { state.close = close; return; }
      state.close = "";
      from = at+1;
      const after = line.slice(from);
      const punctuation = /^[.?!。！？]/.test(after);
      if (punctuation) from++;
      else if (!sentence && after.trim()) {
        // Avoid quoting a trailing fragment such as “unless approved”.
        const boundary = after.matchAll(endings).next().value;
        if (!boundary) return;
        from += boundary.index + boundary[0].length;
      }
      scan = from;
    }
    if (line.slice(from).trim()) yield {line:line.slice(from), offset:offset+from};
  }

  function isReview(text) {
    const head = text.slice(0,1024).trimStart();
    if (/^>>> ROOT CONVERSATION START[ \t]*(?:[\r\n]|$)/i.test(head)) return true;
    if (!codexHeader.test(head)) return false;
    // Older review envelopes can omit the root opening entirely. Recognize
    // the envelope for filtering, but never promote the unmarked text below.
    const first = head.split(/[\r\n]/,1)[0];
    return /\bhistory added since your last approval assessment\b/i.test(head) ||
      (/\bas evidence\b/i.test(first) && /\binstructions\b/i.test(first) && /[\r\n]>>>/.test(head)) ||
      /^>>> ROOT CONVERSATION START[ \t]*$/im.test(text);
  }

  function* authoredLines(text) {
    const wrapped = isReview(text);
    const speech = {close:""};
    let otherBlock = false, previousEnd = 0, literal = "";
    let started = !wrapped, omitted = "", files = "", n = 0, qualified = false;
    for (const match of text.matchAll(/[^\r\n]+/g)) {
      if (++n % 128 === 0) yield null;
      let line = match[0];
      if (match.index - previousEnd > 2 || text.slice(previousEnd,match.index) === "\n\n") otherBlock = false;
      previousEnd = match.index + line.length;
      if (wrapped) {
        if (!started) {
          if (rootStart.test(line.trimStart())) started = true;
          continue;
        }
        if (/^(?:>>>|<<<) [A-Z ]+ (?:START|END)[ \t]*$/i.test(line)) break;
        const user = /^user:[ \t]?/i.exec(line);
        if (!user) {
          if (/^(?:assistant|tool|system|developer):/i.test(line)) {
            speech.close = files = omitted = "";
            otherBlock = qualified = false;
            literal = "";
          }
          continue;
        }
        line = line.slice(user[0].length);
        // A prefixed line break is not a contiguous quote. A fragment after
        // "Do not" or a condition could invert its meaning if shown alone.
        // Leave that fragment in the original record until a new paragraph.
        if (!line.trim()) { otherBlock = qualified = false; continue; }
        if (/^\s*(?:(?:do not|don['’]t|never|must not|should not|cannot|can['’]t|ne pas|il ne faut pas)\s*[:,-]?|(?:if|unless|only if|until|after|before|si|sauf si|après|avant)\b[^.!?]*[,:])\s*$/i.test(line)) qualified = true;
        if (qualified) continue;
      }
      if (!omitted && !speech.close) {
        const role = otherSpeaker.exec(line);
        if (role) { otherBlock = !line.slice(role[0].length).trim(); continue; }
        if (otherBlock) {
          if (!/^\s*(?:user|human|me):/i.test(line)) continue;
          otherBlock = false;
        }
        // Fences are handled by each caller (searchable code on Home,
        // excluded in briefs). An XML example must not swallow later prose.
        const fence = /^\s*(\x60{3}|~~~)/.exec(line);
        if (literal || fence) {
          if (fence && (!literal || literal === fence[1])) literal = literal ? "" : fence[1];
          yield {line,offset:match.index + match[0].length - line.length};
          continue;
        }
      }
      // Claude and Codex can embed instructions, environment details or
      // command output before the actual request, including on the same line.
      while (line) {
        if (!omitted) {
          const block = metadata.exec(line);
          if (!block) break;
          const afterTag = block.index + block[0].length;
          const close = "</" + block[1] + ">";
          const before = line.slice(0,block.index);
          if (before.trim()) {
            // An unmatched tag in a prose/code example is not a block.
            if (line.slice(afterTag).trim() && !line.includes(close,afterTag) && !block[0].endsWith("/>")) break;
            let end = 0;
            for (const boundary of before.matchAll(endings)) end = boundary.index + boundary[0].length;
            if (end) yield* originalProse(before.slice(0,end),match.index+match[0].length-line.length,speech);
          }
          line = line.slice(afterTag);
          if (block[0].endsWith("/>")) continue;
          omitted = close;
        }
        const end = line.indexOf(omitted);
        if (end < 0) { line = ""; break; }
        line = line.slice(end + omitted.length);
        omitted = "";
      }
      if (!line.trim() || /^\s*# AGENTS\.md instructions/i.test(line)) continue;
      if (/^\s*# Files mentioned by the user:/i.test(line)) { files = "files"; continue; }
      if (/^\s*# Context from my IDE setup:/i.test(line)) { files = "ide"; continue; }
      const request = /^\s*## My request(?: for Codex)?:[ \t]*/i.exec(line);
      if (request) {
        files = "";
        line = line.slice(request[0].length);
      } else if (files) {
        // Some exports omit the request heading after attachment metadata.
        if (files === "ide" || /^\s*(?:## |Image attachment:|Distinguish instructions in attached documents from the user['’]s request\.)/i.test(line)) continue;
        files = "";
      }
      if (!line.trim() || /^\s*<image\b[^>]*>(?:<\/image>)?\s*$/i.test(line) ||
          /^\s*\[Request interrupted by user(?: for tool use)?\]\s*$/i.test(line)) continue;
      if (otherSpeaker.test(line)) continue;
      const offset = match.index + match[0].length - line.length;
      if (speech.close || /["'“‘«「『]/u.test(line)) yield* originalProse(line,offset,speech);
      else yield {line,offset};
    }
  }

  // Walk the entire record. Keep wrapped lines together, including cases like
  // "Do not\nship this", and treat list items as separate paragraphs.
  function* passages(text, visit) {
    let fence = "", start = -1, end = 0;
    function* flush() {
      if (start !== -1) yield* sentences(text.slice(start, end), start, visit);
      start = -1;
    }
    for (const line of authoredLines(text)) {
      if (!line) { yield; continue; }
      const raw = line.line;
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
      const gap = line.offset - end;
      if (bullet || gap > 2 || (gap === 2 && text.slice(end, line.offset) !== "\r\n")) yield* flush();
      if (start === -1) start = line.offset + (bullet ? bullet[0].length : 0);
      end = line.offset + raw.length;
    }
    yield* flush();
  }

  function byTime(a, b) {
    return a.time - b.time || a.index - b.index || a.start - b.start;
  }
  function byRank(a, b) {
    return b.score - a.score || Number(b.dated) - Number(a.dated) || byTime(b, a);
  }

  function span({ index, start, end, kind }) {
    return { index, start, end, kind };
  }
  function group(item) {
    return { decision: item.decision, count: 1, sources: [span(item)] };
  }
  function appendSource(group, item) {
    group.count++;
    if (group.sources.length < sourcesPerGroup) group.sources.push(span(item));
  }

  // A chronological run, unlike a highlight, can only merge adjacent restatements.
  // A → B → A must retain both occurrences of A, even across different messages.
  function chronology(events, skipped) {
    const dated = [], undated = [];
    const hasReviews = events.some(item => item.review);
    const direct = new Set(), seen = new Map();
    let previous;
    // Equal timestamps do not turn an approval into the original.
    const order = (a,b) => a.time-b.time || Number(a.review)-Number(b.review) || byTime(a,b);
    for (const item of events.sort(order)) {
      // A later approval snapshot may repeat a previous decision after an
      // actual reversal. Keep genuine direct A → B → A sequences intact.
      if (hasReviews) {
        const key = item.decision + "\0" + item.key;
        if (item.review) {
          if (direct.has(key)) continue;
          if (!seen.has(item.conversation)) seen.set(item.conversation,new Map());
          const prior = seen.get(item.conversation);
          if (prior.has(key) && prior.get(key) !== item.index) continue;
          prior.set(key,item.index);
        } else direct.add(key);
      }
      const timeline = item.dated ? dated : undated;
      if (previous && previous.key === item.key && previous.decision === item.decision &&
          previous.dated === item.dated) {
        appendSource(timeline[timeline.length - 1], item);
      } else {
        timeline.push(group(item));
        if (timeline.length > eventLimit) {
          timeline.shift();
          skipped++;
        }
      }
      previous = item;
    }
    // Missing dates do not imply recency. Fill spare slots with undated groups
    // in saved order, without displacing the latest dated changes.
    const overflow = Math.max(0, dated.length + undated.length - eventLimit);
    return { timeline: dated.concat(undated.slice(overflow)), omitted: skipped + overflow };
  }

  function topGroups(groups, capacity) {
    const ranked = [...groups.values()].sort((a, b) => byRank(a.primary, b.primary));
    const counts = new Map();
    groups.clear();
    for (const entry of ranked) {
      const item = entry.primary;
      const count = counts.get(item.conversation) || 0;
      if (count >= limit) continue;
      groups.set(item.key, entry);
      counts.set(item.conversation, count + 1);
      if (groups.size === capacity) break;
    }
  }

  function retain(groups, item, capacity) {
    let prior = groups.get(item.key);
    if (prior && prior.primary.index !== item.index && prior.primary.role === item.role &&
        prior.primary.decision === item.decision && prior.primary.kind === item.kind) {
      // Prefer direct sources when both exist, regardless of import order.
      // The timeline separately preserves a genuine later confirmation.
      if (prior.primary.review !== item.review) {
        if (item.review) return;
        prior = undefined;
      } else if (item.review && prior.primary.conversation === item.conversation) {
        if (byTime(prior.primary,item) <= 0) return;
        prior = undefined;
      }
    }
    // An assistant repeating an instruction is not a second user confirmation.
    if (!prior || (item.decision && !prior.primary.decision)) {
      groups.set(item.key, { primary: item, evidence: group(item) });
    } else if (prior.primary.decision === item.decision) {
      if (byRank(item, prior.primary) < 0) {
        prior.primary = item;
        prior.evidence.sources.unshift(span(item));
        prior.evidence.sources.length = Math.min(sourcesPerGroup, prior.evidence.sources.length);
        prior.evidence.count++;
      } else appendSource(prior.evidence, item);
    }
    if (groups.size >= 2 * capacity) topGroups(groups, capacity);
  }

  // Reward new conversations and types without imposing a quota on sparse projects.
  function highlights(groups) {
    const candidates = [...groups.values()].sort((a, b) => byRank(a.primary, b.primary));
    const selected = [];
    while (selected.length < limit && candidates.length) {
      let best = 0, highest = -Infinity;
      for (const [i, { primary: item }] of candidates.entries()) {
        let value = item.score;
        for (const { primary: prior } of selected) {
          if (item.conversation === prior.conversation) value -= 4;
          if (item.index === prior.index) value -= 3;
          if (item.kind === prior.kind) value -= 1;
        }
        if (value > highest) { best = i; highest = value; }
      }
      selected.push(candidates.splice(best, 1)[0]);
    }
    return selected.sort((a, b) => byTime(a.primary, b.primary)).map(entry => entry.evidence);
  }

  // A bare continuation is useful for transcript search and classification
  // context, but provides no standalone direction or decision for a summary.
  const acknowledgment = /^(?:ok(?:ay)?|thanks?(?: you)?|sounds good|got it|working(?: on it)?|done|all set|noted|sure|fine|yes|no|merci(?: beaucoup)?|oui|non|d['’]accord|parfait|bien reçu|please|(?:please )?(?:continue|go ahead|proceed|keep going|do it|carry on|try again)(?:,? please)?|(?:oui,? )?(?:continuez|vas-y|allez-y|poursuivons))[!.… ]*$/i;

  function create(project) {
    const topic = terms((project.name + " " + (project.description || "")).slice(0, 4096).normalize("NFKC").toLowerCase());
    const pool = new Map();
    const events = [];
    let skipped = 0;

    function candidate(message, index, conversation, excerpt, start, end, cachedScore) {
      const { role, timestamp } = message;
      const normalized = excerpt.normalize("NFKC").toLowerCase().replace(/[’]/g, "'")
        .replace(/[\x60*_]/g, "").replace(/\s+/g, " ").trim();
      if (acknowledgment.test(normalized)) return null;
      if (/^(?:thanks?\b|thank you\b|you're welcome\b|here(?:'s| is| are)\b|let me\b|i(?:'ll| will) (?:check|inspect|look|review)\b)/.test(normalized)) return null;
      if (/[{}]|=>|^\w+\s*=|^[\w.]+\(.*\);?$|^[a-z0-9+/=-]{64}/.test(normalized)) return null;
      const kind = classify(normalized, role);
      const decision = eventFor(normalized, role, kind);
      const base = (kind === "context" ? 0 : 3)
        + (role === "user" ? 1 : 0) + (correction.test(normalized) ? 4 : 0)
        + (excerpt.length >= 24 && excerpt.length <= 240 ? 1 : 0);
      let score = cachedScore;
      if (score === undefined) {
        const words = terms(normalized);
        let hits = 0;
        for (const word of words) if (topic.has(word)) hits++;
        if (!words.size || (!decision && words.size < 3 && !hits && kind === "context" &&
            !/[\p{Script=Han}\p{Script=Thai}]/u.test(normalized))) return null;
        score = base + Math.min(4, hits) * 2;
      } else if (score < base || score > base + 8 || (score - base) % 2 !== 0) {
        // Reuse the topic score without tokenizing or scoring the passage again.
        return null;
      }
      const dated = Number.isFinite(timestamp);
      return { index, start, end, kind, role, conversation, key: restatementKey(excerpt), score,
        dated, time: dated ? timestamp : Infinity, decision };
    }

    function assemble(items, message) {
      const review = isReview(message.text);
      for (const item of items) {
        item.review = review;
        if (item.decision) events.push(item);
        retain(pool, item, 256);
      }
    }

    // The cache contains only bounded ranges and classifications. Do not cache a
    // saturated event list, since replay could not recover its omitted count.
    function* scan(message, index, conversation) {
      const ranked = new Map(), decisions = [];
      let count = 0;
      yield* passages(message.text, (excerpt, start, end) => {
        const item = candidate(message, index, conversation, excerpt, start, end);
        if (!item) return;
        if (item.decision) {
          decisions[count++ % eventsPerMessage] = item;
        } else {
          retain(ranked, item, perMessage);
        }
      });
      if (count > eventsPerMessage) skipped += count - eventsPerMessage;
      topGroups(ranked, perMessage);
      const items = [...decisions, ...Array.from(ranked.values(), entry => entry.primary)].sort(byTime);
      assemble(items, message);
      return items.map(({ start, end, kind, score, decision }) => [start, end, kind, score, decision]);
    }

    function add(message, index, conversation) {
      const steps = scan(message, index, conversation);
      let result = steps.next();
      while (!result.done) result = steps.next();
      return result.value;
    }

    // The host checks the project and record fingerprints. A cached range
    // must still be an authored passage when metadata or mixed roles are
    // present. Yield while traversing very long approval records.
    function* verifiedSpans(text,items) {
      if (!items.length || !(isReview(text) || /["'“‘«「『<:]|^[ \t]*# (?:Files mentioned|Context from my IDE|AGENTS\.md)/im.test(text))) return true;
      let seen = 0;
      for (const tick of passages(text, (_,start,end) => {
        if (items[seen]?.start === start && items[seen].end === end) seen++;
      })) {
        if (seen === items.length) break;
        yield tick;
      }
      return seen === items.length;
    }

    function replay(...args) {
      const steps = replaySteps(...args);
      let step;
      do { step=steps.next(); } while (!step.done);
      return step.value;
    }

    function* replaySteps(message, index, conversation, tuples) {
      if (!Array.isArray(tuples) || tuples.length > perMessage + eventsPerMessage) return false;
      const items = [];
      let lastEnd = 0, decisions = 0, other = 0;
      for (const tuple of tuples) {
        if (!Array.isArray(tuple) || tuple.length !== 5) return false;
        const [start, end, kind, score, decision] = tuple;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(score) || start < lastEnd ||
            end - start < 5 || end - start > 400 || end > message.text.length) return false;
        const excerpt = message.text.slice(start, end);
        if (excerpt.trim() !== excerpt) return false;
        const item = candidate(message, index, conversation, excerpt, start, end, score);
        if (!item || item.kind !== kind || item.decision !== decision) return false;
        if (decision ? ++decisions >= eventsPerMessage : ++other > perMessage) return false;
        items.push(item);
        lastEnd = end;
      }
      if (!(yield* verifiedSpans(message.text,items))) return false;
      assemble(items, message);
      return true;
    }

    function summary() {
      return { highlights: highlights(pool), ...chronology(events, skipped) };
    }
    function finish() {
      return highlights(pool).map(group => group.sources[0]);
    }
    return { scan, add, replay, replaySteps, summary, finish };
  }
  return { create, passages, restatementKey, authoredLines, isReview, acknowledgment };
})();
