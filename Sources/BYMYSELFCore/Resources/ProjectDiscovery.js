"use strict";

// Discovery is an on-demand, read-only pass. Only message text, role, date and
// opaque ordinals enter the engine. It never sees unselected projects' text.
const ProjectDiscovery = (() => {
  function sample() {
    const examples = [
      ["Community garden", "Manage water and the volunteer schedule", [
        ["I installed drip irrigation in the raised beds and measured water use.",
          "How often should we check soil moisture beneath the mulch?"],
        ["I built a rainwater collection system beside the shed.",
          "We chose a volunteer rota for the summer."],
      ]],
      ["School greenhouse", "Teach students how to grow seedlings", [
        ["I repaired the drip irrigation lines in the school greenhouse.",
          "The seedlings need consistent soil moisture during germination."],
        ["I designed a seed starting workshop for the science class.",
          "We should compare germination rates next spring."],
      ]],
      ["Orchard restoration", "Help young trees survive dry summers", [
        ["Can a rainwater collection tank supply the orchard?",
          "Use a sensor to check soil moisture near the fruit trees."],
        ["I tested drip irrigation on the new apple trees.",
          "We shortened watering cycles after the first harvest."],
      ]],
    ];
    const sourceID = "9c08b000-2dd4-45d4-a593-e51d445229e0";
    const records = [], projects = [], recordProjects = {};
    for (const [i, [name, description, threads]] of examples.entries()) {
      const id = "9c08b000-2dd4-45d4-a593-e51d445229e" + (i + 1);
      projects.push({ id, name, description });
      for (const [j, messages] of threads.entries()) {
        const relativePath = "garden-" + (i + 1) + "-" + (j + 1) + ".jsonl";
        for (const [k, text] of messages.entries()) {
          const recordID = "example-" + records.length;
          if (k === 0) recordProjects[recordID] = [id];
          records.push({ id: recordID, relativePath, sourceID, sourceName: "Garden notebook",
            role: k === 0 || (i === 0 && j === 0) ? "user" : "assistant",
            text, timestamp: 1780000000000 + records.length * 86400000 });
        }
      }
    }
    return { sources: [], coverWhenInactive: true, projects, records, recordProjects };
  }

  async function build(data, projectIDs, signal) {
    const { canonicalID, conversationKey, projectList, projectMembership } = ProjectMembership;
    function check() {
      if (signal?.aborted) throw new DOMException("Discovery cancelled", "AbortError");
    }
    check();
    const scope = new Set(Array.from(projectIDs, canonicalID));
    const selected = projectList(data).filter(p => scope.has(canonicalID(p.id)));
    const projects = [...new Map(selected.map(p => [canonicalID(p.id), p])).values()];
    const records = data.records.slice();
    const membership = projectMembership(records, projects, data.recordProjects, data.projectEvidenceOverrides);
    const projectIndex = new Map(projects.map((p, index) => [p.id, index]));
    const contributors = new Set();
    const threads = new Map();
    for (const [key, ids] of membership) {
      const projectIndices = ids.map(id => projectIndex.get(id));
      for (const index of projectIndices) contributors.add(index);
      threads.set(key, { ordinal: threads.size, projectIndices });
    }
    const stats = { projectCount: contributors.size, conversationCount: threads.size };
    if (contributors.size < 2 || threads.size < 2) return { ...stats, knowledge: [], expertise: [] };

    // A message shared by projects is scanned once. Yield within a long transcript
    // as well as between messages so that closing the vault can interrupt the pass.
    const builder = ProjectDiscoveryEngine.create();
    let deadline = performance.now() + 12;
    const pause = async () => {
      await new Promise(resume => setTimeout(resume, 0));
      check();
      deadline = performance.now() + 12;
    };
    for (const [index, record] of records.entries()) {
      const thread = threads.get(conversationKey(record));
      if (thread) {
        const message = { text: record.text, role: record.role.toLowerCase(), timestamp: record.timestamp };
        const steps = builder.scan(message, index, thread.ordinal, thread.projectIndices);
        while (!steps.next().done) {
          if (performance.now() >= deadline) await pause();
        }
      }
      if (performance.now() >= deadline) await pause();
    }
    check();
    const summary = builder.summary();
    const digests = new Map();
    async function topics(groups, practiceOnly) {
      const result = [];
      for (const group of groups) {
        const sources = [], projectsSeen = new Set(), threadsSeen = new Set();
        for (const hit of group.sources) {
          check();
          const record = records[hit.index], project = projects[hit.project];
          const key = record && conversationKey(record);
          if (!project || !membership.get(key)?.includes(project.id) ||
              (practiceOnly && (hit.kind !== "practice" || record.role.toLowerCase() !== "user"))) {
            throw new Error("Invalid discovery evidence.");
          }
          if (!digests.has(record)) digests.set(record, await ProjectBrief.fingerprint(record.text));
          sources.push(ProjectBrief.citation(record, project, hit, digests.get(record)));
          projectsSeen.add(project.id);
          threadsSeen.add(key);
        }
        if (projectsSeen.size >= 2 && threadsSeen.size >= 2) {
          result.push({ label: group.label, projectCount: projectsSeen.size, conversationCount: threadsSeen.size, sources });
        }
      }
      return result;
    }
    const knowledge = await topics(summary.knowledge, false);
    const expertise = await topics(summary.expertise, true);
    check();
    return { ...stats, knowledge, expertise };
  }
  return { build, sample };
})();
