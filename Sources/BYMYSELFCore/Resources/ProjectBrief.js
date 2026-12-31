"use strict";

// Use the committed vault snapshot, never a map page, preview or in-progress classifier output.
const ProjectBrief = (() => {
  const { projectList, conversationKey, indexedConversations, projectMembership } = ProjectMembership;
  const encoder = new TextEncoder();

  function membership(data, project) {
    const saved = projectList(data).find(item => item.id === project.id);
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

  async function generate(data, project, signal) {
    check(signal);
    const included = membership(data, project);
    if (!included.size) return [];
    const conversations = indexedConversations(data.records);
    const engine = ProjectBriefEngine.create(project);
    function* scan() {
      for (const [index, record] of data.records.entries()) {
        const key = conversationKey(record);
        if (included.has(key)) {
          yield* engine.scan({ text: record.text, role: record.role.toLowerCase(), timestamp: record.timestamp },
            index, conversations.get(key).index);
        }
        yield;
      }
    }
    let deadline = performance.now() + 12;
    for (const _ of scan()) {
      if (performance.now() >= deadline) {
        await new Promise(resume => setTimeout(resume, 0));
        check(signal);
        deadline = performance.now() + 12;
      }
    }
    const results = [];
    const digests = new Map();
    for (const { index, start, end, kind } of engine.finish()) {
      check(signal);
      const record = data.records[index];
      if (!record || !included.has(conversationKey(record)) || !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) || start < 0 || end <= start || end > record.text.length) {
        throw new Error("Invalid source passage.");
      }
      if (!digests.has(index)) digests.set(index, await fingerprint(record.text));
      results.push({
        project: { id: project.id, name: project.name, description: project.description },
        key: conversationKey(record), recordID: record.id, sourceID: record.sourceID, sourceName: record.sourceName,
        role: record.role, timestamp: record.timestamp, quote: record.text.slice(start, end),
        start, end, kind, digest: digests.get(index),
      });
    }
    check(signal);
    return results;
  }

  // Never relocate a quote by searching its text. The same words may occur more than once.
  async function resolve(citation, data) {
    if (!data) return null;
    // Resolve against live records, independently of the cached index used for generation.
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

  return { generate, resolve };
})();
