"use strict";

// Offline retrieval shared by JavaScriptCore, the desktop renderer and the
// standalone reader. No generated facts: each claim is a verbatim source span.
// All offsets refer to the ORIGINAL string (UTF-16), not its matching copy.
const ContinuityEngine = (() => {
  const { projectList, conversationKey, projectMembership, indexedConversations, ownValue } = ProjectMembership;
  const maxClaims = 5, maxSources = 3, maxSuggestions = 6, maxThreads = 30, pickerLimit = 120;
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
    "acordamos decision decidimos proyecto cambio cambiamos entschieden entscheidung projekt geandert " +
    "stand standing position encore toujours sommes-nous sommes en actuel actuelle actuels actuelles " +
    "passe-t-il reste-t-il doit devons deja jusque notre nos dernieres jour suite passe planifie attente pris prise " +
    "est-ce qu a-t-elle avons-nous a-t-il etait vieil ancienne initiale plus savoir fois");
  const weak = words(
    "also app assistant before build check code conversation conversations create data done error example file files " +
    "help here issue latest local need notes only please program project projects question should software source system " +
    "task tasks test text tool tools update user using want working work would write make let use into first fix " +
    "added agent codex claude gemini copilot ai model message import review complete completed related return " +
    "have without using changes version current called from branch ready name problem next setup version today " +
    "here need might could should possible public private something some adding");
  const roots = new Map();
  for (const group of [
    "day days", "water watering watered", "schedule scheduled scheduling schedules", "ship shipping ships shipped",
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
    "friday fridays", "saturday saturdays", "sunday sundays",
    "export exports exporting exported", "migrate migrated migrating migration migrations",
    "sign signed signing signatures", "approve approved approval approvals", "review reviewed reviewing",
    "fix fixed fixing fixes", "resolve resolved resolving resolution", "publish published publishing",
    "complete completed completion completing", "finish finished finishing", "pay payment payments", "deliver delivered delivering delivery",
    "implement implemented implementing implementation", "send sent sending",
    "close closed closing", "audit audited audits auditing", "delay delayed delays",
    "publier publication publications publie publiee publies publiees", "livraison livraisons livre livree livrer",
    "verifier verifie verifiee verifies verifiees", "corriger corrige corrigee",
    "terminer termine terminee", "bloque bloquee bloquent bloquer bloquants bloquant blocage"
  ]) {
    const [head, ...rest] = group.split(" ");
    for (const variant of rest) roots.set(variant, head);
  }
  const root = term => roots.get(term) || (/^[a-z]{4,}s$/.test(term) && !/(?:ss|is|us|ws|os|as|cs)$/.test(term) ? term.slice(0,-1) : term);
  function tokenize(value) {
    const found = [];
    // French contractions connect a short article or pronoun to the noun.
    // Removing it from the index leaves the source and its offsets intact.
    value = value.replace(/\b(?:qu|l|d|j|s|c|n|m|t)'(?=[a-z])/g,"");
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

  const decision = /^(?:(?:we|i)(?:'ve| have)? )?(?:originally )?(?:decided|agreed|chose|chosen|approved|adopted|selected|settled on|ruled out|rejected|went with)\b|^(?:our |my |the )?(?:final )?decision(?: is\b|:)|^(?:we|i) (?:choose|approve|adopt|reject)\b|^(?:(?:nous (?:avons )?|on a |j'ai )(?:decide|choisi|approuve|adopte)|(?:hemos )?(?:decidimos|acordamos|elegimos)|wir haben .*entschieden)\b|^(?:我们决定|決定しました)/;
  const changed = /^(?:(?:we|i)(?:'ve| have)? )?(?:switched|changed|replaced|reverted|abandoned|reversed|dropped|rescheduled|postponed|rolled back|no longer|stopped using|moved .{0,90}\b(?:to|from))\b|^(?:reversal|correction):|^(?:(?:nous avons |on a |j'ai )(?:change|remplace|deplace|abandonne|modifie|reporte)|cambiamos|reemplazamos|reportamos|wir haben .*geandert)\b|^我们改/;
  const directive = /^(?:please|hold|check|do not|don't|never|always|keep|use|stop|continue|install|ship|deploy|switch|adopt|move|implement|verify|test|ensure|release|deliver|do|avoid|require|remove|reject|add|make|replace|build|publish|let's|veuillez|utiliser|garantir)\b/;
  const proposal = /\b(?:suggest(?:ed)?|recommend(?:ed)?|propose(?:d)?|might|should|could|perhaps|maybe|consider|wonder|would|plan to|intend to|proposons|suggere|pourrait|sugiero|podria)\b/;
  const blocker = /\b(?:still needs?|still requires?|pending|outstanding|open issue|not (?:yet |been )?(?:tested|verified|ready|done|signed|released|shipped|supported)|missing|blocked|await(?:s|ing)|need to|needs?|must|todo|to-do|follow[- ]up|remaining|unresolved|waiting|depends? on|cannot|can't|failed|failure|en attente|reste a|devons|bloque|pendiente)\b/;
  const report = /\b(?:passed|implemented|completed|shipped|released|tested|verified|built|finished|fixed|installed|resolved|deployed|sent|saved|launched|confirmed|tested|published|closed|worked|done|reussi|termine|resolu|completado)\b/;
  // Treat intentions and negations as such even when they contain the
  // past participle of a completed action ("will be shipped", "not fixed").
  const intended = /\b(?:plan(?:s|ned|ning)? to|going to|scheduled (?:for|to)|intend(?:s|ed)? to|will (?:be )?(?:deploy|ship|publish|complete|test|resolve|fix|send|finish|release|pass|verify|deliver)\w*|expected to|aim to|prevu(?:e)?|prevoyons|sera(?:ient)?|allons|devrait|souhaitons)\b/;
  const negative = /\b(?:no|never|not|neither|without|[a-z]+n't|cannot|unfinished|unsuccessful|unverified|untested|incomplete|unresolved|pas|aucun\w*|jamais|sans|echec|echoue\w*|manque)\b/;
  const explicitClear = /\b(?:unblocked|no longer blocked|no longer pending|resolved|fixed|closed|cleared|passed|completed|succeeded|finished|shipped|published|deployed|verified|delivered|approved|signed|repaired|debloque\w*|n'est plus bloque\w*|resolu\w*|corrige\w*|verifie\w*|termine\w*|reussi\w*|publie\w*|livre[es]?)\b/;
  const negatedOutcome = /\b(?:not|never|[a-z]+n't|cannot|pas|jamais)\b.{0,45}\b(?:pass(?:ed)?|ship(?:ped)?|finish(?:ed)?|complete[ds]?|publish(?:ed)?|deploy(?:ed)?|deliver(?:ed)?|ready|verified|resolved|closed|done|fixed|tested|fini\w*|corrige\w*|resolu\w*|verifie\w*|publie\w*|livre\w*)\b/;
  const stillOpen = /\b(?:reopened|re-opened|blocked again|unresolved|outstanding|incomplete|stuck|unverified|untested|en suspens|toujours en cours|a faire|manque|bloque[es]*|echoue[es]*|reste(?:nt)? a)\b/;
  const clearBlock = /\b(?:no longer blocked|no longer pending|unblocked|debloque\w*|n'est plus bloque\w*)\b/;
  const causal = /\b(?:because|since|owing to|due to|so (?:that|we|i)|in order to|the reason|to avoid|as a result|parce que|car|en raison|pour eviter|porque|ya que|weil|deshalb)\b|因为/;
  const isDecision = kind => kind === "Decision" || kind === "Change";
  function kindOf(text, role, partial) {
    if (partial || /^(?:["'“‘«]|(?:e\.g\.|example|for example|hypothetical|quote|from the log|suppose|imagine)\b)/.test(text)) return "Evidence";
    if (/[?？][»"')\]]*$/.test(text)) return "Question";
    const normalized = text.replace(/^(?:(?:actually|instead|now|no),? )/, "");
    if (clearBlock.test(text) && !proposal.test(text) && !intended.test(text) && !negative.test(text.replace(clearBlock,""))) return "Report";
    if (role === "user") {
      if (changed.test(normalized)) return "Change";
      if (decision.test(normalized)) return "Decision";
    }
    if (proposal.test(text) || /^(?:i|we)\x27ll\b/.test(text)) return "Proposal";
    if (role === "user" && directive.test(normalized)) return "Direction";
    if (negatedOutcome.test(text)) return "Blocker";
    if (intended.test(text)) return "Proposal";
    if (role === "assistant" && directive.test(normalized)) return "Proposal";
    if (blocker.test(text) || stillOpen.test(text)) return "Blocker";
    if (report.test(text) || explicitClear.test(text) || changed.test(normalized) || decision.test(normalized)) return "Report";
    return "Evidence";
  }

  // A Codex review can quote several roles in a single user message. Only
  // prefixed root user passages are user evidence. Do not convert tool output,
  // AGENTS instructions or path metadata into decisions. Keep offset arithmetic
  // in raw strings even for CRLF, combining marks and astral characters.
  const consoleOutput = /^(?:[>#$|{}]|https?:\/\/|\[\{|\[(?:info|warn(?:ing)?|debug|trace|error|fatal)\]|(?:info|warn(?:ing)?|debug|trace|error|fatal):|npm (?:ERR|WARN)|(?:build|test|tool) log[.:]|at [\w.$]+ \(|\d{4}-\d\d-\d\d[T ]\d\d:\d\d:)/i;
  const markup = /<\/?[a-z][\w-]*(?:\s+[^>]{0,500})?\/?>/i;
  const lowValue = ProjectBriefEngine.acknowledgment;
  function* lines(text) {
    let fence = "";
    for (const row of ProjectBriefEngine.authoredLines(text)) {
      if (!row) { yield null; continue; }
      let {line,offset} = row;
      const marker = /^\s*(\x60{3}|~~~)/.exec(line);
      if (marker) {
        if (!fence || marker[1] === fence) fence = fence ? "" : marker[1];
        continue;
      }
      if (fence) { yield {line,offset,technical:true}; continue; }
      const bullet = /^\s*(?:[-*+]|\d+[.)])\s+/.exec(line);
      if (bullet) { offset += bullet[0].length; line = line.slice(bullet[0].length); }
      yield {line,offset,technical:consoleOutput.test(line.trimStart()) || markup.test(line)};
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
    reviewedCitations.set(cite,{key:conversationKey(record),fields:{...cite,timestamp:cite.timestamp},record:original(record),projectID,scope});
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
        if (groups.size > 192) {
          const ordered = [...groups].sort((a,b) => ranked(a[1][0],b[1][0]));
          // Pending questions rank blockers above reports. Reserve room
          // for later outcomes so older errors cannot crowd out their fixes.
          const updates = ordered.slice(64).filter(([,group])=>positive(group[0]))
            .sort((a,b)=>b[1][0].time-a[1][0].time).slice(0,64);
          const retained = new Set(updates.map(([id])=>id));
          for (const [oldKey] of ordered.slice(64)) if (!retained.has(oldKey)) groups.delete(oldKey);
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
  // A decision can mention an outcome without reporting it. Require actual
  // outcome language and reject future, conditional and negative statements.
  const conditional = /\b(?:if|unless|once|until|provided that|assuming|would|might|perhaps|should|could|may be|si|sauf|lorsque|pourrait|devrait|a condition)\b/;
  const revoked = /\b(?:unassigned|no owner|no one|no longer|nobody|declined|refused|retracted|not yet|still looking|vacant|aucun|personne|refuse|plus responsable|n'est plus)\b/;
  function positive(hit) {
    return hit.kind === "Report" && !hit.technical && !conditional.test(hit.normalized) &&
      !negative.test(hit.normalized.replace(clearBlock,"")) && !intended.test(hit.normalized);
  }
  const explicitPerson = /^(?!The |This |That |It |We |They |Our |A |An |I |He |She |Il |Elle |On |Le |La |Les )[\p{Lu}][\p{L}'’.-]{1,35}(?: [\p{Lu}][\p{L}'’.-]{1,35}){0,2} (?:will|va|doit|devra|fera|s'occupera|prendra)\b/u;
  // Keep event verbs separate from topic stems. "Publishing is unblocked"
  // and "the pre-shipping tests passed" give no evidence of a release.
  const completedVerbs = new Map([
    ["finish",/\b(?:finished|completed|done)\b/], ["complete",/\b(?:finished|completed|done)\b/],
    ["ship",/\bshipped\b/], ["test",/\b(?:re)?tested\b/], ["pass",/\bpassed\b/],
    ["release",/\breleased\b/], ["publish",/\bpublished\b/], ["deploy",/\bdeployed\b/],
    ["deliver",/\bdelivered\b/], ["send",/\bsent\b/], ["implement",/\bimplemented\b/],
    ["verify",/\bverified\b/], ["resolve",/\bresolved\b/], ["fix",/\bfixed\b/],
    ["publier",/\bpublie[es]*\b/], ["livraison",/\blivre[es]*\b/],
    ["verifier",/\bverifie[es]*\b/], ["corriger",/\bcorrige[es]*\b/], ["terminer",/\btermine[es]*\b/]
  ]);
  function completion(hit,action) {
    const verb = completedVerbs.get(action);
    return positive(hit) && (!verb || verb.test(hit.normalized));
  }

  function assigned(hit) {
    // A suggestion from an assistant or an assignment question is not
    // evidence of acceptance. "Will" alone often refers to a system action.
    const text = hit.normalized;
    if (hit.technical || hit.role === "assistant" || hit.kind === "Question" || hit.kind==="Direction" ||
        negative.test(text) || revoked.test(text) || conditional.test(text) || proposal.test(text) ||
        /^(?:["'“‘«]|example|suppose|imagine|for example)/.test(text)) return false;
    return /\b(?:i (?:own|will|am responsible for|agreed to|volunteered)|i'll|je (?:prends en charge|m'occupe de|suis responsable|vais)|j'ai accepte)\b/.test(text) ||
      /\b(?:assigned to|owner[: ]|responsible person[: ]|confie(?:e)? a|assigne(?:e)? a|responsable :)\s*[\p{L}]/u.test(text) ||
      /\b(?:owns|is responsible for|is in charge of|agreed to|volunteered to|prend en charge|s'occupe de|est responsable (?:de|du|des))\b/.test(text) ||
      explicitPerson.test(hit.quote);
  }

  // Require a shared subject. Common verbs, weekdays and status words cannot
  // join two otherwise unrelated messages into a fabricated resolution.
  const generic = words(
    "also after already because before block blocked blocker can clear cleared close complete completed currently " +
    "done fail failed failure finish fix fixed issue item later longer missing need now open pass passed pending " +
    "problem ready remaining report reported reporting resolve resolved resolution since still task then today unblocked " +
    "update waiting work yesterday again until awaiting latest finally successfully active action follow up " +
    "decide decision change choose move agree plan instead replace revert switch adopt go approve use try reason report " +
    "lundi mardi mercredi jeudi vendredi samedi dimanche monday tuesday wednesday thursday friday saturday sunday " +
    "avant apres allons avons reste doit devons besoin manque encore toujours bloque debloque debloquee cause car " +
    "corriger terminer reussi echec etre ete plus maintenant aujourd hui hier parce resolu resolue"
  );
  const statusWords = words("day date due ago month week next year time status state today tonight tomorrow");
  function subjectKeys(hit) {
    if (hit.keys) return hit.keys;
    const terms = hit.terms || tokenize(hit.normalized);
    // Hits are ephemeral extraction objects. Never annotate a vault record.
    hit.keys = [...terms].filter(term=>term==="new" || (!generic.has(term) && !syntax.has(term) && !statusWords.has(term)));
    return hit.keys;
  }
  const timeOrNumber = /^(?:\d+(?:\.\d+)?|am|pm)$/;
  function related(left,right,projectName) {
    const a=subjectKeys(left), b=subjectKeys(right);
    if (!a.length || !b.length) return false;
    const shared=a.filter(word=>b.includes(word));
    if (!shared.length || shared.every(word=>timeOrNumber.test(word))) return false;
    // A version or ticket number is part of the identity. A neighbouring
    // ticket must never settle this one, even in the same conversation.
    if ([...a,...b].some(word=>/\d/.test(word) && !shared.includes(word))) return false;
    if (shared.length === 1) {
      const id=shared[0];
      return (!weak.has(id) && a.length === 1 && b.length === 1) ||
        (/[\p{L}]/u.test(id) && /\d/.test(id));
    }
    return shared.length === Math.min(a.length,b.length) ||
      (projectName && a.every(term=>shared.includes(term) || projectName.has(term)));
  }
  const openKind = hit => hit.kind === "Blocker" || hit.kind === "Question" || hit.kind === "Direction";
  function reconcile(hits,withinProject=true) {
    // Compare bounded candidate groups after ranking so file order cannot
    // determine status. Uncertain or undated pairs stay available for review.
    const reports = hits.filter(hit => validDate(hit.time) && hit.role !== "assistant" &&
      positive(hit) && explicitClear.test(hit.normalized)).sort((a,b)=>b.time-a.time);
    const paired = new Map();
    if (!reports.length) return paired;
    for (const hit of hits) {
      if (!openKind(hit) || !validDate(hit.time) || hit.time>=reports[0].time ||
          /\b(?:who|why|where|when|qui|pourquoi|quand|responsable|owner)\b/.test(hit.normalized)) continue;
      // In All conversations, words alone cannot reconcile two projects.
      const update=reports.find(report => report.time>hit.time &&
        (withinProject || conversationKey(hit.record)===conversationKey(report.record)) && related(hit,report));
      if (update) paired.set(hit,update);
    }
    return paired;
  }

  function homeClaims(hits) {
    const paired = reconcile(hits);
    hits = hits.filter(hit=>!paired.has(hit));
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
    "public private library untitled default root var share files conversations imports chat main sample " +
    "api ui web mobile frontend backend server client services packages build dist test tests demo config tools docs core " +
    "node_modules vendor scripts assets output bin appdata local projects-root attachments screenshots attachment instructions");
  const opaque = /^(?:[A-Z]--(?:Users|Documents|Work|Home)-|[A-Z]:(?:\\|\/)|-(?:private|var|tmp)-)|\p{C}|[@<>]|[a-f0-9]{12,}|\d{5}|^\.|^(?:rollout|session|thread|conversation|chat|transcript|export|untitled)[-_.\d]|(?:secret|password|api[-_]?key|access[-_]?token)/iu;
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
  // In legacy vaults many sessions have an opaque file name and no workspace
  // hint. Reused conversational openings are poor evidence of a shared task.
  const filler = words(
    "please thanks thank hello bonjour merci yes oui okay lets voudrais aimerais pourriez pourrais veuille voulez pouvons " +
    "peux pouvez faut faire mettre jour partie cette ici cela avec vraiment plus essayer rapidement point nouveau encore " +
    "check checks verify verification reviewing review reviews verified vérifier verifier run running look closer take another " +
    "like want need needs update proceed trying again try tried continue continuing ahead help helping make sure change " +
    "overall experience still happen happening improve implement implementer ensure fix fixed address using keep " +
    "everything great okay install installation issue problem works working errors simply actually thing things next " +
    "see attached screenshot attachments request instructions please should possible read testing tested let perfect " +
    "something asking above following following ones before right idea think start continue task tell suggested previous " +
    "root conversation assessment added since authorize action tool returned reported user users asked given include " +
    "voulez serait pour voir utiliser avons entreprise ajouter reviens suivant etape faire verifier code part details " +
    "verifie probleme meme changements exemple meilleur mieux avis pense refaire tache correct detail concret suite " +
    "common better best improve solution same enough expected behavior behaviour blank only original other confirm " +
    "enable disable configure github actions apple silicon chatgpt terminal vscode macos windows docker chrome " +
    "continue compare prepare respond corrige organiser configure modify better best idea choose verification"
  );
  const negativeMatch=/\b(?:do not|don['’]t|never|not about|unrelated|separate from|leave .{1,65}\bout\b|out of scope|remove .{1,65}\bfrom\b|skip|except|ignore|avoid|exclude|ne (?:pas|jamais)|sans|aucun lien|sauf|ignorer|exclure|hors sujet|laisser .{1,65} de c[oô]t[eé])\b/i;
  const outOfScope = /\b(?:nothing to do with|not (?:a )?part of|not (?:for|related to|associated with)|(?:keep|leave|stays?|remains?) [^.!?]{0,50}?(?:out of|apart from|outside)|independent of|apart from|(?:ne |n['’])[^.!?]{0,42}?\b(?:pas|jamais)|ne concerne|independant de|a part de|rien a voir avec|sans lien avec)\b/u;
  const reportedOnly = /(?:^["“«]|\b(?:feedback|he|she|they|customer|client|message|comment)\b.{0,32}\b(?:said|mentioned|wrote|reported|suggested|asked|was|dit|propose|demande)\b|\b(?:example|sample|test) name\b)/iu;
  const privateDetail = /\b(?:badge|pin|totp|otp|passcode|credential[s]?|recovery code|(?:access|auth|private|secret|security|verification|activation)[ _.-]?(?:key|code|token)|code d['’]acces|cle d['’]acces|mot de passe)\b|\bkey\s*[:=]/iu;
  function titleTerms(sample) {
    const out = new Map();
    let last = "", end = 0;
    for (const m of sample.matchAll(/[\p{L}][\p{L}\p{M}\p{N}]*/gu)) {
      const term = fold(m[0]);
      // Short prepositions in proper names and a capitalized verb after
      // a distinctive name are part of that name, never standalone topics.
      if (last && /^\p{Lu}/u.test(out.get(last)) && /^\p{Lu}/u.test(m[0]) &&
          term.length>=3 && term.length<=26 && usable(m[0]) && !ignore.has(term) && !weak.has(term)) {
        const between=sample.slice(end,m.index);
        if (/^\s+(?:de|du|des|del|di|of|van|von|la|le|à|aux)\s+$/u.test(between) ||
            (/^\s+$/u.test(between) && filler.has(term) && (term.length<=4 || syntax.has(term)))) {
          const name=out.get(last)+between+m[0];
          if (name.length<=55) out.set(fold(name),name);
        }
      }
      if (term.length<3 || term.length>26 || !usable(m[0]) || ignore.has(term) ||
          syntax.has(term) || weak.has(term) || filler.has(term)) {
        if (!/^(?:de|du|des|del|di|of|van|von|la|le|a|aux)$/.test(term)) last = "";
        continue;
      }
      if (!out.has(term)) out.set(term,m[0]);
      if (last && last!==term && /^[\s_-]+$/.test(sample.slice(end,m.index))) {
        out.set(last+" "+term, out.get(last)+" "+m[0]);
      }
      last=term;
      end=m.index+m[0].length;
    }
    return out;
  }
  function* threadInfo(thread) {
    const first = thread.records[0];
    const path = String(first.relativePath || "").split(/[\\/]/);
    const filename = path.pop()?.replace(/\.(?:txt|jsonl?|md|markdown)$/i, "") ?? "";
    const sourceName = String(first.sourceName || "").split(/[\\/]/).at(-1) || "Local source";
    const row = {key:thread.key, title:"", sourceName, messageCount:thread.records.length, recordID:first.id};
    let time=-Infinity, index=0;
    const samples=[], observed=new Set(), hints=new Set(), head=[], tail=[];
    // A large review envelope gets a bounded vote. Reserve room for direct
    // user requests and for later turns after pasted setup material.
    for (const item of thread.records) {
      if (++index%32===0) yield;
      time=Math.max(time,stamp(item.timestamp));
      const hint=folder(item.projectHint);
      if (hint) hints.add(hint);
      if (item.role!=="user" && item.role!=="transcript") continue;
      if (head.length<8) head.push(item);
      else {
        if (tail.length===8) tail.shift();
        tail.push(item);
      }
    }
    for (const item of [...head,...tail]) {
      const review=ProjectBriefEngine.isReview(item.text), valid=[];
      let scanned=0;
      for (const part of lines(item.text)) {
        if (!part) { yield; continue; }
        if (++scanned>32 && !review) break;
        if (part.technical) continue;
        const line=part.line.trim().replace(/\s+/g," ").slice(0,600);
        if (line.length<4 || lowValue.test(line) ||
            /^(?:distinguish instructions|image attachment|files mentioned|my request|(?:the )?following is the codex|within that conversation|messages with known positions|treat (?:the )?content as evidence)\b/i.test(line) ||
            /(?:@|[\p{C}<>]|\d{7}|(?:\d[ ().+-]*){7}|\b(?:password|passphrase|secret|api[._ -]?(?:key|token)|bearer|token|private key|gh[pousr]_|sk-))/iu.test(line)) continue;
        for (const clause of line.split(/(?<=[.!?;])\s+/u)) {
          if (negativeMatch.test(clause) || outOfScope.test(fold(clause)) || reportedOnly.test(clause) ||
              privateDetail.test(fold(clause))) continue;
          const clean=clause.replace(/\S*[@\\/]\S*/gu," ").replace(/\s+/g," ").trim();
          if (clean.length<4 || lowValue.test(clean) || observed.has(clean)) continue;
          if (valid.length===4) valid.shift();
          valid.push(clean);
          if (!review && valid.length===2) break;
        }
        if (!review && valid.length===2) break;
      }
      for (const sample of (review ? valid.slice(-2):valid)) {
        if (observed.has(sample)) continue;
        observed.add(sample);
        samples.push(sample);
      }
    }
    const hint = hints.size===1 ? [...hints][0] : hints.size ? "" : folder(path.join("/"));
    if (validDate(time)) row.lastActivity=time;
    const terms=new Map(), frequency=new Map(), support=new Map(), interior=new Set();
    const named = usable(filename) && !privateDetail.test(fold(filename));
    if (named) samples.unshift(filename);
    const descriptions=[];
    for (const sample of samples) {
      const words = titleTerms(sample);
      let score=0;
      for (const [term,text] of words) {
        const proper=/^\p{Lu}/u.test(text);
        if (!terms.has(term) || (proper && !/^\p{Lu}/u.test(terms.get(term)))) terms.set(term,text);
        frequency.set(term,(frequency.get(term)||0)+1);
        if (!support.has(term)) support.set(term, fold(sample).replace(/\d+/g,"#"));
        if (!fold(sample).startsWith(term)) interior.add(term);
        score+=term.includes(" ") ? (proper ? 5:2) : (proper ? 2:1);
      }
      if (score>0 && sample.length>=9 && !opaque.test(sample) && !/[={}]/.test(sample)) {
        const chars=Array.from(sample);
        const head=chars.slice(0,75).join("") + (chars.length>75 ? "…" : "");
        descriptions.push({score,head});
        // Different requests can share the first 75 characters. Keep a
        // complete trailing phrase, with an omission mark, as a last resort.
        if (chars.length>75) {
          const suffix=chars.slice(-74).join("").replace(/^\S+\s+/u,"");
          if (suffix.length>=12 && titleTerms(suffix).size) descriptions.push({score:0,head:"…"+suffix});
        }
      }
    }
    descriptions.sort((a,b)=>b.score-a.score);
    row.title = named ? filename : descriptions[0]?.head || sourceName+" conversation";
    const alternateTitles=[...new Set(descriptions.map(d=>d.head))]
      .filter(title=>title!==row.title).slice(0,6);
    row.dismissalKey="thread-"+fingerprint([thread.key]);
    return {row,hint,time,terms,frequency,support,interior,samples,alternateTitles,ordinal:thread.index};
  }
  // Choose a distinguishing line only after deciding which chats to show.
  // Titles must never strengthen the evidence for a suggested group. Use
  // the same safe authored candidates as the original title, not tool output
  // or the archived path. A duplicate without useful context stays a duplicate.
  function distinguishTitles(ideas, recent, alternatives) {
    const shown = new Map();
    for (const idea of ideas) for (const row of idea.conversations) shown.set(row.key,row);
    for (const item of recent) shown.set(item.row.key,item.row);
    const primary = new Map(), options = new Map();
    for (const row of shown.values()) {
      const title = fold(row.title);
      primary.set(title,(primary.get(title)||0)+1);
      for (const other of alternatives.get(row) || []) {
        const key = fold(other);
        options.set(key,(options.get(key)||0)+1);
      }
    }
    for (const row of shown.values()) {
      if (primary.get(fold(row.title)) < 2) continue;
      const specific = (alternatives.get(row)||[]).find(other => {
        const key = fold(other);
        return !primary.has(key) && options.get(key)===1;
      });
      if (specific) row.title=specific;
    }
    for (const idea of ideas) {
      const counts=new Map();
      for (const c of idea.conversations) counts.set(c.title,(counts.get(c.title)||0)+1);
      idea.conversations=idea.conversations.map((c,i)=>counts.get(c.title)===1 ? c : {...c,title:c.title+" · "+(i+1)});
    }
  }

  const ideaKey = text => fold(text).replace(/[_.\s-]+/g," ");
  function* suggest(free, listing, dismissed, recent) {
    const groups = new Map(), existing = new Map(), alternatives = new WeakMap();
    const seen = new Set(Array.isArray(dismissed) ? dismissed : []);
    function group(key, name, source, priority, projectID) {
      if (!groups.has(key)) groups.set(key,{key, name, source, priority, projectID, threads:[], last:-Infinity});
      return groups.get(key);
    }
    function link(group, thread) {
      group.threads.push(thread);
      group.last = Math.max(group.last, thread.time);
    }
    const workspace = new Map(), namesByFirstWord=new Map();
    for (const {project, threads} of listing.values()) {
      const id = canonical(project.id);
      const names = new Set([ideaKey(project.name)]);
      const alias = project.name.split(/\s*(?:·|:|—)\s*|\s+-\s+/)[0].trim();
      if (usable(alias) && alias.length >= 3 && !weak.has(fold(alias))) names.add(ideaKey(alias));
      for (const name of names) {
        existing.set(name,project);
        const first=name.match(/[\p{L}\p{N}]+/u)?.[0];
        if (!first || name.length<2 || (name.length<4 && !/^\p{Lu}{2,4}$/u.test(project.name) && !name.includes("&"))) continue;
        if (!namesByFirstWord.has(first)) namesByFirstWord.set(first,new Set());
        namesByFirstWord.get(first).add(name);
      }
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
      const {terms, frequency, support, interior, samples, alternateTitles, ...item} = yield* threadInfo(free[i]);
      if (alternateTitles.length) alternatives.set(item.row,alternateTitles);
      // The first-project picker is user initiated, separate from suggestions.
      // Bound the list even for a vault with tens of thousands of sessions.
      recent.push(item);
      if (recent.length >= 2 * pickerLimit) {
        recent.sort((a,b)=>b.time-a.time || b.ordinal-a.ordinal);
        recent.length=pickerLimit;
      }
      if (seen.has(item.row.dismissalKey)) continue;
      const key = ideaKey(item.hint);
      const match = listing.get(workspace.get(key))?.project;
      if (match) {
        link(group("project:"+canonical(match.id),match.name,"existing",8,match.id),item);
      } else if (key && !workspace.has(key)) {
        link(group("folder:"+key,item.hint,"folder",7),item);
      }
      if (key) continue; // A workspace hint is stronger than incidental words.
      // Match complete existing names independently of generic phrase limits.
      // A comparison mentioning more than one project is ambiguous.
      const named=new Set();
      for (const sample of samples) {
        const normalized=ideaKey(sample);
        for (const word of new Set(normalized.match(/[\p{L}\p{N}]+/gu))) {
          for (const name of namesByFirstWord.get(word) || []) {
            if (!workspace.get(name)) continue;
            let pos=normalized.indexOf(name);
            while (pos>=0) {
              const left=normalized.slice(0,pos), right=normalized.slice(pos+name.length);
              if (!/[\p{L}\p{N}]$/u.test(left) && !/^[\p{L}\p{N}]/u.test(right)) {
                named.add(existing.get(name));
                break;
              }
              pos=normalized.indexOf(name,pos+name.length);
            }
          }
        }
      }
      if (named.size===1) {
        const [found]=named;
        link(group("project:"+canonical(found.id),found.name,"existing",8,found.id),item);
      }
      if (named.size) continue;
      // Strongest signal first. A repeated proper name beats a chance
      // opening phrase, even when the latter has more raw matches.
      const rankedTerms=[...terms].map(([name,display])=>{
        const proper=/^\p{Lu}/u.test(display), pair=name.includes(" ");
        const compound=proper && / \p{Lu}/u.test(display);
        const count=frequency.get(name) || 1;
        const distinctive=!pair && /\p{Ll}\p{Lu}/u.test(display);
        const score=compound?5:distinctive?4:pair && proper?3:pair?2:proper?1:0;
        return {name,display,count,score};
      }).sort((a,b)=>b.score-a.score || b.count-a.count);
      let budget=18;
      for (const {name,display,count,score} of rankedTerms) {
        if (existing.has(name)) continue;
        if (budget && score && (name.includes(" ") || name.length>=5) && !/[.]/.test(display)) {
          budget--;
          const g=group("phrase:"+name,display,"topic",score);
          if (score>g.priority) { g.priority=score; g.name=display; }
          if (count>=2) g.repeated=(g.repeated || 0)+1;
          if (interior.has(name)) g.interior=(g.interior||0)+1;
          if (g.witness==null) g.witness=support.get(name);
          else if (g.witness!==support.get(name)) g.independent=true;
          link(g,item);
        }
      }
    }
    const used = new Set(), ideas = [];
    const ordered = [...groups.values()].filter(g => {
        if (g.source!=="topic") return true;
        if (g.threads.length<2) return false;
        const distinct=new Set(g.threads.map(t=>t.row.title)).size;
        if (g.priority<5 && (g.repeated||0)<2 && (distinct<2 || !g.independent)) return false;
        if (g.priority===1 && (g.interior||0)<2 && (g.repeated||0)<2) return false;
        if (g.threads.length>Math.max(12,free.length*.4) &&
            !(g.priority>=4 && g.independent && (g.repeated||0)>=Math.ceil(g.threads.length*.6))) return false;
        // Large phrase-only clusters require independent repeats within
        // conversations, not a common introduction or pasted template.
        return g.threads.length<=5 || (g.priority===1 && g.independent && (g.interior||0)>=Math.ceil(g.threads.length*.8) && distinct>=Math.ceil(g.threads.length*.8)) || (g.repeated||0)>=Math.ceil(g.threads.length*.35) ||
          (g.priority>=4 && distinct>=Math.ceil(g.threads.length*.5));
      }).sort((a,b)=>b.priority-a.priority || (b.repeated||0)-(a.repeated||0) ||
        b.threads.length-a.threads.length || b.last-a.last || (a.key < b.key ? -1 : a.key>b.key ? 1 : 0));
    for (const group of ordered) {
      if (ideas.length === maxSuggestions) break;
      const threads = [...new Map(group.threads.filter(t => !used.has(t.row.key)).map(t=>[t.row.key,t])).values()];
      if (!threads.length || (group.source === "topic" && threads.length < 2)) continue;
      for (const t of threads) used.add(t.row.key);
      threads.sort((a,b)=>b.time-a.time || a.ordinal-b.ordinal);
      // A dismissal covers only conversations actually offered. Do not hide
      // the rest of a large project behind the first page of 30.
      let id, conversations;
      for (let from=0;from<threads.length;from+=maxThreads) {
        const page=threads.slice(from,from+maxThreads).map(t=>t.row);
        const token="suggestion-"+fingerprint([group.key,...page.map(t=>t.key).sort()]);
        if (seen.has(token)) continue;
        id=token;
        conversations=page;
        break;
      }
      if (!conversations) continue;
      const reason = (group.source === "existing" ? "Matches a saved project by name or workspace." :
        group.source === "folder" ? "Local workspace name matches." : "Shared wording in separate conversations.") +
        (threads.length > maxThreads ? " Showing " + conversations.length + " of " + threads.length + "." : "");
      ideas.push({id, name:group.name, reason, ...(group.projectID ? {projectID:group.projectID} : {}), conversations});
    }
    distinguishTitles(ideas,recent,alternatives);
    return ideas;
  }

  // Review histories can live in separate files. Compare only records
  // admitted to this exact query scope, in source time, giving direct
  // messages priority at the same timestamp. No state survives the query.
  function* chronology(threads, source) {
    const records=[], reviews=new Set();
    let n=0;
    for (const thread of threads) {
      for (const record of thread.records) {
        if (!(++n % 64)) yield;
        if (source && (!record.sourceName || fold(record.sourceName) !== source)) continue;
        records.push(record);
        if (ProjectBriefEngine.isReview(record.text)) reviews.add(record);
      }
    }
    if (!reviews.size) return {records,seen:null};
    records.sort((a,b)=>(validDate(a.timestamp)?a.timestamp:Infinity)-
      (validDate(b.timestamp)?b.timestamp:Infinity) || Number(reviews.has(a))-Number(reviews.has(b)));
    return {records,seen:{reviews,direct:new Set(),byThread:new Map()}};
  }

  function repeated(seen,hit,review) {
    if (!seen || hit.role!=="user" || hit.technical) return false;
    const key=ProjectBriefEngine.restatementKey(hit.quote);
    // A direct A → B → A is a genuine new confirmation. Without a direct
    // source, two independent review-only chats may each have original turns.
    if (!review) { seen.direct.add(key); return false; }
    if (seen.direct.has(key)) return true;
    const thread=conversationKey(hit.record);
    if (!seen.byThread.has(thread)) seen.byThread.set(thread,new Set());
    const local=seen.byThread.get(thread);
    if (local.has(key)) return true;
    local.add(key);
    return false;
  }
  function* homeSteps(data) {
    const {listing,free,threads,membership} = snapshot(data);
    const projects = [];
    for (const row of listing.values()) {
      const state = projectState(row), best = pool(row.project.id);
      const place=state.review?.bookmark;
      let ordinal = 0, resume;

      const {records,seen}=yield* chronology(row.threads);
      for (const record of records) {
        if (!(++ordinal % 32)) yield;
        const review=seen?.reviews.has(record);
        const fresh = state.track(record);
        for (const hit of passages(record)) {
          if (!hit) { yield; continue; }
          // A stronger direct source need not break a saved link to the
          // exact review excerpt. The host still validates text and scope.
          if (!fresh && place?.recordID===record.id && place.start===hit.start && place.end===hit.end) {
            resume={kind:hit.kind,text:hit.quote,sources:[citation(hit,row.project.id,row.project.id)]};
          }
          if (repeated(seen,hit,review)) continue;
          if (hit.technical || (hit.kind === "Evidence" && hit.quote.length < 10)) continue;
          const score = relevance[hit.kind] + (state.review && fresh ? 25 : 0) + (Number.isFinite(hit.time) ? 1 : 0);
          best.add({...hit,ordinal,score});
        }
      }
      projects.push({...state.result(),claims:homeClaims(best.list()),...(resume ? {resume} : {})});
    }
    projects.sort((a,b)=>stamp(b.updatedAt)-stamp(a.updatedAt) || b.messageCount-a.messageCount);
    const recent = [];
    const suggestions = yield* suggest(free,listing,data.continuity?.dismissed,recent);
    const unfiled = recent.length ? {
      id:"unfiled", name:"",
      reason:free.length>pickerLimit ? "Showing the most recent "+pickerLimit+" of "+free.length+" unfiled conversations. Search Dataset to find older chats." :
        "Name your project and select only the conversations that belong together.",
      conversations:recent.sort((a,b)=>b.time-a.time || b.ordinal-a.ordinal).slice(0,pickerLimit)
        .map((item,i)=>({...item.row,title:(i+1)+". "+item.row.title}))
    } : null;
    // Bind only the displayed candidates, and only their selected threads
    // need to match when accepted. The UI may approve a subset.
    for (const idea of unfiled ? [...suggestions,unfiled] : suggestions) bindChoice(idea,threads);
    if (!threads.size) return {projects,suggestions};
    return {projects,suggestions,conversationCount:threads.size,linkedCount:membership.size,
      unfiledCount:free.length,...(unfiled ? {unfiled} : {})};
  }

  function bindChoice(idea, threads) {
    const reviewed = new Map();
    for (const row of idea.conversations) {
      reviewed.set(row.key,{fields:{...row},records:threads.get(row.key).records.map(original)});
    }
    reviewedSuggestions.set(idea,{fields:{id:idea.id,projectID:idea.projectID,name:idea.name},threads:reviewed});
    return idea;
  }

  // Restrict the chooser to the unfiled conversations backing visible
  // citations. A transcript can have several references but only one checkbox.
  function fromResults(results, source) {
    const found=new Map();
    let n=0;
    for (const claim of results) for (const cite of claim.sources) {
      n++;
      const key=reviewedCitations.get(cite)?.key;
      if (!key || found.has(key) || source.excluded.has(key) || source.membership.has(key)) continue;
      const thread=source.threads.get(key);
      if (!thread) continue;
      const title="["+n+"] "+Array.from(cite.quote.replace(/\s+/g," ")).slice(0,86).join("")+
        (Array.from(cite.quote).length>86?"…":"");
      found.set(key,{key,title,recordID:cite.recordID,sourceName:cite.sourceName,messageCount:thread.records.length});
    }
    if (!found.size) return null;
    return bindChoice({id:"results",name:"",reason:"Each choice adds its entire conversation. Review the messages before including it.",
      conversations:[...found.values()]},source.threads);
  }

  function sourceDate(stamp,french=false) {
    const when = new Date(stamp);
    const months = french ? ["janvier","février","mars","avril","mai","juin","juillet","août","septembre","octobre","novembre","décembre"] : ["January","February","March","April","May","June","July","August","September","October","November","December"];
    // Match the native and browser citation labels in the device's time zone.
    return when.getDate() + " " + months[when.getMonth()] + " " + when.getFullYear();
  }

  const questionFillers=words(
    "elaborate detail further reason time whether actually much understand ask result alternative recommend propose " +
    "catch ago followed came later responsible own owner assigned owns responsibility charge day date encore " +
    "responsable occupe charge faut fallait doit reste bloque blocage depuis revue puis maintenant fait ici vraiment " +
    "rester ete etaient avez vous elles ils celui cette cet avis peut peut-on qu'on ma notre mes nos " +
    "happening happened went final already ahead currently exactly previously anything know hear reminder " +
    "earliest something mind tell working said discussed topic project action items item explain going someone"
  );
  const actionTerms=words("ship test pass block finish complete ask verify use publish deliver deploy implement resolve fix send " +
    "publier livraison verifier corriger terminer");
  const frenchQuery=/\b(?:pourquoi|comment|quelle?s?|qui|quand|avons|sommes|nous|bloque|fait|faire|reste|dernier|derniere|derniers|depuis|qu'est|ou en|rapport|paiement|ensuite|avant|precedent|maintenant|projet|quoi|decide-t-on|est-ce|puis|suis|apres|et pour|suivant|livraison|encore|a-t-|s'occupe|decidons|choisi|ete|publie|actuel|actuelle|etape|quel|prochain|prochaine|verification du)\b/;
  // Keep only a local lookup hint for the decision the user just saw.
  // Never use this hint to grant access. Follow-ups first retrieve eligible
  // evidence in the current scope, then match the exact span within it.
  function decisionHint(hit) {
    return fingerprint([hit.record.id,hit.start,hit.end,hit.quote]);
  }
  function inquiry(question, scope, context) {
    const text = fold(question);
    const sameScope = Array.isArray(context) && context[0] === scope;
    const previousDate = sameScope && typeof context[1] === "string" && context[1].startsWith("#") ?
      context[1].slice(1) : "?";
    const [date,marker,priorDecision] = previousDate.split(":");
    const afterDecision = marker==="d";
    const anchor = Number(date);
    const previous = sameScope ? context.slice(2,9).filter(t => typeof t === "string" && t.length <= 81) : [];
    const french = frenchQuery.test(text);
    const why = /\b(?:why|reason|rationale|because|pourquoi|raison|porque|por que|warum)\b|为什么|なぜ/.test(text);
    const since = /\b(?:since|depuis|desde|seit)\b.*\b(?:review\w*|checkpoint|visit\w*|here|time|revue|visite|revision|fois|vez|mal)\b/.test(text);
    const earlier = /\b(?:before|earlier|previous|original|initial|originally|avant|ancien\w*|precedent\w*|antes|zuvor)\b/.test(text);
    const when = /\b(?:when|what date|which date|on what day|on which day|quand|quelle date|cuando|wann)\b/.test(text);
    const elaborate = /\b(?:tell me more|elaborate|explain further|more about|anything else|more details|en savoir plus|plus de details)\b/.test(text);
    const current = /\b(?:current|latest|still|now|maintenant|ahora|jetzt)\b.*\b(?:choice|decision|plan|using|use|going|schedule|planning|correct|valid)\b|\b(?:plan|choix|decision) actuel\w*\b/.test(text);
    const decisions = current || /\b(?:decid\w+|decision\w*|agre\w+|chose|chosen|choose|approved|adopt\w*|choisi|choix|convenu|acord\w+|entschieden)\b|决定|決定/.test(text) || /\b(?:current|latest|earlier|first|previous|original|initial|ancien|precedent) plan\b/.test(text);
    const changes = earlier || /\b(?:chang\w*|switch\w*|revers\w*|move[sd]?|earl\w+|previous\w*|instead|before|cambi\w*|geandert)\b|改变/.test(text);
    const next = /\b(?:happen\w* next|came next|after that|since then|what followed|and then|what happened later|ensuite|apres ca|depuis lors)\b/.test(text);
    const owner = /\b(?:who|owner|responsible|owns|qui|quien|wer|responsable)\b/.test(text) && !/\b(?:est-ce qui|ce qui|what if)\b/.test(text);
    const pending = !next && !current && /\b(?:todo|next|pending|open|outstanding|remaining|unresolved|block\w*|still|left to|needs?|remain\w*|reste\w*|bloqu\w*|blocage\w*|en attente|a faire|prochaine? etape|pendiente)\b/.test(text);
    const questions = /\b(?:questions?|ask|asked|questionnements?|preguntas?)\b/.test(text);
    const proposal = /\b(?:suggest\w*|propos\w+|recommend\w*|alternatives?)\b/.test(text);
    const recent = current || next || /\b(?:latest|recent\w*|last|current|now|today|update\w*|progress|status|resume|summari[sz]\w*|summary|recap|situation|le(?:ft|ave) off|where were we|where do we stand|catch me up|when|quand|cuando|wann|happen\w*|history|timeline|ou en|en sommes|resume|dernier\w*|etat|avancement)\b/.test(text);
    const done = /\b(?:finish\w*|complete\w*|actually|pass(?:ed)?|verified|ship\w*|implement(?:ed)?|deliver(?:ed)?|released|publish\w*|deploy\w*|resolve(?:d)?|fix(?:ed)?|done|sent|livre[es]*|publie[es]*|verifie[es]*|corrige[es]*|termine[es]*|resolu[es]*)\b/.test(text);
    const subjectText = text.replace(/我们|为什么|什么|了|决定|改变|なぜ|何を|決定しました/gu," ")
      .replace(/\b(?:qu'est-ce|est-ce|[a-z]+-t-(?:elle|il|on)|(?:avons|sommes|devons|faisons)-nous|(?:est|sont)-(?:il|elle|ils|elles)|aujourd'hui|a ce jour|ou en est|et apres ca|outstanding issue|open issue|toujours en attente|en attente)\b/g," ");
    const exact = [...text.matchAll(/["“\x60«]([^"”\x60»]{2,180})["”\x60»]/gu)].map(m=>m[1].trim()).filter(Boolean);
    const topic = tokenize(subjectText).filter(w=>!syntax.has(w) && !questionFillers.has(w)).slice(0,16);
    const anchors = new Set();
    for (const token of question.matchAll(/(?:\.NET|[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*(?:\+\+|#)?)/gu)) {
      const label = root(fold(token[0]));
      if (topic.includes(label) && (/\d|[+#_]|\.|^\p{Lu}/u.test(token[0]))) anchors.add(label);
    }
    // A full name or a content phrase restricts retrieval. A grammatical
    // action can be absent from a relevant passage ("did we ship the invoice
    // export?" also needs to find a status reported as "still pending").
    const specific = topic.filter(t=>!actionTerms.has(t));
    let focus = specific.length ? specific : topic;
    const refersBack = next || earlier || why || owner || elaborate || /\b(?:it|that|those|there|then|they|these|them|about|after|quoi|cela|ca|eso)\b/.test(text);
    if (pending && !specific.length && topic[0]==="block" && text.includes(" ")) focus=[];
    if (!specific.length && previous.length && /\b(?:it|that|those|them|cela|ca)\b/.test(text)) focus=[];
    const inferred = Boolean(!focus.length && previous.length && !since && refersBack && !exact.length);
    const subjects = inferred ? previous.map(t=>t.replace(/^=/,"")) : focus;
    const specified = inferred ? previous.filter(t=>t.startsWith("=")).map(t=>t.slice(1)) : focus;
    const action = topic.find(t=>actionTerms.has(t) && !["test","verify","verifier","block"].includes(t)) ||
      (/\breleased\b/.test(text) ? "release" : topic.find(t=>actionTerms.has(t) && t!=="block"));
    return { text, french, why, since, decisions, changes, pending, questions, proposal, recent, done, subjects, specified, action, inferred, earlier, owner, next, anchor, afterDecision, priorDecision, exact, anchors, current, when, elaborate,
      broad:exact.length > 0 || why || since || decisions || changes || pending || questions || proposal || recent || done || owner };
  }

  function intentScore(hit, q) {
    const kind = hit.kind;
    if (q.questions) return kind === "Question" ? 35 : 0;
    if (q.proposal) return kind === "Proposal" ? 35 : 0;
    if (q.owner) return assigned(hit) ? 42 : kind==="Blocker" ? 24 : kind==="Question" ? 16 : 0;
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
  function namedScope(snapshot, request, context, selected = null) {
    if (selected && !snapshot.listing.has(selected)) return {error:"That project is no longer available."};
    const baseScope=selected ? "@"+selected : "@*";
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
        if (!sources.has(id)) {
          mention("source",id,name);
          const alias = {"claude code":"Claude","github copilot cli":"Copilot","gemini cli":"Gemini"}[id];
          if (alias) mention("source",id,alias);
        }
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
    let project = selected, source = null;
    const ambiguous = {error:"Several names match. Select one project or specify a more precise name."};
    const stale = {error:"The earlier project or source is no longer available. Choose a scope again."};
    if (found.length) {
      for (const hit of found.sort((a,b) => b.start-a.start)) {
        if (hit.type === "project") {
          if (selected && hit.id !== selected) return {error:"That name refers to another project. Switch projects to search there."};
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
    if (Array.isArray(context) && typeof context[0] === "string" && context[0].startsWith(baseScope+"|") &&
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
    if (!source && selected) return {request:subject.trim() || "Where did we leave off?",id:selected,scope:baseScope,prefix:""};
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
    const scope=baseScope+"|"+(project?fingerprint([project]):"")+"|"+(source?fingerprint([source]):"");
    const prefix=[selected ? "" : projects.get(project),provider ? "All " + sources.get(source) + " sources" : sources.get(source)].filter(Boolean).join(" · ") + " — ";
    return {scope,id:project,source,request:/\p{L}/u.test(subject) ? subject : "Where did we leave off?",prefix};
  }

  function* askSteps(data, question, options={}) {
    if (typeof question !== "string" || !question.trim()) return empty("Ask a question about your saved messages.");
    const input = question.slice(0,1200);
    const selectedProject = options?.projectID;
    const source = snapshot(data);
    const {listing, membership, excluded, threads} = source;
    const filter = namedScope(source,input,options?.context,selectedProject==null ? null : canonical(selectedProject));
    if (filter.error) return empty(filter.error);
    const {id,scope,request} = filter;
    const q = inquiry(request,scope,options?.context);
    const say=(en,fr)=>q.french ? fr : en;
    const retained = Array.isArray(options?.context) && options.context[0] === scope ?
      options.context.slice(0,9).filter(t=>typeof t === "string" && t.length <= 81) : [scope];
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
    const name = row ? new Set(tokenize(fold(row.project.name))) : new Set();
    const required = q.inferred ? q.subjects : q.subjects.filter(t => !name.has(t));
    const explicit = q.specified.filter(t => !name.has(t));
    const sequence = q.next || (q.earlier && q.inferred && validDate(q.anchor));
    const newerChoices = row && !q.why && !q.exact.length && required.length && (q.current || q.decisions) && !q.earlier && !q.since ? newPool() : null;
    const anchors = [...q.anchors].filter(t=>!name.has(t));
    // "Invoice export" must not match an unrelated payroll export. Retain
    // short compound subjects for follow-ups. Identifiers are checked
    // separately because the qualifier and a search phrase may span sentences.
    const specific = explicit.filter(t=>!statusWords.has(t) && !actionTerms.has(t));
    const strict = !q.exact.length && !anchors.some(t=>/[\d.+#_]/.test(t)) &&
      specific.length > 0 && specific.length <= 3 ? specific : [];
    let ordinal = 0;
    const eligible = row ? row.threads : [...threads.values()].filter(thread=>
      !excluded.has(thread.key) || membership.has(thread.key));
    const {records,seen}=yield* chronology(eligible,filter.source);
    for (const record of records) {
      if (!(++ordinal % 32)) yield;
      const include = !q.since || state.track(record);
      if (!include && !seen) continue;
      const replay = seen?.reviews.has(record);
      for (const hit of passages(record)) {
        if (!hit) { yield; continue; }
        if (repeated(seen,hit,replay) || !include) continue;
        if (hit.technical && !q.exact.length && (!required.length || q.inferred || q.decisions || q.why || q.changes)) continue;
        const terms = new Set(tokenize(hit.normalized));
        if (newerChoices && isDecision(hit.kind) && validDate(hit.time)) {
          newerChoices.add({...hit, score:0, ordinal, terms});
        }
        if (anchors.some(key => !terms.has(key)) || strict.some(key=>!terms.has(key))) continue;
        if (q.exact.some(phrase => !hit.normalized.includes(phrase))) continue;
        const overlap = required.filter(t => terms.has(t)).length;
        if (required.length && !q.exact.length && (!overlap || (!q.inferred && overlap * 2 < required.length))) continue;
        if (row && !hit.technical && validDate(hit.time)) {
          if (isDecision(hit.kind)) firstChoice = Math.min(firstChoice,hit.time);
          lastEvent = Math.max(lastEvent,hit.time);
        }
        if (sequence && (!validDate(hit.time) || (q.next ? hit.time<=q.anchor : hit.time>=q.anchor))) continue;
        if (openKind(hit)) hasOpenItem = true;
        if (!required.length && !q.since && !q.recent && !q.broad && !terms.size) continue;
        if (q.questions && hit.kind !== "Question") continue;
        if (q.proposal && hit.kind !== "Proposal") continue;
        if (!q.broad && hit.kind === "Question" && hit.normalized === q.text) continue;
        const score = (required.length ? overlap/required.length * (q.inferred ? 10 : 25) : 0)
          + intentScore(hit,q) + (q.recent ? 0 : relevance[hit.kind]);
        poolOfHits.add({...hit, score, ordinal, terms, overlap});
      }
    }
    const result = poolOfHits.list();
    const change = q.since ? state.result() : null;
    const delta = change ? say(change.added + " added · " + change.changed + " edited · " + change.removed + " removed.",
      change.added + " ajout(s) · " + change.changed + " modification(s) · " + change.removed + " suppression(s).") : "";
    if (!result.length) {
      if (change && !change.added && !change.changed) {
        return miss(change.removed ? delta + " Removed passages are no longer available." :
          "No messages have changed since your last review.");
      }
      if (sequence) return miss(q.next ? say("I found no later dated evidence in this scope.","Aucun passage daté plus récent dans ces sources.")
        : say("I found no earlier dated evidence in this scope.","Aucun passage daté antérieur dans ces sources."));
      if (q.inferred) return miss(say("I couldn’t find a matching follow-up in the selected sources. Name the subject to try again.",
        "Je n’ai trouvé aucune suite dans ces sources. Précisez le sujet de la question."));
      if (q.since && !required.length) return miss(delta + " No new passages could be quoted.");
      return miss(say("I couldn’t find a matching passage in the selected sources. Try another phrase or review the scope.",
        "Je n’ai trouvé aucun passage correspondant. Essayez une autre formulation ou vérifiez les sources sélectionnées."));
    }

    let top = result.slice(0,maxClaims);
    let answer = say("These passages match your question.","Voici les passages correspondant à votre question.");
    const decisions = result.filter(item=>isDecision(item.kind));
    const explainPrior = q.why && !q.since && !q.earlier && q.afterDecision &&
      (q.inferred || (!q.subjects.length && !q.exact.length));
    if (explainPrior) {
      const match = decisions.findIndex(item=>decisionHint(item)===q.priorDecision &&
        (validDate(q.anchor) ? item.time===q.anchor : !validDate(item.time)));
      if (match<0) return miss(say("I couldn’t verify the earlier decision in this scope. Ask about the plan again.",
        "Je ne peux pas vérifier la décision précédente dans ces sources. Précisez le plan souhaité."));
      decisions.unshift(...decisions.splice(match,1));
    } else if (q.why && !q.earlier) {
      // Decide which event the question asks about BEFORE examining reasons.
      // A reason in an older decision must not outrank an unexplained change.
      decisions.sort((a,b)=>(q.changes ? Number(b.kind==="Change")-Number(a.kind==="Change") : 0) ||
        b.time-a.time || ranked(a,b));
    }
    const paired = (q.pending || q.recent || q.done) && !q.since ? reconcile(result,Boolean(row)) : new Map();
    if (!q.since && (q.earlier || (!q.why && (q.current || q.recent || q.decisions)))) {
      decisions.sort((a,b)=>b.time-a.time || ranked(a,b));
      if (q.earlier) {
        const dated=decisions.filter(item=>validDate(item.time));
        const origin = /\b(?:initial\w*|original\w*|first|au depart)\b/.test(q.text);
        // After a dated decision, the previous plan is the closest earlier
        // one. After an ordinary progress update, skip the most recent plan.
        const primary = origin ? dated.at(-1) : sequence && q.afterDecision ? dated[0] : dated[1] || dated[0];
        if (primary) decisions.unshift(...decisions.splice(decisions.indexOf(primary),1));
      }
    }
    if (change) {
      answer = say("Since your last review · ","Depuis votre dernière revue · ") + delta;
    } else if (q.next) {
      top = result.sort((a,b) => a.time-b.time || ranked(a,b)).slice(0,maxClaims);
      answer = say("Here is what was recorded next, in order.","Voici la suite des échanges, dans l’ordre chronologique.");
    } else if (q.owner && !q.decisions) {
      const attributed = result.filter(assigned);
      const denials = result.filter(x=>x.role!=="assistant" && !["Proposal","Question"].includes(x.kind) &&
        (negative.test(x.normalized) || revoked.test(x.normalized)) &&
        /\b(?:own\w*|assigned|responsible|responsable|volunteer\w*|in charge|unassigned|will|charge|s'occupe)\b/.test(x.normalized));
      if (attributed.length || denials.length) {
        top = [...attributed,...denials].sort((a,b)=>b.time-a.time || ranked(a,b)).slice(0,maxClaims);
      }
      if (!attributed.length || denials.length || attributed.length>1) {
        answer = say("I can’t confirm who is responsible. Check the original messages before assigning this.",
          "Je ne peux pas confirmer qui en est responsable. Vérifiez les messages d’origine avant d’attribuer la tâche.");
      } else {
        answer = say("This passage mentions an assignment. Check the person and the exact commitment.",
          "Ce passage mentionne une responsabilité. Vérifiez la personne et son engagement exact.");
      }
    } else if (q.pending) {
      const outstanding = result.filter(x=>openKind(x) && !paired.has(x) &&
        (!q.action || q.action==="block" || x.terms.has(q.action)));
      if (outstanding.length) {
        top = outstanding.slice(0,maxClaims);
        answer = say("These items may still need follow-up. Open a citation to check the conversation.",
          "Ces points semblent encore ouverts. Vérifiez le contexte dans les passages cités.");
      } else if (paired.size) {
        // Show the evidence on both sides of the status change. A missing
        // current blocker does not prove there are no problems left.
        const [earlier,later] = paired.entries().next().value;
        top = [later,earlier];
        answer = say("A later update addresses this earlier issue. Check both passages before treating it as resolved.",
          "Une mise à jour plus récente traite de ce point. Vérifiez les deux passages avant de le considérer comme résolu.");
      } else {
        answer = say("I found related passages but no explicit open item.",
          "J’ai trouvé des passages liés à ce sujet, sans point en suspens explicite.");
      }
    } else if (q.questions) {
      answer = say("These questions were asked. Their current status is unconfirmed.",
        "Ces questions ont été posées. Je ne peux pas confirmer si elles ont reçu une réponse.");
    } else if (q.proposal) {
      answer = say("These are suggestions. Check the sources before treating them as decisions.",
        "Voici les suggestions. Vérifiez les sources avant de les considérer comme des décisions.");
    } else if (q.decisions || q.changes || q.why) {
      if (decisions.length) {
        // Keep successive positions visible. A later date is evidence of order,
        // not proof that an earlier decision has been formally superseded.
        const givesReason = causal.test(decisions[0].normalized);
        top = decisions.slice(0,q.why && !givesReason ? 1 : maxClaims);
        const dated = validDate(top[0].time) ? say(" on "," le ") + sourceDate(top[0].time,q.french) : "";
        if (q.why) {
          answer = givesReason
            ? say("The message" + (dated ? " recorded" + dated : "") + " gives this reason.",
                "Le message" + (dated ? " enregistré" + dated : "") + " explique ce choix.")
            : say("This decision does not state an explicit reason. Open its source for context.",
                "Cette décision ne précise pas le motif. Ouvrez la source pour voir le contexte.");
        } else if (q.earlier && sequence) {
          answer = say("This earlier decision was recorded" + dated + ".","Cette décision antérieure a été enregistrée" + dated + ".");
        } else if (decisions.length > 1) {
          if (validDate(top[0].time) && decisions.slice(1).every(d=>validDate(d.time) && d.time<top[0].time)) {
            answer = say("The latest matching decision was recorded" + dated + ". Earlier decisions follow.",
              "La décision la plus récente a été enregistrée" + dated + ". Les décisions antérieures suivent.");
          } else {
            answer = say("These decisions match. Check the dates and original statements before using them.",
              "Comparez les dates et les passages d’origine avant de retenir une décision.");
          }
        } else {
          answer = (top[0].kind === "Change" ? say("You recorded a change of plan","Vous avez changé de plan") :
            say("You recorded a decision","Vous avez pris une décision")) + dated + ".";
        }
      } else {
        answer = q.why && causal.test(top[0].normalized)
          ? say("I found a stated reason, without a confirmed user decision.",
              "Un motif est indiqué, sans confirmation de votre décision.")
          : say("I found related passages, but no explicit user decision.",
              "Ces passages ne confirment aucune décision explicite de votre part.");
      }
    } else if (q.done) {
      // A passing test does not establish a release. Require a report of
      // the specific action when one is named, never an instruction or plan.
      const reports = result.filter(item=>completion(item,q.action));
      const blocked = result.filter(item=>item.kind==="Blocker" && !paired.has(item) &&
        (!q.action || item.terms.has(q.action) || (q.action==="pass" && item.terms.has("fail"))));
      if (reports.length) {
        const outcomes = [...reports,...blocked].sort((a,b)=>b.time-a.time || ranked(a,b));
        top = outcomes.slice(0,maxClaims);
        answer = top[0].kind==="Blocker"
          ? say("The latest matching update describes a problem. Check it against the earlier report.",
            "La mise à jour la plus récente signale un problème. Comparez-la au compte rendu précédent.")
          : say("These passages report an outcome. Check the source, date and scope before relying on it.",
            "Ces passages signalent un résultat. Vérifiez la source, la date et la portée de cette information.");
      } else {
        answer = say("I found related passages but no confirmation of completion.",
          "Je n’ai trouvé aucune confirmation de réalisation dans ces passages.");
      }
    } else if (q.recent) {
      top = result.filter(item=>!paired.has(item)).slice(0,maxClaims);
      answer = say("Here are the latest matching updates.",
        "Voici les dernières mises à jour correspondantes.");
    }

    if (newerChoices && decisions.length && validDate(top[0].time) && isDecision(top[0].kind)) {
      const first = decisions[0];
      const later = newerChoices.list().find(item => item.time>first.time && item.quote!==first.quote && related(first,item,name));
      if (later && !top.some(item => item.quote === later.quote)) {
        top = [later,...top].slice(0,maxClaims);
        answer = say("A later choice may affect this plan. Compare the dated passages.",
          "Une décision ultérieure peut modifier ce plan. Comparez les passages datés.");
      }
    }
    if (q.elaborate && q.inferred) {
      const others = result.filter(item=>!validDate(q.anchor) || item.time !== q.anchor);
      if (others.length) {
        top = others.slice(0,maxClaims);
        answer = say("Here is more evidence on the same subject.","Voici d’autres passages sur ce sujet.");
      } else answer = say("I found the same matching source, without further evidence.","Je n’ai pas trouvé d’autre passage sur ce sujet.");
    }
    if (q.when && !q.since && validDate(top[0].time)) {
      const date = say("The first passage below was recorded on ","Le premier passage a été enregistré le ") + sourceDate(top[0].time,q.french) + ".";
      answer = (q.done || (q.decisions && !decisions.length)) ? date + " " + answer : date;
    }
    if ((q.recent || q.earlier || q.when) && !q.since && top.every(item => !validDate(item.time))) {
      answer = say("The matching passages are undated. I can’t establish which came last.",
        "Les passages ne sont pas datés. Je ne peux pas établir leur ordre.");
    }

    if (isDecision(top[0].kind) && ProjectBriefEngine.isReview(top[0].record.text) &&
        !q.since && (q.why || q.decisions || q.changes || q.when)) {
      const review = validDate(top[0].time) ?
        say("The review from ","La revue du ") + sourceDate(top[0].time,q.french) :
        say("This undated review","Cette revue sans date");
      const evidence = q.why ? (causal.test(top[0].normalized) ?
        say(" quotes this reason."," cite ce motif.") :
        say(" quotes a decision without a stated reason."," cite une décision sans motif explicite.")) :
        say(" quotes this decision."," cite cette décision.");
      answer = review + evidence + say(" The original decision date is unconfirmed.",
        " La date de la décision d’origine reste à confirmer.");
    }
    const subjects = explicit.length ? explicit.map(t=>"="+t) : required.length ? required : subjectKeys(top[0]);
    const anchor = "#" + (validDate(top[0].time) ? String(top[0].time) : "?") +
      (isDecision(top[0].kind) ? ":d:"+decisionHint(top[0]) : "");
    // Only offer questions appropriate to the current evidence. The next
    // turn goes through the same retrieval and scope checks as typed input.
    const followUps = [];
    if (validDate(top[0].time) && firstChoice < top[0].time && !q.earlier)
      followUps.push(say("What was the previous plan?","Quel était le plan précédent ?"));
    if (validDate(top[0].time) && lastEvent > top[0].time && !q.next)
      followUps.push(say("What happened next?","Et ensuite ?"));
    if (row && hasOpenItem && !q.pending) followUps.push(say("What is still open?","Que reste-t-il à faire ?"));
    if (!q.elaborate && subjects.length && result.length>1) followUps.push(say("Tell me more about that","En savoir plus"));
    const results=claims(top);
    const selection=row ? null : fromResults(results,source);
    return {answer:filter.prefix + answer, claims:results, ...(selection ? {selection}:{}), context:[scope,anchor,...subjects.slice(0,7)],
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
