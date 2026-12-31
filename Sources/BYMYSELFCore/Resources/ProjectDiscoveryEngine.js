"use strict";

// This engine sees only the curated messages the caller supplies. No project
// names, file paths, model outputs, tag categories or external services are used.
const ProjectDiscoveryEngine = (() => {
  const linkLimit = 6, topicLimit = 16;
  const words = text => new Set(text.split(/\s+/));
  const actions = words(
    "adapted added administered analyzed analysed applied architected assembled assessed audited automated " +
    "benchmarked built calibrated coded compared compiled completed configured constructed coordinated created " +
    "debugged delivered deployed designed developed diagnosed documented drafted evaluated fabricated fixed " +
    "implemented improved installed integrated investigated launched led maintained managed measured migrated " +
    "modeled modelled monitored operated optimized optimised organized organised produced published " +
    "rebuilt refactored released repaired replaced resolved restored reviewed ran set shipped solved tested " +
    "tracked trained translated tuned upgraded validated verified wrote");
  const stop = words(
    "the this these that those and then they their them there here from into over under above across off about " +
    "near beneath through after before for with without between around below more than all each several once " +
    "both every same other also just only some any how often what when which who whom where why while whether " +
    "your you our ours its his her can could should would will does did done was were been are have has had " +
    "might may must never not always still now later first second last again next another such much many most " +
    "like need want help trying try please thanks thank hello great sure yes okay good correct right suggest " +
    "recommend consider think make keep made use using uses used create build fix add update change run support " +
    "choose decide decided chose allow ensure enable check verify avoid implement include take get give find " +
    "work works worked working way well better new old different simple really recently already successfully " +
    "personally currently previously project projects task tasks issue issues problem problems solution solutions " +
    "question questions answer answers step steps example examples message messages request requests response " +
    "item items thing things team teams plan plans change changes point points detail details important relevant " +
    "ready final information context result results read look start started finish finished following " +
    "passed failed expected looks provide summary review completed planned locally needed suggested given above");
  // These words can help name a phrase but are usually unhelpful alone.
  const weak = words(
    "app apps code data file files test tests testing system systems service services tool tools product products " +
    "model models feature features report reports process processes flow workflow client server source version " +
    "design development implementation setup configuration application applications building making user users " +
    "internal current local existing additional shared specific public private large small multiple production");
  const uncertain = /\b(?:no|not|never|without|uncertain|unsure|maybe|perhaps|possibly|failed|attempted|apparently|if|unless|whether|wish|hope|but|except|pretend|hypothetical|suppose|tomorrow|future|only planned|planning to|next week)\b|n't\b/;
  const indirect = /\b(?:about|regarding|ask|asked|asking|learn|study|explore|inquire|teach|understand|try|how to|help with|please|they|he|she|we|someone)\b|\b(?:docs?|documentation|article|tutorial|course|proposal|draft|blog|guide|presentation)\b.*\b(?:for|on|of|describing|explaining)\b/;
  const described = /\b(?:request|prompt|tutorial|certification|proposal|instructions?|lesson|course|plan)\b/;
  const otherActor = /\b(?:while|after|before|because|and|where)\s+(?:(?:a|an|my|the|our)\s+)?[\p{L}]+\s+([\p{L}]+)\b/gu;
  const proposal = /\b(?:suggest|recommend|propose|would|should|might|could|may|will|intend|want|plan to|planned to|going to)\b|'ll\b/;
  const question = /[?？]|^(?:how|when|what|where|who|why|which|can|could|would|should|does|is|are|did)\b/;
  const choice = /^(?:(?:i|we)(?:'ve| have)? )?(?:decided|chose|selected|approved|rejected|agreed|switched)\b|^decision:/;
  const sensitive = /[@{}<>]|https?:\/\/|www\.|[\\/][\w.-]+[\\/]|(?:\w[_=])\w|\d{5}|\b[\da-f]{12,}\b|\b(?:password|passphrase|bearer|secret|token|ssn|mrn|account number|phone number|email|api[- ]?key|address|patient|contact name)\b/i;

  function classify(text, role) {
    if (question.test(text)) return "question";
    if (proposal.test(text)) return "proposal";
    const action = /^(i|we)(?:'ve| have)? (?:personally |successfully |recently )?([a-z]+)\b/.exec(text);
    if (action && actions.has(action[2])) {
      // A user's statement of completed personal work is the only practice
      // signal. Uncertain, negative and mixed-subject sentences stay contextual.
      const rest = text.slice(action[0].length);
      if (role !== "user" || uncertain.test(text) || /[;:]/.test(text) ||
          indirect.test(rest) || described.test(rest)) return "report";
      for (const clause of rest.matchAll(otherActor)) {
        if (actions.has(clause[1])) return "report";
      }
      return action[1] === "i" ? "practice" : "team";
    }
    if (choice.test(text) && !uncertain.test(text)) return role === "user" ? "decision" : "report";
    return "context";
  }

  // Extract contiguous one-, two- and three-word subjects. Punctuation and
  // function words break the run, so a label never joins distant fragments.
  const shortTerms = words("sql git css vue php api aws gcp ios dns cpu gpu");
  function phrases(excerpt) {
    const found = new Map();
    let run = [], end = 0;
    for (const token of excerpt.matchAll(/CI\/CD|(?:ASP|VB)?\.NET|[\p{L}][\p{L}\p{M}\p{N}]*(?:\+\+|#|\.js)?/gu)) {
      const display = token[0];
      const term = display.toLowerCase();
      if (!/^[ \t\r\n-]+$/.test(excerpt.slice(end, token.index))) run = [];
      end = token.index + display.length;
      const technical = shortTerms.has(term) || display === "Go" || display === "C" || display === "R" ||
        /[A-Z].*[A-Z]|[a-z][A-Z]|[+#]|\d/.test(display);
      if (display.length > 28 || stop.has(term) || actions.has(term) ||
          (term.length < 3 && !technical) || /\d{3}/.test(display)) {
        run = [];
        continue;
      }
      run.push({ term, display, strong: !weak.has(term) && (term.length >= 4 || technical) });
      if (run.length > 3) run.shift();
      for (let i = 0; i < run.length; i++) {
        const part = run.slice(i);
        if (!part.some(word => word.strong)) continue;
        const key = part.map(word => word.term).join(" ");
        if (key.length <= 54) found.set(key, part.map(word => word.display).join(" "));
      }
    }
    return found;
  }

  function rank(a, b) {
    return b.priority - a.priority || b.time - a.time || a.index - b.index || a.start - b.start;
  }

  function independent(a, b) {
    return a.thread !== b.thread && a.key !== b.key &&
      (a.projects.length > 1 || b.projects.length > 1 || a.projects[0] !== b.projects[0]);
  }

  // A long discussion or a high-volume project cannot monopolize the examples.
  // Keep a representative for each project, preferring personal work when present.
  function retain(rows, item, limit) {
    let count = 0, worst = -1;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].thread !== item.thread) continue;
      if (rows[i].key === item.key) {
        if (rank(item, rows[i]) < 0) rows[i] = item;
        return;
      }
      count++;
      if (worst < 0 || rank(rows[i], rows[worst]) > 0) worst = i;
    }
    if (count >= 3) {
      if (rank(item, rows[worst]) < 0) rows[worst] = item;
      return;
    }
    if (rows.length < limit) { rows.push(item); return; }
    const covered = new Set(), keep = new Set();
    for (const practice of [true, false]) {
      for (const row of rows) {
        if ((row.kind === "practice") !== practice) continue;
        for (const p of row.projects) {
          if (!covered.has(p)) keep.add(row);
          covered.add(p);
        }
      }
    }
    worst = -1;
    for (let i = 0; i < rows.length; i++) {
      if (keep.has(rows[i])) continue;
      if (worst < 0 || rank(rows[i], rows[worst]) > 0) worst = i;
    }
    if (worst >= 0 && (item.kind === "practice" || item.projects.some(p => !covered.has(p)) ||
        rank(item, rows[worst]) < 0)) rows[worst] = item;
  }

  // A path through the graph spends one distinct passage, one distinct thread
  // and one distinct project. Rerouting an earlier choice lets a multi-filed
  // thread support a second project without counting the same evidence twice.
  function representatives(candidates) {
    if (candidates.length < 2) return [];
    // Copies of a multi-message thread must not supply different sentences
    // to both sides of a match. Collapse equal sets of evidence for this topic.
    const signatures = new Map();
    for (const item of candidates) {
      if (!signatures.has(item.thread)) signatures.set(item.thread, []);
      signatures.get(item.thread).push(item.key);
    }
    for (const [thread, keys] of signatures) signatures.set(thread, JSON.stringify(keys.sort()));
    const start = [], finish = [];
    const passages = new Map(), threads = new Map(), projects = new Map();
    function connect(from, to) {
      const edge = { to, open: true };
      const back = { to: from, open: false, back: edge };
      edge.back = back;
      from.push(edge);
      to.push(back);
      return edge;
    }
    for (const item of candidates) {
      if (!passages.has(item.key)) {
        const node = [];
        passages.set(item.key, node);
        connect(start, node);
      }
      const signature = signatures.get(item.thread);
      if (!threads.has(signature)) {
        const input = [], output = [];
        connect(input, output);
        threads.set(signature, { input, output, choices: new Map(), quotes: new Map() });
      }
      const thread = threads.get(signature);
      for (const project of item.projects) {
        if (!projects.has(project)) {
          const node = [];
          projects.set(project, node);
          connect(node, finish);
        }
        if (!thread.choices.has(project)) {
          thread.choices.set(project, connect(thread.output, projects.get(project)));
        }
      }
      if (!thread.quotes.has(item.key)) {
        thread.quotes.set(item.key, { edge: connect(passages.get(item.key), thread.input), copies: [] });
      }
      thread.quotes.get(item.key).copies.push(item);
    }
    if (Math.min(passages.size, threads.size, projects.size) < 2) return [];
    for (let i = 0; i < linkLimit; i++) {
      const queue = [start], path = new Map([[start, null]]);
      for (let j = 0; j < queue.length && !path.has(finish); j++) {
        for (const edge of queue[j]) {
          if (edge.open && !path.has(edge.to)) {
            path.set(edge.to, edge);
            queue.push(edge.to);
          }
        }
      }
      if (!path.has(finish)) break;
      for (let node = finish; node !== start;) {
        const edge = path.get(node);
        edge.open = false;
        edge.back.open = true;
        node = edge.back.to;
      }
    }
    const sources = [], used = new Set(), seen = new Set();
    function cite(item, project) {
      used.add(signatures.get(item.thread));
      seen.add(item.key);
      const { index, start, end, kind } = item;
      sources.push({ index, start, end, kind, project });
    }
    for (const thread of threads.values()) {
      for (const [project, edge] of thread.choices) {
        if (edge.open) continue;
        const quote = [...thread.quotes.values()].find(q => !q.edge.open);
        // Link the copy that really belongs to the project selected by the matching.
        const original = quote.copies.find(item => item.projects.includes(project));
        if (original) cite(original, project);
      }
    }
    if (sources.length < 2) return [];
    for (const item of candidates) {
      if (sources.length === linkLimit) break;
      if (!used.has(signatures.get(item.thread)) && !seen.has(item.key)) cite(item, item.projects[0]);
    }
    return sources;
  }

  function select(topics, practice) {
    const eligible = [];
    for (const [key, { label, examples }] of topics) {
      const candidates = practice ? examples.filter(item => item.kind === "practice") : examples.slice();
      if (candidates.length < 2) continue;
      const sources = representatives(candidates.sort(rank));
      if (sources.length < 2) continue;
      const projectCount = new Set(sources.map(s => s.project)).size;
      const score = projectCount * 12 + sources.length * 2 + key.split(" ").length * 3
        + sources.filter(s => s.kind === "practice").length;
      eligible.push({ key, score, topic: { label, projectCount, conversationCount: sources.length, sources } });
    }
    eligible.sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const selected = [];
    for (const candidate of eligible) {
      const name = " " + candidate.key + " ";
      if (selected.some(({ key }) => name.includes(" " + key + " ") || (" " + key + " ").includes(name))) continue;
      selected.push(candidate);
      if (selected.length === topicLimit) break;
    }
    return selected.map(row => row.topic);
  }

  function create() {
    // A bounded first-occurrence table avoids retaining a vocabulary-sized
    // collection of passage lists. Only repeated subjects advance to ranking.
    const topics = new Map();
    let recent = new Map(), older = new Map();
    function observe(key, label, item) {
      const topic = topics.get(key);
      if (topic) { retain(topic.examples, item, 32); return; }
      const examples = recent.get(key) || older.get(key) || [];
      if (examples.some(row => independent(row, item))) {
        if (topics.size >= 4096) return;
        recent.delete(key);
        older.delete(key);
        examples.push(item);
        topics.set(key, { label, examples });
        return;
      }
      retain(examples, item, 4);
      // Rotate two generations together instead of iterating a growing number
      // of deleted Map entries for every new phrase.
      if (recent.size >= 16384) {
        older = recent;
        recent = new Map();
      }
      recent.set(key, examples);
    }

    function* scan(message, index, thread, projectIndices) {
      const projects = [...new Set(projectIndices)].slice(0, linkLimit);
      if (!projects.length) return;
      yield* ProjectBriefEngine.passages(message.text, (excerpt, start, end) => {
        if (excerpt.length < 12 || sensitive.test(excerpt)) return;
        const text = excerpt.normalize("NFKC").toLowerCase().replace(/’/g, "'").replace(/\s+/g, " ");
        const kind = classify(text, message.role);
        const key = ProjectBriefEngine.restatementKey(text).replace(/^(i|we)(?:'ve| have) /, "$1 ")
          .replace(/[^\p{L}\p{N}]+/gu, " ").split(" ")
          .filter(word => word && !/^(?:a|an|the|please|kindly|personally|recently|successfully)$/.test(word)).join(" ");
        const priority = kind === "practice" ? 3 : message.role === "user" ? 2 : 1;
        const time = Number.isFinite(message.timestamp) ? message.timestamp : -Infinity;
        const item = { index, start, end, thread, projects, key, kind, priority, time };
        for (const [topic, label] of phrases(excerpt)) observe(topic, label, item);
      });
    }

    function add(...args) {
      for (const _ of scan(...args)) { /* Synchronous host. */ }
    }
    function summary() {
      return { knowledge: select(topics, false), expertise: select(topics, true) };
    }
    return { scan, add, summary };
  }
  return { create };
})();
