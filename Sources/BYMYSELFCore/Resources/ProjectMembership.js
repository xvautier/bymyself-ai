"use strict";

// One conversation index and one set of membership rules for the app and its offline reader.
const ProjectMembership = (() => {
  function projectList(dataset) {
    return Array.isArray(dataset?.projects) ? dataset.projects.filter(project =>
      project && typeof project.id === "string" && typeof project.name === "string" &&
      typeof project.description === "string") : [];
  }

  const conversationCache = new WeakMap();
  const canonicalID = id => typeof id === "string" ? id.toLowerCase() : "";
  const ownValue = (object, key) => object && Object.hasOwn(object, key) ? object[key] : undefined;
  const conversationKey = record => canonicalID(record.sourceID) +
    (record.relativePath ? ":path:" + record.relativePath : ":record:" + record.id);

  function indexedConversations(records) {
    if (conversationCache.has(records)) return conversationCache.get(records);
    const conversations = new Map();
    for (const [index, record] of records.entries()) {
      const key = conversationKey(record);
      if (!conversations.has(key)) conversations.set(key, { key, index, records: [] });
      conversations.get(key).records.push(record);
    }
    conversationCache.set(records, conversations);
    return conversations;
  }

  function inferredIDs(recordProjects, record) {
    const ids = ownValue(recordProjects, record.id);
    return Array.isArray(ids) ? ids : [];
  }

  function projectMembership(records, projects, recordProjects, overrides) {
    const membership = new Map();
    if (!projects.length) return membership;
    const byID = new Map(projects.map(project => [canonicalID(project.id), project.id]));
    const conversations = indexedConversations(records);
    for (const { key, records: messages } of conversations.values()) {
      const inferred = new Set();
      for (const record of messages) {
        for (const id of inferredIDs(recordProjects, record)) {
          if (byID.has(canonicalID(id))) inferred.add(byID.get(canonicalID(id)));
        }
      }
      if (inferred.size) membership.set(key, inferred);
    }
    for (const [keyID, originalID] of byID) {
      for (const [key, decision] of Object.entries(ownValue(overrides, keyID) ?? {})) {
        if (decision === true && conversations.has(key)) {
          if (!membership.has(key)) membership.set(key, new Set());
          membership.get(key).add(originalID);
        } else if (decision === false && membership.has(key)) {
          const ids = membership.get(key);
          ids.delete(originalID);
          if (!ids.size) membership.delete(key);
        }
      }
    }
    const order = new Map(projects.map((project, index) => [project.id, index]));
    for (const [key, ids] of membership) {
      membership.set(key, [...ids].sort((first, second) => order.get(first) - order.get(second)));
    }
    return membership;
  }

  return { projectList, canonicalID, ownValue, conversationKey, indexedConversations, inferredIDs, projectMembership };
})();
