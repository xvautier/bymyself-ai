"use strict";

// Offline retrieval shared by JavaScriptCore, the desktop renderer and the
// standalone reader. No generated facts: each claim is a verbatim source span.
// All offsets refer to the ORIGINAL string (UTF-16), not its matching copy.
const ContinuityEngine = (() => {
  const { projectList, conversationKey, projectMembership, indexedConversations, ownValue } = ProjectMembership;
  const maxClaims = 5, maxSources = 3, maxSuggestions = 6, maxThreads = 30;
  const imul = Math.imul;
  const words = text => new Set(text.split(/\s+/));
  const fold = text => text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "")
    .replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim();
  const canonical = id => typeof id === "string" ? id.toLowerCase() : "";
  const validDate = t => Number.isFinite(t) && Math.abs(t) <= 8640000000000000;
  const stamp = t => validDate(t) ? t : -Infinity;
  const ignore = words(
    "a about after an and any are as at be been before behind by can could did do does done for from get got had has have " +
    "he her here him his how i if in into is it its just last me more my of on or our out over please show so some " +
    "that the their them then there these they this those through to about under up us was we were what when where " +
    "which who why will with would should you your yet tell explain remind find give said say know not anymore " +
    "au aux avec avons ce ces cet cette comment dans de des du elle en est et fait il je la le les ma mon nous " +
    "on ou par pas pour pourquoi qu que quel quelle quelles quels qui se si son sur un une vous quand " +
    "como con cual cuando de del el en es esta esto fueron ha las los para por que se sin una uno y " +
    "auf das dem den der des die ein eine haben im ist mit sich und vom von wann warum wir wurde zu");
  const syntax = words(
    "again all ago anything back blocker blockers change changes changed changing chose choose context current currently " +
    "decide decided decision decisions different earlier evidence final happen happened history latest most move moved " +
    "need needs new next notes now open outstanding plan plans previous prior project proposals question questions " +
    "reason reasons recent recently review reviewed since source sources status still suggestions switch switched " +
    "timeline today unresolved update updates version left leave off last revisit resume progress remaining remain tasks todo work past summary summarise summarize recap context situation matters regarding topic everything " +
    "quo quoi pending going follow up thing else further according summary summarize state doing previously initial original first finally checkpoint " +
    "a-t-on est-ce d etre convenu fait avant apres ensuite cela ca faire passe precedent precedente ancien suivante " +
    "maintenant dernierement hier premiere etape blocage prochain prochaine nouveau nouvelle donc step task listed " +
    "adopt adopted agreed agree proposal proposed confirmed approved suggest suggested choice choices direction " +
    "choisi choix decide decidee decisions derniere dernier change changement depuis projet reste " +
    "acordamos decision decidimos proyecto cambio cambiamos entschieden entscheidung projekt geandert");
  const weak = words(
    "also app assistant before build check code conversation conversations create data done error example file files " +
    "help here issue latest local need notes only please program project projects question should software source system " +
    "task tasks test text tool tools update user using want working work would write make let use into first fix " +
    "added agent codex claude gemini copilot ai model message import review complete completed related return " +
    "have without using changes version current called from branch ready name problem next setup version today " +
    "here need might could should possible public private something some adding");
  const roots = new Map();
  for (const group of [
    "water watering watered", "schedule scheduled scheduling schedules", "ship shipping ships shipped",
    "release releases released releasing", "test tests testing tested retest retested retesting check checks checking checked",
    "verify verified verification validate validation validated", "sync syncing synchronization synced",
    "fail failed fails failure failures failing", "pass passed passing passes", "block blocking blocked",
    "use using used uses", "deploy deployment deployed deploying", "launch launching launched launches",
    "install installing installed installation installer", "backup backups", "rollback rollbacks",
    "package packaging packaged packages", "support supported supports supporting", "run ran running",
    "choose chose chosen choosing", "switch switched switching", "move moved moving",
    "decision decisions decide decided", "change changed changes changing", "proposal proposed suggest suggested",
    "cost costs costing price pricing", "reason why rationale", "time timing date dates",
    "monday mondays", "tuesday tuesdays", "wednesday wednesdays", "thursday thursdays",
    "friday fridays", "saturday saturdays", "sunday sundays"
  ]) {
    const [head, ...rest] = group.split(" ");
    for (const variant of rest) roots.set(variant, head);
  }
  const root = term => roots.get(term) || (/^[a-z]{4,}s$/.test(term) && !/(?:ss|is|us|ws|os|as|cs)$/.test(term) ? term.slice(0,-1) : term);
  function tokenize(value) {
    const found = [];
    for (const part of value.matchAll(/(?:\.net|[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*(?:\+\+|#)?)/gu)) {
      const word = part[0];
      if (word.length > 80 || ignore.has(word)) continue;
      if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word)) {
        const chars = Array.from(word);
        if (chars.length === 1) found.push(word);
        for (let i=1; i<chars.length; i++) found.push(chars[i-1] + chars[i]);
      } else if (word.length > 1 || /\d/.test(word)) {
        found.push(root(word));
        if (/[._-]/.test(word)) {
          for (const key of word.split(/[._-]/)) if (key.length > 1 && !ignore.has(key)) found.push(root(key));
        }
      }
    }
    return [...new Set(found)];
  }

  // Checkpoint fingerprints are local change indicators only. Never use them
  // to authenticate a passage. The host revalidates every selected citation.
  function fingerprint(values) {
    let a = 0x811c9dc5, b = 0x9e3779b9;
    for (const value of values) {
      const text = String(value ?? "");
      a = imul(a ^ text.length, 16777619);
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        a = imul(a ^ c, 16777619);
        b = imul(b ^ c, 0x5bd1e995);
        b ^= b >>> 15;
      }
      b ^= a;
    }
    return (a >>> 0).toString(36) + "-" + (b >>> 0).toString(36);
  }
  function digest(record) {
    return fingerprint([conversationKey(record), record.role, record.timestamp, record.text]);
  }

  // Resolve a clicked passage or a reviewed suggestion with exactly the same
  // case handling and exclusion rules that produced the original result.
  function reviewIndex(data) {
    // Copy the array to avoid stale WeakMap hits after in-place edits. Never
    // mutate the imported data or create associations implicitly.
    const records = (data?.records || []).slice();
    const projects = [...new Map(projectList(data).map(p => [canonical(p.id), p])).values()];
    const excluded = new Set(), overrides = Object.create(null);
    for (const [projectID, map] of Object.entries(data?.projectEvidenceOverrides ?? {})) {
      if (!map || typeof map !== "object") continue;
      const id = canonical(projectID);
      overrides[id] ??= Object.create(null);
      for (const [key, decision] of Object.entries(map)) {
        if (decision === false) excluded.add(key);
        // A contradictory duplicate key with different case must not reinstate an exclusion.
        if (overrides[id][key] !== false) overrides[id][key] = decision;
      }
    }
    const membership = projectMembership(records, projects, data.recordProjects, overrides);
    return {projects,threads:indexedConversations(records),membership,excluded};
  }

  function snapshot(data) {
    const {projects,threads,membership,excluded} = reviewIndex(data);
    const listing = new Map(projects.map(project => [canonical(project.id), {
      project, threads: [], review: ownValue(data.continuity?.checkpoints,canonical(project.id))
    }]));
    const free = [];
    for (const thread of threads.values()) {
      const projectsHere = membership.get(thread.key);
      if (projectsHere) for (const id of projectsHere) listing.get(canonical(id)).threads.push(thread);
      else if (!excluded.has(thread.key)) free.push(thread);
    }
    return {listing, threads, free, membership, excluded};
  }

  function checkpoint(data, projectID) {
    const project = snapshot(data).listing.get(canonical(projectID));
    const fingerprints = Object.create(null);
    for (const thread of project?.threads ?? []) {
      for (const record of thread.records) fingerprints[record.id] = digest(record);
    }
    return {fingerprints};
  }
  function reviewOf(project) {
    const review = project.review;
    return validDate(review?.reviewedAt) && review.fingerprints && typeof review.fingerprints === "object" &&
      !Array.isArray(review.fingerprints) ? review : null;
  }

  const decision = /^(?:(?:we|i)(?:'ve| have)? )?(?:decided|agreed|chose|chosen|approved|adopted|selected|settled on|ruled out|rejected|went with)\b|^(?:our |my |the )?(?:final )?decision(?: is\b|:)|^(?:we|i) (?:choose|approve|adopt|reject)\b|^(?:(?:nous (?:avons |allons )?|on a |j'ai )(?:decide|choisi|approuve|adopte)|(?:hemos )?(?:decidimos|acordamos|elegimos)|wir haben .*entschieden)\b|^(?:我们决定|決定しました)/;
  const changed = /^(?:(?:we|i)(?:'ve| have)? )?(?:switched|changed|replaced|reverted|abandoned|reversed|dropped|rescheduled|postponed|rolled back|no longer|stopped using|moved .{0,90}\b(?:to|from))\b|^(?:reversal|correction):|^(?:(?:nous avons |on a |j'ai )(?:change|remplace|deplace|abandonne|modifie|reporte)|cambiamos|reemplazamos|reportamos|wir haben .*geandert)\b|^我们改/;
  const directive = /^(?:please|hold|check|do not|don't|never|always|keep|use|stop|continue|install|ship|deploy|switch|adopt|move|implement|verify|test|ensure|release|deliver|do|avoid|require|remove|reject|add|make|replace|build|publish|let's|veuillez|utiliser|garantir)\b/;
  const proposal = /\b(?:suggest(?:ed)?|recommend(?:ed)?|propose(?:d)?|might|should|could|perhaps|maybe|consider|wonder|would|plan to|intend to|proposons|suggere|pourrait|sugiero|podria)\b/;
  const blocker = /\b(?:still needs?|still requires?|pending|outstanding|open issue|not (?:yet |been )?(?:tested|verified|ready|done|signed|released|shipped|supported)|missing|blocked|await(?:s|ing)|need to|needs?|must|todo|to-do|follow[- ]up|remaining|unresolved|waiting|depends? on|cannot|can't|failed|failure|en attente|reste a|devons|bloque|pendiente)\b/;
  const report = /\b(?:passed|implemented|completed|shipped|released|tested|verified|built|finished|fixed|installed|resolved|deployed|sent|saved|launched|confirmed|tested|published|closed|worked|done|reussi|termine|resolu|completado)\b/;
  const causal = /\b(?:because|since|owing to|due to|so (?:that|we|i)|in order to|the reason|to avoid|as a result|parce que|car|en raison|pour eviter|porque|ya que|weil|deshalb)\b|因为/;
  const isDecision = kind => kind === "Decision" || kind === "Change";
  function kindOf(text, role, partial) {
    if (partial || /^(?:["'“‘«]|(?:e\.g\.|example|for example|hypothetical|quote|from the log|suppose|imagine)\b)/.test(text)) return "Evidence";
    if (/[?？][»"')\]]*$/.test(text)) return "Question";
    const normalized = text.replace(/^(?:(?:actually|instead|now|no),? )/, "");
    if (role === "user") {
      if (changed.test(normalized)) return "Change";
      if (decision.test(normalized)) return "Decision";
    }
    if (proposal.test(text) || /^(?:i|we)\x27ll\b/.test(text)) return "Proposal";
    if (role === "user" && directive.test(normalized)) return "Direction";
    if (role === "assistant" && directive.test(normalized)) return "Proposal";
    if (blocker.test(text)) return "Blocker";
    if (report.test(text) || changed.test(normalized) || decision.test(normalized)) return "Report";
    return "Evidence";
  }

  // A Codex review can quote several roles in a single user message. Only
  // prefixed root user passages are user evidence. Do not convert tool output,
  // AGENTS instructions or path metadata into decisions. Keep offset arithmetic
  // in raw strings even for CRLF, combining marks and astral characters.
  const consoleOutput = /^(?:[>#$|{}]|https?:\/\/|\[\{|\[(?:info|warn(?:ing)?|debug|trace|error|fatal)\]|(?:info|warn(?:ing)?|debug|trace|error|fatal):|npm (?:ERR|WARN)|(?:build|test|tool) log[.:]|at [\w.$]+ \(|\d{4}-\d\d-\d\d[T ]\d\d:\d\d:)/i;
  const markup = /<\/?[a-z][\w-]*(?:\s+[^>]{0,500})?\/?>/i;
  const lowValue = /^(?:ok(?:ay)?|thanks?(?: you)?|sounds good|got it|working(?: on it)?|done|all set|noted|sure|fine|yes|no)[!.… ]*$/i;
  function* lines(text) {
    const head = text.slice(0,4096).trimStart();
    const wrapped = /^The following is the Codex agent (?:conversation )?history\b/i.test(head) &&
      /^>>> ROOT CONVERSATION START[ \t]*$/m.test(head);
    let inRoot = !wrapped, omitted = "", fence = "", files = false, n = 0;
    for (const match of text.matchAll(/[^\r\n]+/g)) {
      if (++n % 128 === 0) yield null;
      let line = match[0], offset = match.index;
      if (wrapped) {
        if (!inRoot) { if (/^>>> ROOT CONVERSATION START[ \t]*$/.test(line)) inRoot = true; continue; }
        if (/^(?:>>>|<<<) [A-Z ]+ (?:START|END)[ \t]*$/.test(line)) break;
        const user = /^user:[ \t]?/i.exec(line);
        if (!user) continue;
        offset += user[0].length;
        line = line.slice(user[0].length);
      }
      if (omitted) {
        const close = line.indexOf(omitted);
        if (close < 0) continue;
        line = line.slice(close + omitted.length);
        offset = match.index + match[0].length - line.length;
        omitted = "";
      }
      const marker = /^\s*(\x60{3}|~~~)/.exec(line);
      if (marker) {
        if (!fence || marker[1] === fence) fence = fence ? "" : marker[1];
        continue;
      }
      if (fence) { yield {line,offset,technical:true}; continue; }
      if (/^\s*# AGENTS\.md instructions/i.test(line)) continue;
      const meta = /^\s*<(INSTRUCTIONS|environment_context|system-reminder|app-context)>/.exec(line);
      if (meta) {
        omitted = "</" + meta[1] + ">";
        const close = line.indexOf(omitted);
        if (close < 0) continue;
        line = line.slice(close + omitted.length);
        offset = match.index + match[0].length - line.length;
        omitted = "";
      }
      if (/^\s*# (?:Files mentioned by the user|Context from my IDE setup):/.test(line)) files = true;
      if (/^\s*## My request(?: for Codex)?:/.test(line)) {
        const prefix = /^\s*## My request(?: for Codex)?:[ \t]*/.exec(line)[0];
        files = false;
        line = line.slice(prefix.length);
        offset += prefix.length;
      }
      if (!files) {
        const bullet = /^\s*(?:[-*+]|\d+[.)])\s+/.exec(line);
        if (bullet) { offset += bullet[0].length; line = line.slice(bullet[0].length); }
        yield {line,offset,technical:consoleOutput.test(line.trimStart()) || markup.test(line)};
      }
    }
  }

  // Preserve a qualification such as "Do not\nship" on a wrapped line.
  // Only join untouched, contiguous lines from the same paragraph.
  function* paragraphs(text) {
    let current;
    for (const row of lines(text)) {
      if (!row) { yield null; continue; }
      const end = current ? current.offset + current.line.length : -1;
      if (current && !current.technical && !row.technical && row.offset - end <= 2 && current.line.length + row.line.length < 580 &&
          !/[.?!。！？:]\s*$/.test(current.line) && /^(?:\r\n|[\r\n])$/.test(text.slice(end, row.offset))) {
        current.line = text.slice(current.offset,row.offset + row.line.length);
      } else {
        if (current) yield current;
        current = row;
      }
    }
    if (current) yield current;
  }

  // Avoid splitting UTF-16 pairs or common extended graphemes at a window
  // edge so the same source range can be highlighted on both platforms.
  const extender = /[\p{M}\p{Emoji_Modifier}\u200d\udc00-\udfff]/u;
  function safeBoundary(text,index) {
    return index === 0 || index === text.length ||
      (text[index-1] !== "\u200d" && !extender.test(String.fromCodePoint(text.codePointAt(index))));
  }

  function* passages(record) {
    const role = String(record.role ?? "").toLowerCase();
    let n = 0;
    for (const line of paragraphs(record.text)) {
      if (!line) { yield null; continue; }
      let cursor = 0;
      for (const boundary of line.line.matchAll(/[.!?]["'’”*)\]]*(?=\s|$)|[。！？]|$/g)) {
        if (++n % 128 === 0) yield null;
        if (boundary[0] === "." && /\b(?:e\.g|i\.e|mr|ms|dr|vs|[a-z]\.[a-z])$/i.test(line.line.slice(Math.max(0,boundary.index-5),boundary.index))) continue;
        const end = boundary.index + boundary[0].length;
        const start = cursor;
        cursor = end;
        // Very long passages are searchable in short, exact, overlapping
        // windows. Such fragments are never treated as choices or commitments.
        const partial = end - start > 600;
        for (let i=start; i<end; i+=480) {
          if (++n % 128 === 0) yield null;
          let from = i, to = Math.min(i + 600,end);
          while (from < to && !safeBoundary(line.line,from)) from++;
          while (to > from && !safeBoundary(line.line,to)) to--;
          const raw = line.line.slice(from,to);
          const quote = raw.trim();
          if (quote.length >= 3) {
            const normalized = fold(quote);
            const offset = line.offset + from + raw.indexOf(quote);
            const technical = line.technical || lowValue.test(quote) || !/\p{L}/u.test(quote);
            const kind = kindOf(normalized,role,partial || technical);
            yield {record, start:offset, end:offset+quote.length, quote, normalized, kind, technical,
              time:stamp(record.timestamp), role};
          }
          if (to === end) break;
        }
      }
    }
  }

  // Keep exact originals off the wire and out of the encrypted state. A
  // WeakMap entry lives only while its result is available for inspection.
  // Copy the primitive fields, not the mutable record or a lossy fingerprint.
  const reviewedCitations = new WeakMap(), reviewedSuggestions = new WeakMap();
  const recordFields = ["id","sourceID","relativePath","sourceName","role","timestamp","text","projectHint"];
  const original = record => recordFields.map(field => record[field]);
  const unchanged = (record,saved) => record && recordFields.every((field,i) => record[field] === saved[i]);
  const matches = (item,saved) => Object.keys(saved).every(field => item[field] === saved[field]);

  function citation(hit,projectID,scope) {
    const {record, start, end, quote, kind} = hit;
    const cite = {recordID:record.id, start, end, quote, sourceName:record.sourceName, role:record.role,
      ...(projectID && !scope ? {narrowedProjectID:projectID} : {}),
      ...(validDate(record.timestamp) ? {timestamp:record.timestamp} : {}), kind};
    reviewedCitations.set(cite,{fields:{...cite,timestamp:cite.timestamp},record:original(record),projectID,scope});
    return cite;
  }
  function matchesCitation(cite,record,scope,included) {
    const saved = reviewedCitations.get(cite);
    // A named project in an All conversations question narrows the actual
    // evidence even though the visible scope stays All conversations.
    return !!saved && canonical(saved.scope) === canonical(scope) &&
      (!included || !saved.projectID || included.includes(saved.projectID)) &&
      matches(cite,saved.fields) && unchanged(record,saved.record);
  }

  function matchesChoice(idea,row,records) {
    const saved = reviewedSuggestions.get(idea);
    const thread = saved?.threads.get(row.key);
    return !!thread && matches(idea,saved.fields) && matches(row,thread.fields) &&
      records?.length === thread.records.length && records.every((record,i) => unchanged(record,thread.records[i]));
  }

  // Keep a bounded set even for a vault full of repeated decisions. Equal
  // excerpts in different roles never turn a proposal into corroboration.
  function ranked(a,b) {
    return b.score - a.score || b.time - a.time || b.ordinal - a.ordinal || b.start - a.start;
  }
  function pool(projectID,scope=projectID) {
    const groups = new Map();
    function add(candidate) {
      const key = candidate.role + "\0" + candidate.kind + "\0" + candidate.quote.normalize("NFC").replace(/\s+/g, " ").replace(/[.!]$/, "");
      const group = groups.get(key);
      if (group) {
        group.push(candidate);
        group.sort(ranked);
        if (group.length > maxSources) group.pop();
      } else {
        groups.set(key, [candidate]);
        if (groups.size > 128) {
          const ordered = [...groups].sort((a,b) => ranked(a[1][0],b[1][0]));
          for (const [oldKey] of ordered.slice(64)) groups.delete(oldKey);
        }
      }
    }
    function list() {
      return [...groups.values()].map(group => ({
        ...group[0], sources:group.map(hit=>citation(hit,projectID,scope))
      })).sort(ranked);
    }
    return {add,list};
  }

  function claims(hits) {
    return hits.slice(0,maxClaims).map(({kind,quote,sources}) => ({kind,text:quote,sources}));
  }

  const relevance = {Change:12, Decision:12, Direction:5, Report:7, Proposal:2, Blocker:9, Question:5, Evidence:1};
  function homeClaims(hits) {
    // Surface a change and one item of each useful kind before spending
    // additional slots on similar updates from a single long thread.
    const selected = [];
    for (const kinds of [["Change","Decision"], ["Blocker"], ["Report"], ["Question"], ["Direction"]]) {
      const hit = hits.find(item => kinds.includes(item.kind));
      if (hit) selected.push(hit);
    }
    for (const item of hits) {
      if (selected.length >= maxClaims) break;
      if (!selected.includes(item)) selected.push(item);
    }
    return claims(selected.sort(ranked));
  }

  function projectState(row) {
    const review = reviewOf(row);
    const unseen = new Set(Object.keys(review?.fingerprints || {}));
    let added = 0, changed = 0, total = 0, last = -Infinity;
    return {
      review,
      track(record) {
        total++;
        last = Math.max(last, stamp(record.timestamp));
        if (!unseen.delete(record.id)) { added++; return true; }
        if (review.fingerprints[record.id] !== digest(record)) { changed++; return true; }
        return false;
      },
      result() {
        const previous = Number.isSafeInteger(review?.removed) && review.removed > 0 ? review.removed : 0;
        return {id:row.project.id, name:row.project.name, conversationCount:row.threads.length, messageCount:total,
          ...(validDate(last) ? {updatedAt:last} : {}),
          ...(review ? {reviewedAt:review.reviewedAt} : {}),
          added, changed, removed:unseen.size + previous, nextStep:typeof review?.nextStep === "string" ? review.nextStep : ""};
      }
    };
  }

  const genericFolders = words(
    "users home dev src app work projects project repos notes downloads temp tmp documents desktop workspace " +
    "sessions archived_sessions chats history data exports logs claude codex gemini copilot antigravity " +
    "public private library untitled default root var share files conversations imports chat main sample");
  const opaque = /\p{C}|[@<>]|[a-f0-9]{12,}|\d{5}|^\.|^(?:rollout|session|thread|conversation|chat|transcript|export|untitled)[-_.\d]|(?:secret|password|api[-_]?key|access[-_]?token)/iu;
  function usable(label) {
    return label && label.length <= 55 && !opaque.test(label) &&
      /[\p{L}]{2}/u.test(label) && !genericFolders.has(fold(label));
  }
  function folder(path) {
    if (typeof path !== "string" || path.length > 4096) return "";
    const parts = path.split(/[\\/]/).filter(Boolean);
    const leaf = parts.at(-1)?.trim();
    if (/^(?:users|home)$/i.test(parts.at(-2)) || !usable(leaf)) return "";
    if (/^-(?:users|home)-/i.test(leaf)) {
      // Claude can encode an absolute path as a hyphenated directory name.
      const safe = /^-(?:users|home)-.+?-(?:dev|projects|repos|work|src)-(.+)$/i.exec(leaf)?.[1];
      return usable(safe) ? safe : "";
    }
    return /^(?:[a-z]:|[~.-])/i.test(leaf) ? "" : leaf;
  }
  function threadInfo(thread) {
    const first = thread.records[0];
    const path = String(first.relativePath || "").split(/[\\/]/);
    const filename = path.pop()?.replace(/\.(?:txt|jsonl?|md|markdown)$/i, "") ?? "";
    const sourceName = String(first.sourceName || "").split(/[\\/]/).at(-1) || "Local source";
    const title = usable(filename) ? filename : sourceName + " conversation";
    const row = {key:thread.key, title, sourceName, messageCount:thread.records.length, recordID:first.id};
    let hint = "", time = -Infinity, samples = [];
    for (const item of thread.records) {
      time = Math.max(time, stamp(item.timestamp));
      if (!hint) hint = folder(item.projectHint) || folder(/<cwd>([^<\r\n]+)<\/cwd>/i.exec(item.text.slice(0,4096))?.[1]);
      if (samples.length < 8 && (item.role === "user" || item.role === "transcript")) {
        const words = item.text.slice(0,600);
        if (!/^(?:# AGENTS\.md|The following is the Codex agent|<)/i.test(words) &&
            !/\b(?:password|passphrase|secret|api[_ -]?key|bearer|token)\b/i.test(words)) samples.push(words);
      }
    }
    if (!hint) hint = folder(path.join("/"));
    if (usable(filename)) samples.unshift(filename);
    // Use short, local noun phrases only. Never suggest personal paths, secrets
    // or assistant boilerplate as a project name.
    const terms = new Map();
    if (hint) return {row, hint, time, terms, ordinal:thread.index};
    for (const sample of samples) {
      const plain = sample.replace(/\S*(?:@|[\\/]|=|:)\S*/g," ");
      let last = "", end = 0;
      for (const m of plain.matchAll(/[\p{L}][\p{L}\p{M}\p{N}]*/gu)) {
        const term = fold(m[0]);
        if (term.length < 3 || term.length > 26 || !usable(m[0]) || ignore.has(term) || syntax.has(term) || weak.has(term)) {
          last = ""; continue;
        }
        if (!terms.has(term)) terms.set(term, m[0]);
        if (last && last !== term && /^[\s_-]+$/.test(plain.slice(end,m.index))) {
          terms.set(last+" "+term, terms.get(last)+" "+m[0]);
        }
        last = term;
        end = m.index + m[0].length;
      }
    }
    return {row, hint, time, terms, ordinal:thread.index};
  }
  const ideaKey = text => fold(text).replace(/[_.\s-]+/g," ");
  function* suggest(free, listing, dismissed) {
    const groups = new Map(), existing = new Map();
    function group(key, name, source, priority, projectID) {
      if (!groups.has(key)) groups.set(key,{key, name, source, priority, projectID, threads:[], last:-Infinity});
      return groups.get(key);
    }
    function link(group, thread) {
      group.threads.push(thread);
      group.last = Math.max(group.last, thread.time);
    }
    const workspace = new Map();
    for (const {project, threads} of listing.values()) {
      const id = canonical(project.id);
      const names = new Set([ideaKey(project.name)]);
      const alias = project.name.split(/\s*(?:·|:|—)\s*|\s+-\s+/)[0].trim();
      if (usable(alias) && alias.length >= 3 && !weak.has(fold(alias))) names.add(ideaKey(alias));
      for (const name of names) existing.set(name,project);
      for (const thread of threads) {
        const key = folder(thread.records[0].projectHint);
        if (key) names.add(ideaKey(key));
      }
      for (const name of names) {
        if (!name) continue;
        if (!workspace.has(name)) workspace.set(name,id);
        else if (workspace.get(name) !== id) workspace.set(name,null); // ambiguous
      }
    }
    for (let i = 0; i < free.length; i++) {
      if (!(i % 32)) yield;
      // Retain only the small review row, not the conversation's full
      // vocabulary. Most arbitrary two-word fragments occur only once.
      const {terms, ...item} = threadInfo(free[i]);
      const key = ideaKey(item.hint);
      const match = listing.get(workspace.get(key))?.project;
      if (match) {
        link(group("project:"+canonical(match.id),match.name,"existing",6,match.id),item);
      } else if (key && !workspace.has(key)) {
        link(group("folder:"+key,item.hint,"folder",4),item);
      }
      if (key) continue; // A workspace hint is stronger than incidental words.
      let phraseBudget = 12;
      for (const [name, display] of terms) {
        const found = existing.get(name);
        if (found && workspace.get(name)) {
          link(group("project:"+canonical(found.id),found.name,"existing",6,found.id),item);
        } else if (phraseBudget && (name.includes(" ") || (/^\p{Lu}/u.test(display) && name.length >= 5))) {
          phraseBudget--;
          link(group("phrase:"+name,display,"topic",name.includes(" ") ? 3 : 1),item);
        }
      }
    }
    const used = new Set(), ideas = [], seen = new Set(Array.isArray(dismissed) ? dismissed : []);
    const ordered = [...groups.values()].filter(g => g.source !== "topic" ||
      (g.threads.length > 1 && g.threads.length <= Math.max(12, free.length * .4)))
      .sort((a,b) => b.priority-a.priority || b.threads.length-a.threads.length || b.last-a.last ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    for (const group of ordered) {
      if (ideas.length === maxSuggestions) break;
      const threads = [...new Map(group.threads.filter(t => !used.has(t.row.key)).map(t=>[t.row.key,t])).values()];
      if (!threads.length || (group.source === "topic" && threads.length < 2)) continue;
      const id = "suggestion-"+fingerprint([group.key,...threads.map(t=>t.row.key).sort()]);
      for (const t of threads) used.add(t.row.key);
      if (seen.has(id)) continue;
      const conversations = threads.sort((a,b)=>b.time-a.time || a.ordinal-b.ordinal).slice(0,maxThreads).map(t=>t.row);
      const reason = (group.source === "existing" ? "Matches a saved project by name or workspace." :
        group.source === "folder" ? "Local workspace name matches." : "Shared wording in separate conversations.") +
        (threads.length > maxThreads ? " Showing the latest " + maxThreads + " of " + threads.length + "." : "");
      ideas.push({id, name:group.name, reason, ...(group.projectID ? {projectID:group.projectID} : {}), conversations});
    }
    return ideas;
  }

  function* homeSteps(data) {
    const {listing,free,threads} = snapshot(data);
    const projects = [];
    for (const row of listing.values()) {
      const state = projectState(row), best = pool(row.project.id);
      let ordinal = 0;
      for (const thread of row.threads) {
        for (const record of thread.records) {
          if (!(++ordinal % 32)) yield;
          const fresh = state.track(record);
          for (const hit of passages(record)) {
            if (!hit) { yield; continue; }
            if (hit.technical || (hit.kind === "Evidence" && hit.quote.length < 10)) continue;
            const score = relevance[hit.kind] + (state.review && fresh ? 25 : 0) + (Number.isFinite(hit.time) ? 1 : 0);
            best.add({...hit,ordinal,score});
          }
        }
      }
      projects.push({...state.result(),claims:homeClaims(best.list())});
    }
    projects.sort((a,b)=>stamp(b.updatedAt)-stamp(a.updatedAt) || b.messageCount-a.messageCount);
    const suggestions = yield* suggest(free,listing,data.continuity?.dismissed);
    // Bind only the displayed candidates, and only their selected threads
    // need to match when accepted. The UI may approve a subset.
    for (const idea of suggestions) {
      const reviewed = new Map();
      for (const row of idea.conversations) {
        reviewed.set(row.key,{fields:{...row},records:threads.get(row.key).records.map(original)});
      }
      reviewedSuggestions.set(idea,{fields:{id:idea.id,projectID:idea.projectID,name:idea.name},threads:reviewed});
    }
    return {projects,suggestions};
  }

  function sourceDate(stamp) {
    const when = new Date(stamp);
    const months = ["January","February","March","April","May","June","July","August","September","October","November","December"];
    // Match the native and browser citation labels in the device's time zone.
    return when.getDate() + " " + months[when.getMonth()] + " " + when.getFullYear();
  }

  function inquiry(question, scope, context) {
    const text = fold(question);
    const sameScope = Array.isArray(context) && context[0] === scope;
    const anchor = sameScope && typeof context[1] === "string" && context[1].startsWith("#") ?
      Number(context[1].slice(1)) : NaN;
    const previous = sameScope ? context.slice(2,10).filter(t => typeof t === "string" && t.length <= 80) : [];
    const why = /\b(?:why|reason|rationale|because|pourquoi|porque|por que|warum)\b|为什么|なぜ/.test(text);
    const since = /\b(?:since|depuis|desde|seit)\b.*\b(?:review\w*|checkpoint|visit\w*|here|time|revue|visite|revision|vez|mal)\b/.test(text);
    const earlier = /\b(?:before|earlier|previous|original|initial|originally|avant|ancien|precedent\w*|antes|zuvor)\b/.test(text);
    const when = /\b(?:when|what date|which date|on what day|on which day|quand|quelle date|cuando|wann)\b/.test(text);
    const elaborate = /\b(?:tell me more|elaborate|explain further|more about|anything else|more details|en savoir plus)\b/.test(text);
    const current = /\b(?:current|latest|still|now|maintenant|ahora|jetzt)\b.*\b(?:choice|decision|plan|using|use|going|schedule|planning|correct|valid)\b/.test(text);
    const decisions = current || /\b(?:decid\w+|decision\w*|agre\w+|chose|chosen|choose|approved|adopt\w*|choisi|choix|convenu|acord\w+|entschieden)\b|决定|決定/.test(text) || /\b(?:current|latest|earlier|first|previous|original|initial) plan\b/.test(text);
    const changes = earlier || /\b(?:chang\w+|switch\w*|revers\w*|move[sd]?|earl\w+|previous\w*|instead|before|cambi\w*|geandert)\b|改变/.test(text);
    const next = /\b(?:happen\w* next|came next|after that|since then|what followed|and then|what happened later|ensuite)\b/.test(text);
    const owner = /\b(?:who|qui|quien|wer)\b/.test(text);
    const pending = !next && !current && /\b(?:todo|next|pending|open|outstanding|remaining|unresolved|block\w*|still|left to|needs?|remain\w*|reste|blocage\w*|en attente|pendiente)\b/.test(text);
    const questions = /\b(?:questions?|ask|asked|questionnements?|preguntas?)\b/.test(text);
    const proposal = /\b(?:suggest\w*|propos\w+|recommend\w*|alternatives?)\b/.test(text);
    const recent = current || next || /\b(?:latest|recent\w*|last|current|now|today|update\w*|progress|status|resume|summari[sz]\w*|summary|recap|situation|le(?:ft|ave) off|where were we|catch me up|when|quand|cuando|wann|happen\w*|history|timeline)\b/.test(text);
    const done = /\b(?:finish\w*|complete\w*|actually|pass\w*|verified|ship\w*|implemented|delivered|released)\b/.test(text);
    const subjectText = text.replace(/我们|为什么|什么|了|决定|改变|なぜ|何を|決定しました/gu," ");
    const exact = [...text.matchAll(/["“\x60]([^"”\x60]{2,180})["”\x60]/gu)].map(m=>m[1]);
    const topic = tokenize(subjectText).filter(w=>!syntax.has(w) && !["elaborate","detail","further","reason","time","whether","actually","much","understand","ask","result","alternative","recommend","propose","catch","ago","followed","came","later","responsible","own","owner","assigned","owns","avons-nous","a-t-il","reste-t-il","ete"].includes(w)).slice(0,16);
    // Preserve proper names and technical identifiers when generic supporting
    // terms also match. "v0.8.2" must never silently match "v0.8.1".
    const anchors = new Set();
    for (const token of question.matchAll(/(?:\.NET|[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*(?:\+\+|#)?)/gu)) {
      const label = root(fold(token[0]));
      if (topic.includes(label) && (/\d|[+#_]|\.|^\p{Lu}/u.test(token[0]))) anchors.add(label);
    }
    const specific = topic.filter(t=>!["ship","test","pass","block","finish","complete","ask","verify","use"].includes(t));
    const focus = done || owner || specific.length === 0 ? topic : specific;
    // Reuse subject terms only when a follow-up elides its subject. Never pass
    // a previous answer or a different project's context into a new retrieval.
    const refersBack = next || earlier || why || owner || elaborate || /\b(?:it|that|those|there|then|they|these|them|about|after|quoi|cela|eso)\b/.test(text);
    const inferred = Boolean(!focus.length && previous.length && !since && refersBack && !exact.length);
    const subjects = inferred ? previous : focus;
    return {text, why, since, decisions, changes, pending, questions, proposal, recent, done, subjects, inferred, earlier, owner, next, anchor, exact, anchors, current, when, elaborate,
      broad:exact.length > 0 || why || since || decisions || changes || pending || questions || proposal || recent || done};
  }

  function intentScore(hit, q) {
    const kind = hit.kind;
    if (q.questions) return kind === "Question" ? 35 : 0;
    if (q.proposal) return kind === "Proposal" ? 35 : 0;
    if (q.pending) return kind === "Blocker" ? 32 : kind === "Question" ? 22 : kind === "Direction" ? 14 : 0;
    if (q.done && !q.why && !q.decisions) return kind === "Report" || kind === "Blocker" ? 28 : 0;
    let score = 0;
    if (q.changes || q.decisions || q.why) {
      if (isDecision(kind)) score += 23;
      if (kind === "Change" && (q.changes || q.why) && !q.earlier) score += 7;
    }
    if (q.why && causal.test(hit.normalized) && kind !== "Question") score += 23;
    if (q.recent && !q.decisions && !q.changes && ["Blocker", "Report", "Decision", "Change"].includes(kind)) score += 8;
    return score;
  }

  function empty(answer,context=[]) { return {answer, claims:[], context, followUps:[]}; }

  // In All conversations, explicit names narrow retrieval even when the
  // message itself omits the project or tool. Never expand a selected project.
  // Follow-ups retain the same filters without retaining paths or excerpts.
  function namedScope(snapshot, request, context) {
    const projects = new Map(), sources = new Map(), labels = [];
    const mention = (type, id, value) => {
      const name = value.trim().replace(/\s+/g," ");
      if (name.length < 2 || name.length > 80 || /[\p{C}\\/]/u.test(name)) return;
      const text = name.toLowerCase();
      labels.push({type,id,text});
    };
    for (const [id, row] of snapshot.listing) {
      const project = row.project;
      projects.set(id,project.name);
      mention("project",id,project.name);
      const alias = project.name.split(/\s*(?:·|:|—)\s*|\s+-\s+/)[0].trim();
      if (alias !== project.name && usable(alias) && !weak.has(fold(alias))) mention("project",id,alias);
    }
    for (const [key,thread] of snapshot.threads) {
      if (snapshot.excluded.has(key) && !snapshot.membership.has(key)) continue;
      const name = thread.records[0].sourceName;
      if (typeof name === "string" && name && name.length <= 80 && !/[\p{C}\\/]/u.test(name)) {
        const id = fold(name);
        if (!sources.has(id)) mention("source",id,name);
        sources.set(id,name);
      }
    }
    let subject=request.replace(/\s+/g," ").trim();
    const lower=subject.toLowerCase(), found=[];
    for (const {type,id,text} of labels.sort((a,b)=>b.text.length-a.text.length)) {
      const start=lower.indexOf(text), end=start+text.length;
      if (start < 0 || /^[-_\p{L}\p{N}]/u.test(lower.slice(end))) continue;
      const before=lower.slice(0,start);
      if (before && !/\b(?:in|for|with|about|from|via|project|source|using|dans|sur|chez|projet|desde|en|aus|im|von|did|does)\s+(?:the\s+)?$/u.test(before)) continue;
      if (found.some(other=>start >= other.start && end <= other.end && text.length < other.length)) continue;
      found.push({start,end,type,id,length:text.length});
    }
    let project = null, source = null;
    const ambiguous = {error:"Several names match. Select one project or specify a more precise name."};
    const stale = {error:"The earlier project or source is no longer available. Choose a scope again."};
    if (found.length) {
      for (const hit of found.sort((a,b) => b.start-a.start)) {
        if (hit.type === "project") {
          if (project && project !== hit.id) return ambiguous;
          project=hit.id;
        } else {
          if (source && source !== hit.id) return ambiguous;
          source=hit.id;
        }
        if (found.some(other=>other !== hit && hit.start === other.start && hit.type !== other.type)) return ambiguous;
        subject=subject.slice(0,hit.start) + " " + subject.slice(hit.end);
      }
    }
    // Supplying only a tool on a follow-up keeps the previously named project
    // in effect, and vice versa. An explicit broader request clears both.
    if (Array.isArray(context) && typeof context[0] === "string" && context[0].startsWith("@*|") &&
        !/\ball (?:projects|conversations|sources)\b/i.test(subject)) {
      const [,p,s] = context[0].split("|");
      const matching=(values,token)=> [...values.keys()].filter(id=>fingerprint([id])===token);
      if (p && !project) {
        const ids=matching(projects,p);
        if (ids.length!==1) return stale;
        project=ids[0];
      }
      if (s && !source) {
        const ids=matching(sources,s);
        if (ids.length!==1) return stale;
        source=ids[0];
      }
    }
    if (!project && !source) return {request,id:null,scope:"@*",prefix:""};
    // A display name can represent multiple source IDs. Standard tool names
    // are intentional provider-wide filters, other ambiguous names require
    // an explicit project to separate the collections.
    let provider = false;
    if (source) {
      const ids = new Set();
      const threads = project ? snapshot.listing.get(project).threads : snapshot.threads.values();
      for (const thread of threads) {
        if (snapshot.excluded.has(thread.key) && !snapshot.membership.has(thread.key)) continue;
        const record = thread.records[0];
        if (record.sourceName && fold(record.sourceName) === source) ids.add(canonical(record.sourceID));
      }
      if (!ids.size) return stale;
      if (ids.size > 1) {
        if (!/^(?:codex|claude code|gemini cli|github copilot cli|antigravity)$/.test(source)) return ambiguous;
        provider = true;
      }
    }
    const scope="@*|"+(project?fingerprint([project]):"")+"|"+(source?fingerprint([source]):"");
    const prefix=[projects.get(project),provider ? "All " + sources.get(source) + " sources" : sources.get(source)].filter(Boolean).join(" · ") + " — ";
    return {scope,id:project,source,request:/\p{L}/u.test(subject) ? subject : "Where did we leave off?",prefix};
  }

  function* askSteps(data, question, options={}) {
    if (typeof question !== "string" || !question.trim()) return empty("Ask a question about your saved messages.");
    const input = question.slice(0,1200);
    const selectedProject = options?.projectID;
    const source = snapshot(data);
    const {listing, membership, excluded, threads} = source;
    const filter = selectedProject == null ? namedScope(source,input,options?.context)
      : {id:canonical(selectedProject),scope:"@" + canonical(selectedProject),request:input,prefix:""};
    if (filter.error) return empty(filter.error);
    const {id,scope,request} = filter;
    const q = inquiry(request,scope,options?.context);
    const retained = Array.isArray(options?.context) && options.context[0] === scope ?
      options.context.slice(0,9).filter(t=>typeof t === "string" && t.length <= 80) : [scope];
    const miss = answer => empty(filter.prefix + answer,retained);
    const row = listing.get(id);
    if (id !== null && !row) return empty("That project is no longer available.");
    const state = row ? projectState(row) : null;
    if (q.since && filter.source) return miss("Ask about the whole project to compare it with its review.");
    if (q.since && !state?.review) {
      return miss(row ? "There is no saved review yet. Mark this project reviewed to compare future changes."
        : "Choose a project to compare it with its last review.");
    }
    if (q.next && !validDate(q.anchor)) {
      return miss("Ask about a dated decision or event first so I can check what came next.");
    }
    if (!q.subjects.length && !q.broad) return miss("Try a project name, a topic, or a phrase from a conversation.");
    const newPool = () => pool(row?.project.id,selectedProject ?? null);
    const poolOfHits = newPool();
    let firstChoice = Infinity, lastEvent = -Infinity, hasOpenItem = false;
    const selected = row ? row.threads : threads.values();
    const name = row ? new Set(tokenize(fold(row.project.name))) : new Set();
    let required = q.subjects.filter(t => !name.has(t));
    if (q.inferred && required.length) required = q.subjects;
    const sequence = q.next || (q.earlier && q.inferred && validDate(q.anchor));
    if (sequence && row && q.inferred) required = [];
    const newerChoices = row && !q.exact.length && required.length && (q.current || q.decisions) && !q.earlier && !q.since ? newPool() : null;
    const anchors = [...q.anchors].filter(t=>!name.has(t));
    let ordinal = 0;
    for (const thread of selected) {
      if (!row && excluded.has(thread.key) && !membership.has(thread.key)) continue;
      for (const record of thread.records) {
        if (!(++ordinal % 32)) yield;
        if (filter.source && (!record.sourceName || fold(record.sourceName) !== filter.source)) continue;
        if (row && validDate(record.timestamp)) lastEvent = Math.max(lastEvent,record.timestamp);
        if (q.since && !state.track(record)) continue;
        if (sequence && (!validDate(record.timestamp) ||
            (q.next ? record.timestamp <= q.anchor : record.timestamp >= q.anchor))) continue;
        for (const hit of passages(record)) {
          if (!hit) { yield; continue; }
          if (hit.technical && !q.exact.length && (!required.length || q.inferred || q.decisions || q.why || q.changes)) continue;
          const terms = new Set(tokenize(hit.normalized));
          if (row && isDecision(hit.kind) && validDate(hit.time)) firstChoice = Math.min(firstChoice,hit.time);
          if (hit.kind === "Blocker" || hit.kind === "Question" || hit.kind === "Direction") hasOpenItem = true;
          if (newerChoices && isDecision(hit.kind) && validDate(hit.time)) {
            newerChoices.add({...hit, score:0, ordinal, terms});
          }
          if (anchors.some(key => !terms.has(key))) continue;
          if (q.exact.some(phrase => !hit.normalized.includes(phrase))) continue;
          const overlap = required.filter(t => terms.has(t)).length;
          if (required.length && !q.exact.length && (!overlap || (!q.inferred && overlap * 2 < required.length))) continue;
          if (!required.length && !q.since && !q.recent && !q.broad && !terms.size) continue;
          if (q.questions && hit.kind !== "Question") continue;
          if (q.proposal && hit.kind !== "Proposal") continue;
          if (!q.broad && hit.kind === "Question" && hit.normalized === q.text) continue;
          const score = (required.length ? overlap/required.length * (q.inferred ? 10 : 25) : 0)
            + intentScore(hit,q) + (q.recent ? 0 : relevance[hit.kind]);
          poolOfHits.add({...hit, score, ordinal, terms, overlap});
        }
      }
    }
    const result = poolOfHits.list();
    const change = q.since ? state.result() : null;
    const delta = change ? change.added + " added · " + change.changed + " edited · " + change.removed + " removed." : "";
    if (!result.length) {
      if (change && !change.added && !change.changed) {
        return miss(change.removed ? delta + " Removed passages are no longer available." :
          "No messages have changed since your last review.");
      }
      if (sequence) return miss(q.next ? "I found no later dated evidence in this scope." : "I found no earlier dated evidence in this scope.");
      if (q.inferred) return miss("I couldn’t find a matching follow-up in the selected sources. Name the subject to try again.");
      if (q.since && !required.length) return miss(delta + " No new passages could be quoted.");
      return miss("I couldn’t find a matching passage in the selected sources. Try another phrase or review the scope.");
    }

    let top = result.slice(0,maxClaims);
    let answer = "These passages match your question.";
    const decisions = result.filter(item=>isDecision(item.kind));
    if (q.earlier && !q.since) {
      // A question about "the previous plan" after a follow-up result can
      // still refer to the alternative preceding the most recent revision.
      decisions.sort((a,b) => Number(Number.isFinite(b.time))-Number(Number.isFinite(a.time)) || a.time-b.time || a.ordinal-b.ordinal);
      if (decisions.length > 2 && /\b(?:previous|precedent\w*) plan\b/.test(q.text)) {
        decisions.unshift(decisions.splice(decisions.length-2,1)[0]);
      }
    }
    if (change) {
      answer = "Since your last review · " + delta;
    } else if (q.next) {
      top = result.sort((a,b) => a.time-b.time || ranked(a,b)).slice(0,maxClaims);
      answer = "Here is the later dated evidence, in order.";
    } else if (q.owner && !q.decisions) {
      const attributed = result.filter(x => x.kind !== "Question" && x.kind !== "Proposal" &&
        /\b(?:assigned to|responsible for|in charge of|will|owns?|agreed to|volunteered|en charge|responsable)\b/.test(x.normalized));
      if (attributed.length) {
        top = attributed.slice(0,maxClaims);
        answer = "I found these references to responsibility. Check the exact attribution.";
      } else answer = "The sources mention the subject, but I can’t confirm who is responsible.";
    } else if (q.pending) {
      const outstanding = result.filter(x=>["Blocker","Question","Direction"].includes(x.kind));
      if (outstanding.length) {
        top = outstanding.slice(0,maxClaims);
        answer = "These items may still need follow-up. Check for later resolutions.";
      } else answer = "I found related passages but no explicit open item.";
    } else if (q.questions) {
      answer = "These questions were asked. Their current status is unconfirmed.";
    } else if (q.proposal) {
      answer = "These are suggestions. Check the sources before treating them as decisions.";
    } else if (q.decisions || q.changes || q.why) {
      if (decisions.length) {
        // Keep successive positions visible. A later date is evidence of order,
        // not proof that an earlier decision has been formally superseded.
        const reasons = result.filter(x=>causal.test(x.normalized) && x.kind !== "Question");
        top = [...new Set([...(q.why ? reasons : []), ...decisions])].slice(0,maxClaims);
        const dated = validDate(top[0].time) ? " on " + sourceDate(top[0].time) : "";
        if (q.why) {
          answer = reasons.length ? "The message" + (dated ? " recorded" + dated : "") + " gives this reason."
            : "I found decisions but no explicit reason.";
        } else if (q.earlier && sequence) {
          answer = "This earlier decision was recorded" + (dated || " in the selected conversations") + ".";
        } else if (decisions.length > 1) {
          answer = "Compare the decisions below. The first was recorded" + (dated || " without a date") + ".";
        } else {
          answer = (top[0].kind === "Change" ? "You recorded a change of plan" : "You recorded a decision") + dated + ".";
        }
      } else {
        answer = q.why && causal.test(top[0].normalized) ? "I found a stated reason, without a confirmed user decision."
          : "I found related passages, but no explicit user decision.";
      }
    } else if (q.done) {
      answer = result.some(x=>x.kind === "Report" || x.kind === "Blocker")
        ? "These passages report outcomes or constraints. A plan alone does not confirm completion."
        : "I found related passages but no confirmation of completion.";
    } else if (q.recent) {
      answer = top.some(item => Number.isFinite(item.time)) ? "Here is recent matching evidence." :
        "The matching passages are undated. I can’t establish which came last.";
    }

    if (newerChoices && decisions.length && validDate(top[0].time) && isDecision(top[0].kind)) {
      const first = decisions[0];
      const keywords = [...first.terms].filter(t => !syntax.has(t) && !weak.has(t));
      const related = newerChoices.list().find(item => {
        if (item.time <= first.time || item.quote === first.quote) return false;
        const hits = keywords.filter(t => item.terms.has(t)).length;
        return hits >= 2 || (hits && item.kind === "Change" && conversationKey(item.record) === conversationKey(first.record));
      });
      if (related && !top.some(item => item.quote === related.quote)) {
        top = [related,...top].slice(0,maxClaims);
        answer = "A later choice may affect this plan. Compare the dated passages.";
      }
    }
    if (q.elaborate && q.inferred) {
      const others = result.filter(item=>!validDate(q.anchor) || item.time !== q.anchor);
      if (others.length) {
        top = others.slice(0,maxClaims);
        answer = "Here is more evidence on the same subject.";
      } else answer = "I found the same matching source, without further evidence.";
    }
    if (q.when && !q.since && validDate(top[0].time)) {
      const date = "The first passage below was recorded on " + sourceDate(top[0].time) + ".";
      answer = (q.done || (q.decisions && !decisions.length)) ? date + " " + answer : date;
    }
    if ((q.recent || q.earlier || q.when) && !q.since && top.every(item => !validDate(item.time))) {
      answer = "The matching passages are undated. I can’t establish which came last.";
    }

    const subjects = q.subjects.length ? q.subjects : [...top[0].terms].filter(t =>
      !weak.has(t) && !syntax.has(t) && !["because","instead","since","before","after","would","should","could"].includes(t));
    const anchor = validDate(top[0].time) ? "#" + String(top[0].time) : "#?";
    // Only offer questions appropriate to the current evidence. The next
    // turn goes through the same retrieval and scope checks as typed input.
    const followUps = [];
    if (validDate(top[0].time) && firstChoice < top[0].time && !q.earlier)
      followUps.push("What was the previous plan?");
    if (validDate(top[0].time) && lastEvent > top[0].time && !q.next)
      followUps.push("What happened next?");
    if (row && hasOpenItem && !q.pending) followUps.push("What is still open?");
    if (!q.elaborate && subjects.length && result.length>1) followUps.push("Tell me more about that");
    return {answer:filter.prefix + answer, claims:claims(top), context:[scope,anchor,...subjects.slice(0,7)],
      followUps:followUps.slice(0,2)};
  }

  function finish(steps) {
    let result;
    do { result = steps.next(); } while (!result.done);
    return result.value;
  }
  return { homeSteps, askSteps, reviewIndex, matchesChoice, matchesCitation, home:data => finish(homeSteps(data)),
    ask:(data,question,options) => finish(askSteps(data,question,options)), checkpoint };
})();
