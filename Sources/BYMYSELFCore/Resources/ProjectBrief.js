"use strict";

// Only the encrypted owner vault can persist the index. No original or normalized
// passages, source paths, or generated summaries are part of it.
const ProjectBrief = (() => {
  const { projectList, conversationKey, indexedConversations, projectMembership, ownValue } = ProjectMembership;
  const encoder = new TextEncoder();
  const version = 4;
  const maxEntries = 100000;
  const maxSpans = 200000;
  const projectID = project => project.id.toLowerCase();

  function membership(data, project) {
    const saved = projectList(data).find(item => projectID(item) === projectID(project));
    if (!saved || saved.name !== project.name || saved.description !== project.description) return new Map();
    return projectMembership(data.records, [saved], data.recordProjects, data.projectEvidenceOverrides);
  }

  async function fingerprint(text) {
    const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(text));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  function check(signal) {
    if (signal?.aborted) throw new DOMException("Brief cancelled", "AbortError");
  }

  // Prefer the just-built project. Index eviction only affects work on a subsequent build.
  function remember(data, project, cache) {
    const next = Object.create(null);
    const id = projectID(project);
    let capacity = maxEntries, spans = maxSpans;
    for (const [key, value] of [[id, cache], ...Object.entries(data.projectBriefCache ?? {})]) {
      if (Object.hasOwn(next, key) || !value || value.version !== version || !value.entries) continue;
      const entries = Object.values(value.entries);
      const size = entries.reduce((sum, item) => sum + (item?.spans?.length || 0), 0);
      if (entries.length > capacity || size > spans) continue;
      next[key] = value;
      capacity -= entries.length;
      spans -= size;
    }
    return { ...data, projectBriefCache: next };
  }

  // An exclusion or deletion must not keep the old offsets or identifiers on disk.
  // Carry only a count until the next successful build.
  function pruned(data) {
    if (!data.projectBriefCache) return data;
    const projects = projectList(data).filter(p => ownValue(data.projectBriefCache, projectID(p)));
    if (!projects.length) return { ...data, projectBriefCache: undefined };
    const matches = projectMembership(data.records, projects, data.recordProjects, data.projectEvidenceOverrides);
    const byID = new Map(data.records.map(r => [r.id, matches.get(conversationKey(r))]));
    const caches = Object.create(null);
    for (const project of projects) {
      const previous = data.projectBriefCache[projectID(project)];
      if (previous.version !== version || !previous.entries) continue;
      const entries = Object.create(null);
      let removed = previous.removed || 0;
      for (const [key, entry] of Object.entries(previous.entries)) {
        if (byID.get(key)?.includes(project.id)) entries[key] = entry;
        else removed++;
      }
      caches[projectID(project)] = { ...previous, removed, entries };
    }
    return { ...data, projectBriefCache: caches };
  }

  async function build(data, project, signal) {
    check(signal);
    // The original array may have been refreshed since the last build.
    const records = data.records.slice();
    const included = membership({ ...data, records }, project);
    const conversations = indexedConversations(records);
    const engine = ProjectBriefEngine.create(project);
    const profile = await fingerprint(project.name + "\0" + project.description);
    check(signal);
    const prior = ownValue(data.projectBriefCache, projectID(project));
    const previous = prior?.version === version && prior.entries ? prior : null;
    const pending = new Set(Object.keys(previous?.entries ?? {}));
    const stats = { first: !previous, added: 0, changed: 0, reused: 0, removed: 0 };
    const entries = Object.create(null);
    const cache = { version, profile, removed: 0, entries };
    let deadline = performance.now() + 12;
    const pause = async () => {
      await new Promise(resume => setTimeout(resume, 0));
      check(signal);
      deadline = performance.now() + 12;
    };

    // Batch small messages to avoid serial Web Crypto round trips. Keep long transcripts
    // cancellable and never hash the rest of the vault outside this project's membership.
    const indices = [];
    for (const [i, record] of records.entries()) {
      if (included.has(conversationKey(record))) indices.push(i);
      if (performance.now() >= deadline) await pause();
    }
    for (let cursor = 0; cursor < indices.length;) {
      let bytes = 0;
      const batch = [];
      while (cursor < indices.length && batch.length < 64 && bytes < 256 * 1024) {
        const index = indices[cursor++];
        bytes += records[index].text.length * 2;
        batch.push(index);
      }
      const digests = await Promise.all(batch.map(i => fingerprint(records[i].text)));
      check(signal);
      for (const [position, index] of batch.entries()) {
        const record = records[index];
        const digest = digests[position];
        const ordinal = conversations.get(conversationKey(record)).index;
        const role = record.role.toLowerCase();
        const input = { role, text: record.text, timestamp: record.timestamp };
        const priorEntry = ownValue(previous?.entries, record.id);
        pending.delete(record.id);
        let reused = false;
        if (previous?.profile === profile && priorEntry?.digest === digest && priorEntry.role === role) {
          const replay = engine.replaySteps(input, index, ordinal, priorEntry.spans);
          let step;
          while (!(step = replay.next()).done) {
            if (performance.now() >= deadline) await pause();
          }
          reused = step.value;
        }
        if (reused) {
          stats.reused++;
          entries[record.id] = priorEntry;
        } else {
          if (priorEntry) stats.changed++;
          else stats.added++;
          const scan = engine.scan(input, index, ordinal);
          let step;
          while (!(step = scan.next()).done) {
            if (performance.now() >= deadline) await pause();
          }
          entries[record.id] = { digest, role, spans: step.value };
        }
        if (performance.now() >= deadline) await pause();
      }
    }
    stats.removed = pending.size + (previous?.removed || 0);
    check(signal);
    const { highlights, timeline, omitted } = engine.summary();
    const bind = hit => {
      const record = records[hit.index];
      if (!record || !included.has(conversationKey(record))) throw new Error("Invalid source membership.");
      return citation(record, project, hit, entries[record.id].digest);
    };
    const group = ({ decision, count, sources }) => ({ decision, count, sources: sources.map(bind) });
    return { highlights: highlights.map(group), timeline: timeline.map(group), omitted, stats, cache };
  }

  // Keep source provenance on the temporary citation, never in the saved
  // index or the text sent to the model. Read only an already included record.
  const reviews = new WeakSet();
  const isReviewSource = citation => reviews.has(citation);

  // Shared by project briefs and cross-project discovery. The caller verifies
  // membership for the snapshot, then resolve checks it again on every click.
  function citation(record, project, { start, end, kind }, digest) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || end <= start || end > record.text.length) throw new Error("Invalid source passage.");
    const source = {
      project: { id: project.id, name: project.name, description: project.description },
      key: conversationKey(record), recordID: record.id, sourceID: record.sourceID, sourceName: record.sourceName,
      role: record.role, timestamp: record.timestamp, quote: record.text.slice(start, end),
      start, end, kind, digest,
    };
    if (ProjectBriefEngine.isReview(record.text)) reviews.add(source);
    return source;
  }

  async function generate(data, project, signal) {
    return (await build(data, project, signal)).highlights.map(group => group.sources[0]);
  }

  // Never relocate a quote by searching its text. The same words may occur more than once.
  async function resolve(citation, data) {
    if (!data) return null;
    const conversation = data.records.filter(item => conversationKey(item) === citation.key);
    if (!membership({ ...data, records: conversation }, citation.project).has(citation.key)) return null;
    const record = conversation.find(item => item.id === citation.recordID);
    const { start, end } = citation;
    if (!record || record.sourceID !== citation.sourceID || record.sourceName !== citation.sourceName ||
        record.role !== citation.role || record.timestamp !== citation.timestamp ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start ||
        end > record.text.length || record.text.slice(start, end) !== citation.quote ||
        await fingerprint(record.text) !== citation.digest) return null;
    return { record, start, end, conversation };
  }

  return { build, generate, resolve, isReviewSource, remember, pruned, citation, fingerprint };
})();
