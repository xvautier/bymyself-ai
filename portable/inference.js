"use strict";

const localInference = (() => {
  const encode = new TextEncoder();
  let definition;
  let model;

  function settings() {
    definition ??= JSON.parse(vaultCore.decode.decode(vaultCore.fromBase64("{{TAGGER_MODEL}}")));
    return definition;
  }

  function countTerms(text, stopWords, config) {
    const bytes = encode.encode(text.slice(0, config.maximumInputBytes)).subarray(0, config.maximumInputBytes);
    const terms = new Map();
    let word = "";
    let inputTokens = 0;
    function flush() {
      if (word.length >= 2 && !stopWords.has(word)) {
        inputTokens += 1;
        terms.set(word, Math.min(config.maximumTermFrequency, (terms.get(word) ?? 0) + 1));
      }
      word = "";
    }
    for (const byte of bytes) {
      if (byte >= 65 && byte <= 90) word += String.fromCharCode(byte + 32);
      else if ((byte >= 97 && byte <= 122) || (byte >= 48 && byte <= 57)) word += String.fromCharCode(byte);
      else flush();
    }
    flush();
    return { terms, inputTokens };
  }

  function train(config) {
    const stopWords = new Set(config.stopWords);
    const documents = config.classes.map(({ label, examples }) => ({
      label, terms: countTerms(examples.join(" "), stopWords, config).terms,
    }));
    const counts = new Map();
    for (const { terms } of documents) {
      for (const word of terms.keys()) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    const idf = new Map([...counts].map(([word, count]) => [word, Math.log(1 + documents.length / count)]));
    const centroids = documents.map(({ label, terms }) => {
      const weights = [...terms.keys()].sort().map(word => [word, Math.sqrt(terms.get(word)) * idf.get(word)]);
      const norm = Math.sqrt(weights.reduce((sum, [, weight]) => sum + weight * weight, 0));
      return { label, vector: new Map(weights.map(([word, weight]) => [word, weight / norm])) };
    });
    return { stopWords, idf, centroids };
  }

  function scoreTags(terms, config) {
    const query = [...terms.keys()].filter(word => model.idf.has(word)).sort()
      .map(word => [word, Math.sqrt(terms.get(word)) * model.idf.get(word)]);
    if (query.length < config.minimumDistinctTerms) return [];
    const norm = Math.sqrt(query.reduce((sum, [, weight]) => sum + weight * weight, 0));
    const candidates = model.centroids.flatMap(({ label, vector }, index) => {
      let dot = 0;
      let matches = 0;
      for (const [word, weight] of query) {
        if (!vector.has(word)) continue;
        dot += weight * vector.get(word);
        matches += 1;
      }
      return matches >= config.minimumDistinctTerms ? [{ label, index, dot }] : [];
    }).sort((a, b) => b.dot - a.dot || a.index - b.index);
    if (!candidates.length) return [];
    const threshold = Math.max(norm * config.minimumSimilarity, candidates[0].dot * config.relativeSimilarity);
    return candidates.filter(candidate => candidate.dot >= threshold).slice(0, config.maximumTags)
      .map(candidate => candidate.label);
  }

  function projectWeights(terms) {
    return [...terms.keys()].sort().map(word => [word, Math.sqrt(terms.get(word))]);
  }

  function projectVectors(projects) {
    const config = settings();
    model ??= train(config);
    return projects.flatMap(({ id, name, description }, index) => {
      const { terms } = countTerms(name + " " + description, model.stopWords, config);
      const weights = projectWeights(terms);
      const norm = Math.sqrt([...terms.values()].reduce((sum, count) => sum + count, 0));
      return norm ? [{ id, index, norm, vector: new Map(weights) }] : [];
    });
  }

  function projectSimilarity(weights, norm, project) {
    let dot = 0;
    let matches = 0;
    for (const [word, weight] of weights) {
      if (!project.vector.has(word)) continue;
      dot += weight * project.vector.get(word);
      matches += 1;
    }
    return { matches, score: norm ? Math.min(1, dot / (norm * project.norm)) : 0 };
  }

  function scoreProjects(terms, projects) {
    if (!terms.size || !projects.length) return [];
    const weights = projectWeights(terms);
    const norm = Math.sqrt([...terms.values()].reduce((sum, count) => sum + count, 0));
    const candidates = projects.flatMap(project => {
      const { matches, score } = projectSimilarity(weights, norm, project);
      const { id, index, vector } = project;
      return matches >= Math.min(2, vector.size) && score >= .20 ? [{ id, index, score }] : [];
    }).sort((first, second) => second.score - first.score || first.index - second.index);
    const best = candidates[0]?.score ?? 0;
    return candidates.filter(candidate => candidate.score >= best * .65).slice(0, 3).map(candidate => candidate.id);
  }

  function evaluate(text, projects = []) {
    const config = settings();
    model ??= train(config);
    const { terms, inputTokens } = countTerms(text, model.stopWords, config);
    return { inputTokens, tags: scoreTags(terms, config), projectIDs: scoreProjects(terms, projects) };
  }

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

  function withEvidenceDecision(data, project, record, action) {
    const overrides = { ...data.projectEvidenceOverrides };
    const id = canonicalID(project.id);
    const decisions = { ...ownValue(overrides, id) };
    const key = conversationKey(record);
    if (action === "automatic") delete decisions[key];
    else decisions[key] = action === "include";
    if (Object.keys(decisions).length) overrides[id] = decisions;
    else delete overrides[id];
    return { ...data, projectEvidenceOverrides: overrides };
  }

  const folded = text => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
  const titleFor = record => record.relativePath.split(/[\\/]/).filter(Boolean).at(-1)?.trim() ||
    record.sourceName.trim() || "Saved conversation";

  function excerpt(text, limit) {
    let end = 0;
    let count = 0;
    for (const character of text) {
      if (count === limit) return text.slice(0, end) + "…";
      end += character.length;
      count += 1;
    }
    return text;
  }

  function conversationPreview(text) {
    const limit = 280;
    let preview = "";
    let count = 0;
    let space = false;
    for (const character of text) {
      if (/\s/u.test(character)) {
        space = count > 0;
        continue;
      }
      if (space && count < limit) {
        preview += " ";
        count += 1;
      }
      if (count === limit) return preview + "…";
      preview += character;
      count += 1;
      space = false;
    }
    return preview;
  }

  function projectEvidence(data, project, page, mode, query, recordProjects = data.recordProjects, { explain = true } = {}) {
    const size = 12;
    const id = canonicalID(project.id);
    const decisions = ownValue(data.projectEvidenceOverrides, id);
    const search = folded(query.trim().slice(0, 120));
    const conversations = indexedConversations(data.records);
    let totalMatches = 0;
    const found = [];
    for (const conversation of conversations.values()) {
      const { key, records } = conversation;
      const decision = ownValue(decisions, key);
      const modelMatch = records.find(record => inferredIDs(recordProjects, record)
        .some(projectID => canonicalID(projectID) === id));
      const matched = decision === true || (decision !== false && Boolean(modelMatch));
      if (matched) totalMatches += 1;
      if (mode === "matched" && !matched) continue;
      const first = records[0];
      if (search && !folded(titleFor(first)).includes(search) && !folded(first.sourceName).includes(search) &&
          !records.some(record => folded(record.text).includes(search))) continue;
      found.push({ ...conversation, decision, modelMatch, matched });
    }
    const totalPages = Math.max(1, Math.ceil(found.length / size));
    page = Math.min(page, totalPages - 1);
    const [vector] = explain ? projectVectors([project]) : [];
    const rows = found.slice(page * size, (page + 1) * size).map(({ index, records, decision, modelMatch, matched }) => {
      const sample = (decision == null && modelMatch) || records.find(record => record.role.toLowerCase() === "user") || records[0];
      const row = {
        recordIndex: index, title: excerpt(titleFor(records[0]), 96), source: excerpt(records[0].sourceName.trim(), 96),
        preview: conversationPreview(sample.text),
        messageCount: records.length, matched, reasons: [],
        origin: decision === true ? "included" : decision === false ? "excluded" : modelMatch ? "inferred" : "unmatched",
      };
      if (row.origin === "inferred" && vector) {
        const { terms } = countTerms(modelMatch.text, model.stopWords, settings());
        const weights = projectWeights(terms);
        const norm = Math.sqrt([...terms.values()].reduce((sum, count) => sum + count, 0));
        row.reasons = weights.filter(([word]) => vector.vector.has(word))
          .sort(([first, a], [second, b]) => b * vector.vector.get(second) - a * vector.vector.get(first))
          .slice(0, 6).map(([word]) => excerpt(word, 48));
        if (norm && row.reasons.length) row.score = projectSimilarity(weights, norm, vector).score;
      }
      return row;
    });
    return {
      name: project.name, description: project.description, totalMatches, totalConversations: conversations.size,
      filteredCount: found.length, page, totalPages, rows,
    };
  }

  const pageSize = 240;
  function snapshot(records, tags, page, isTagging, projects = [], recordProjects = {}, overrides) {
    const projectLabels = new Map(projects.map(project => [project.id, "Project: " + project.name]));
    const names = [...new Set([...settings().classes.map(item => item.label), ...projectLabels.values()])];
    const counts = new Map(names.map(name => [name, 0]));
    const projectNames = new Set(projectLabels.values());
    const membership = projectMembership(records, projects, recordProjects, overrides);
    function tagsForRecord(record) {
      const values = Object.hasOwn(tags, record.id) ? tags[record.id] : null;
      const projects = membership.get(conversationKey(record)) ?? [];
      return [...new Set([
        ...(Array.isArray(values) ? values.filter(tag => counts.has(tag)) : []),
        ...Array.from(projects, id => projectLabels.get(id)),
      ])];
    }
    let taggedRecords = 0;
    for (const record of records) {
      const values = tagsForRecord(record);
      if (values.length) taggedRecords += 1;
      for (const tag of values) counts.set(tag, counts.get(tag) + 1);
    }
    const start = page * pageSize;
    const end = Math.min(start + pageSize, records.length);
    return {
      totalRecords: records.length,
      taggedRecords,
      pageStart: end ? start + 1 : 0,
      pageEnd: end,
      isTagging,
      labels: names.filter(name => counts.get(name) || projectNames.has(name)).map(name => ({ name, count: counts.get(name) })),
      records: records.slice(start, end).map(record => ({
        text: record.text.slice(0, 560),
        source: record.sourceName.slice(0, 120),
        role: record.role.slice(0, 32),
        tags: tagsForRecord(record),
      })),
    };
  }

  function conversation(records, selected, page) {
    const messagesPerPage = 30;
    const bytesPerPage = 256 * 1024;
    const title = titleFor(selected);
    const thread = indexedConversations(records).get(conversationKey(selected))?.records ?? [];
    const starts = [];
    let selectedPage = 0;
    let selectedPosition = -1;
    let pageBytes = 0;
    for (const [index, record] of thread.entries()) {
      const { text } = record;
      const bytes = text.length > bytesPerPage
        ? bytesPerPage + 1
        : Math.min(bytesPerPage + 1, encode.encode(text).length);
      if (index === 0 || index - starts.at(-1) === messagesPerPage || pageBytes + bytes > bytesPerPage) {
        starts.push(index);
        pageBytes = 0;
      }
      pageBytes += bytes;
      if (record.id === selected.id) {
        selectedPage = starts.length - 1;
        selectedPosition = index - starts.at(-1);
      }
    }
    page ??= selectedPage;
    const totalPages = starts.length;
    const result = { title, page, totalPages, totalMessages: thread.length, messages: [],
      selectedIndex: page === selectedPage ? selectedPosition : -1 };
    if (page < 0 || page >= totalPages) return { ...result, error: "This conversation page is unavailable." };
    result.messages = thread.slice(starts[page], starts[page + 1]).map(({ role, text }) => ({ role, text }));
    return result;
  }

  return {
    tagsFor: text => evaluate(text).tags, evaluate, projectVectors, projectList, snapshot, conversation, pageSize,
    conversationKey, projectMembership, projectEvidence, withEvidenceDecision,
    instruction: () => settings().instruction,
  };
})();
