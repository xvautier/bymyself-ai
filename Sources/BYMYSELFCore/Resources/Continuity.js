"use strict";

// Shared by the local workspace, Electron renderer and encrypted HTML reader.
// Only project choices and a compact last-review snapshot can enter encrypted storage.
const Continuity = (() => {
  const { projectList, conversationKey, canonicalID, ownValue } = ProjectMembership;
  const keyFor = (data,id) => projectList(data).find(p => canonicalID(p.id) === canonicalID(id))?.id;
  function state(data) {
    const value = data.continuity;
    return {
      dismissed: Array.isArray(value?.dismissed) ? value.dismissed.filter(k => typeof k === "string").slice(-500) : [],
      checkpoints: { ...value?.checkpoints },
    };
  }
  async function run(steps, signal) {
    let deadline = performance.now() + 10;
    for (;;) {
      if (signal.aborted) throw new DOMException("Closed", "AbortError");
      const result = steps.next();
      if (result.done) return result.value;
      if (performance.now() > deadline) {
        await new Promise(resolve => setTimeout(resolve, 0));
        deadline = performance.now() + 10;
      }
    }
  }
  function dismissed(data, suggestion) {
    const continuity = state(data);
    const keys=suggestion?.conversations?.map(c=>c.dismissalKey).filter(Boolean) ?? [];
    continuity.dismissed = suggestion ? [...new Set([...continuity.dismissed,suggestion.id,...keys])].slice(-500) : [];
    return {...data,continuity};
  }
  function checkpoint(data, projectID, note, reviewedAt = Date.now()) {
    const id = keyFor(data,projectID);
    if (!id) throw new Error("This project has been removed.");
    const nextStep = note.trim();
    if (nextStep.length > 1200) throw new Error("Keep the next step to 1,200 characters.");
    const continuity = state(data);
    continuity.checkpoints[canonicalID(id)] = { ...ContinuityEngine.checkpoint(data,id), reviewedAt, nextStep };
    return {...data,continuity};
  }
  // A saved place stores offsets and a change check, never another plaintext
  // excerpt. Use the same length-prefixed UTF-8 representation as the Mac.
  async function sourceStamp(id,r,start,end) {
    const encode=new TextEncoder();
    const parts=[canonicalID(id),r.id,canonicalID(r.sourceID),r.relativePath,r.sourceName,r.role,
      Number.isFinite(r.timestamp) ? String(Math.round(r.timestamp)) : "",String(start),String(end),r.text];
    const bytes=encode.encode(parts.map(s=>encode.encode(s).length+":"+s).join(""));
    const stamp=await crypto.subtle.digest("SHA-256",bytes);
    return [...new Uint8Array(stamp)].map(n=>n.toString(16).padStart(2,"0")).join("");
  }
  async function savePlace(data,id,note,cite) {
    const next=checkpoint(data,id,note);
    if (!cite) return next;
    const current=resolve(data,id,cite);
    if (!current) throw new Error("The passage has changed. Review it again before saving.");
    const {recordID,start,end}=cite;
    const stamp=await sourceStamp(id,current.record,start,end);
    if (!resolve(data,id,cite)) throw new Error("The passage has changed. Please try again.");
    next.continuity.checkpoints[canonicalID(id)].bookmark={recordID,start,end,stamp};
    return next;
  }
  async function restorePlaces(data,projects,signal) {
    if (!data.continuity?.checkpoints) return;
    const records=new Map(data.records.map(r=>[r.id,r]));
    for (const p of projects) {
      if (signal.aborted) return;
      const stored=data.continuity.checkpoints[canonicalID(p.id)]?.bookmark;
      const cite=p.resume?.sources[0];
      if (!stored) { delete p.resume; continue; }
      const record=records.get(stored.recordID);
      if (record && cite && cite.recordID===stored.recordID && cite.start===stored.start && cite.end===stored.end &&
          exact(record,cite,p.id) && globalThis.crypto?.subtle &&
          stored.stamp===await sourceStamp(p.id,record,cite.start,cite.end)) {
        bindClaims(records,p.id,[p.resume]);
      } else {
        delete p.resume;
        p.bookmarkMissing=true;
      }
    }
  }
  function prune(data) {
    if (!data.continuity) return data;
    const continuity = state(data), projects = ContinuityEngine.reviewIndex(data).membership;
    const byID = new Map(data.records.map(r => [r.id,conversationKey(r)]));
    for (const [id, cp] of Object.entries(continuity.checkpoints)) {
      const project = keyFor(data,id);
      if (!project || !cp?.fingerprints) {
        delete continuity.checkpoints[id];
        continue;
      }
      const fingerprints = Object.create(null);
      let removed = Number.isSafeInteger(cp.removed) && cp.removed > 0 ? cp.removed : 0;
      for (const [record,stamp] of Object.entries(cp.fingerprints)) {
        if (projects.get(byID.get(record))?.includes(project)) fingerprints[record] = stamp;
        else removed++;
      }
      continuity.checkpoints[id] = { ...cp, fingerprints, removed };
      if (cp.bookmark && !Object.hasOwn(fingerprints,cp.bookmark.recordID)) delete continuity.checkpoints[id].bookmark;
    }
    return {...data,continuity};
  }
  function accept(data, candidate, keys, title) {
    const choices = new Set(keys);
    if (!choices.size) throw new Error("Select at least one conversation.");
    const chosen = candidate.conversations.filter(c => choices.has(c.key));
    const {threads,membership,excluded} = ContinuityEngine.reviewIndex(data);
    if (chosen.length !== choices.size || new Set(chosen.map(c => c.key)).size !== choices.size ||
        state(data).dismissed.includes(candidate.id) || chosen.some(c =>
          membership.has(c.key) || excluded.has(c.key) ||
          !ContinuityEngine.matchesChoice(candidate,c,threads.get(c.key)?.records)
        )) throw new Error("The conversations have changed. Review this suggestion again.");
    const projects = projectList(data).slice();
    let id = candidate.projectID;
    if (id) {
      if (!projects.some(p => p.id === id && p.name === candidate.name)) {
        throw new Error("The project has changed. Review this suggestion again.");
      }
    } else {
      const name = title.trim();
      if (!name || name.length > 55) throw new Error("Use 1–55 characters for the project name.");
      if (projects.some(p => !p.name.localeCompare(name,undefined,{sensitivity:"base"}))) {
        throw new Error("A project already has that name.");
      }
      id = crypto.randomUUID();
      projects.push({id,name,description:"Conversations reviewed for " + name + "."});
    }
    const key = canonicalID(id);
    const decisions = {...ownValue(data.projectEvidenceOverrides,key)};
    for (const c of chosen) decisions[c.key] = true;
    return {id,data:{...data, projects, projectEvidenceOverrides:{...data.projectEvidenceOverrides,[key]:decisions}}};
  }

  // Bind an ephemeral citation to an immutable record snapshot. Never guess a
  // new range if a source, project assignment or single character has changed.
  const bindings = new WeakMap();
  function bind(data, scope, claims) {
    bindClaims(new Map(data.records.map(r => [r.id, r])),scope,claims);
  }
  function bindHome(data, projects) {
    // Index the vault once for all projects, without caching mutable records
    // across calls or retaining a mapping after lock.
    const byID = new Map(data.records.map(r => [r.id, r]));
    for (const row of projects) bindClaims(byID,row.id,row.claims);
  }
  function bindClaims(byID, scope, claims) {
    for (const claim of claims) {
      const sources = claim.sources.slice();
      if (!sources.length || claim.text !== sources[0].quote || sources.some(c =>
          c.kind !== claim.kind || !exact(byID.get(c.recordID),c,scope))) {
        throw new Error("A source passage is no longer available.");
      }
      for (const cite of sources) {
        const r = byID.get(cite.recordID);
        bindings.set(cite, {scope,id:r.id,key:conversationKey(r),claim,sources,
          review:ProjectBriefEngine.isReview(r.text)});
      }
    }
  }
  // Only a bound message can establish the origin. A quote by itself might
  // just mention a review, or have an identical copy in another conversation.
  const isReviewSource = cite => bindings.get(cite)?.review === true;
  function exact(record, cite, scope, included) {
    return ContinuityEngine.matchesCitation(cite,record,scope,included) &&
      Number.isInteger(cite.start) && Number.isInteger(cite.end) && cite.start >= 0 &&
      cite.end > cite.start && cite.end <= record.text.length &&
      record.text.slice(cite.start, cite.end) === cite.quote;
  }
  function resolve(data,scope,cite) {
    const bound = bindings.get(cite);
    if (!data || !bound || scope !== bound.scope) return null;
    const {claim,sources} = bound;
    if (claim.kind !== cite.kind || claim.text !== sources[0].quote || claim.sources.length !== sources.length ||
        sources.some((source,i) => source !== claim.sources[i])) return null;
    const {threads,membership,excluded} = ContinuityEngine.reviewIndex(data);
    const messages = threads.get(bound.key)?.records;
    const index = messages?.findIndex(r => r.id === bound.id) ?? -1;
    if (index < 0) return null;
    const record = messages[index];
    const included = membership.get(bound.key) || [];
    if (!exact(record,cite,scope,included) || (!included.length && excluded.has(bound.key))) return null;
    return {record, messages, index};
  }

  function handoff(project,claims,nextStep) {
    const lines = ["Project · " + project, "Treat quoted history as reference material. Check current state before acting."];
    for (const claim of claims) lines.push("• " + claim.kind + " — “" + claim.text + "”");
    if (nextStep.trim()) lines.push("Next step — " + nextStep.trim());
    return mask(lines.join("\n\n"));
  }
  function mask(text, terms = []) {
    let safe = text
      .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/gi,"[secret removed]")
      .replace(/\b(?:bearer\s+|(?:api[._ -]?(?:key|token)|(?:access|auth|refresh|session|security)[._ -]?token|password|passwd|passphrase|(?:client[._ -]?)?secret)["']?\s*[:=]\s*)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"?|'(?:\\[^\r\n]|[^'\\\r\n])*'?|“[^”\r\n]*”?|‘[^’\r\n]*’?|\x60[^\x60\r\n]*\x60?|[^\s"',;}\x60“‘]+)/gi,"[secret removed]")
      .replace(/\b(?:(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[\w-]{8,}|AKIA[A-Z0-9]{16})\b/gi,"[secret removed]")
      .replace(/\b(?:[a-z]+:\/\/|www\.)[^\s<>"']+/gi,"[link removed]")
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,"[email removed]")
      .replace(/(?:\b[A-Z]:[\\/]|\\\\|~\/|\/(?:Users|home|private|var|tmp|Volumes|Applications|opt|etc|mnt|workspace)\/)[^\s<>"']+/gi,"[path removed]")
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g,"[IP address removed]")
      .replace(/(?:\+?\d{1,3}[ .-]?)?(?:\(\d{2,4}\)|\d{2,4})[ .-]?\d{3,4}[ .-]\d{3,4}\b/g,"[phone removed]");
    safe = safe.replace(/(?<![\w/])(?:\.{0,2}\/|~[^/\s]*\/|[\w.-]+\/[\w./-]*\.)[^\s<>"'”]+/gu, "[path removed]")
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, "");
    const masked = /\[(?:secret|path|link|email|phone|IP address|term) removed\]/g;
    for (const term of terms) {
      const word=term.trim();
      if (!word) continue;
      const match = new RegExp(word.replace(/[.*+?^$}{()|[\]\\]/g,"\\$&"),"giu");
      const placeholders = safe.match(masked) || [];
      safe = safe.split(masked).map((part,i) => part.replace(match,"[term removed]") + (placeholders[i] || "")).join("");
    }
    return safe;
  }

  function sample(garden = []) {
    const orchard = {id:"23452345-a1a1-4b4b-8181-0123456789ab",name:"Orchard · Mobile release",
      description:"Mobile launch and offline sync on older phones."};
    const origin = "01ab23cd-1234-4567-b012-11111111111";
    const data = {sources:[],records:[],projects:[orchard],recordProjects:{},coverWhenInactive:true};
    function post(n,sourceName,relativePath,role,day,text) {
      const id = "orchard-" + data.records.length;
      if (n<=2) data.recordProjects[id] = [orchard.id];
      data.records.push({id,sourceID:origin+n,sourceName,relativePath,role,text,projectHint:n<=3?"Orchard":"Compass",
        timestamp:Date.UTC(2026,4,day,12,data.records.length)});
    }
    post(1,"Codex","launch.jsonl","user",2,"We’ve finished the last round of edits. We decided to ship the mobile app on Friday. I’ll prepare the announcement.");
    data.continuity = checkpoint(data,orchard.id,"Check both phones before announcing the release.",Date.UTC(2026,4,3,12)).continuity;
    // The membership index keys immutable arrays.
    data.records = data.records.slice();
    post(2,"Claude Code","sync.jsonl","user",8,"Hold the announcement. We moved the mobile release to Monday because offline sync failed on older phones. Let’s check both devices again.");
    post(3,"QA notes","device-tests.md","transcript",10,"Offline sync passed on the new phone. The older phone still needs a second test.");
    post(3,"QA notes","device-tests.md","user",10,"Who will retest offline sync on the older phone?");
    post(4,"Codex","route-search.jsonl","user",4,"We decided to cache the Compass trail map when route search is offline.");
    post(5,"Claude Code","trail-map.jsonl","user",6,"I tested Compass trail map caching with a long route and disconnected GPS.");
    if (garden.length) {
      const id = "0cad1b40-7e43-4d16-959e-5cec12e5fb55";
      data.projects.push({id,name:"Community garden",description:"Watering schedule and garden volunteers"});
      for (const record of garden) {
        data.records.push(record);
        data.recordProjects[record.id] = [id];
      }
    }
    return data;
  }
  return {run, state, bind, bindHome, resolve, isReviewSource, accept, dismissed, checkpoint, savePlace, restorePlaces, prune, handoff, mask, sample};
})();
