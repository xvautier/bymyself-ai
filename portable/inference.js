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

  function scoreProjects(terms, projects) {
    if (!terms.size || !projects.length) return [];
    const weights = projectWeights(terms);
    const norm = Math.sqrt([...terms.values()].reduce((sum, count) => sum + count, 0));
    const candidates = projects.flatMap(({ id, index, vector, norm: projectNorm }) => {
      let dot = 0;
      let matches = 0;
      for (const [word, weight] of weights) {
        if (!vector.has(word)) continue;
        dot += weight * vector.get(word);
        matches += 1;
      }
      const score = dot / (norm * projectNorm);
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

  const pageSize = 240;
  function snapshot(records, tags, page, isTagging, projects = [], recordProjects = {}) {
    const projectLabels = new Map(projects.map(project => [project.id, "Project: " + project.name]));
    const names = [...new Set([...settings().classes.map(item => item.label), ...projectLabels.values()])];
    const counts = new Map(names.map(name => [name, 0]));
    function tagsForRecord(record) {
      const values = Object.hasOwn(tags, record.id) ? tags[record.id] : null;
      const assignments = Object.hasOwn(recordProjects, record.id) ? recordProjects[record.id] : null;
      return [...new Set([
        ...(Array.isArray(values) ? values.filter(tag => counts.has(tag)) : []),
        ...(Array.isArray(assignments) ? assignments.map(id => projectLabels.get(id)).filter(Boolean) : []),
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
      labels: names.filter(name => counts.get(name)).map(name => ({ name, count: counts.get(name) })),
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
    const title = selected.relativePath.split(/[\\/]/).at(-1) || selected.sourceName;
    const messages = [];
    let totalMessages = 0;
    let currentPage = 0;
    let pageMessages = 0;
    let pageBytes = 0;
    for (const record of records) {
      if (record.sourceID !== selected.sourceID || record.relativePath !== selected.relativePath) continue;
      const { role, text } = record;
      const bytes = text.length > bytesPerPage
        ? bytesPerPage + 1
        : Math.min(bytesPerPage + 1, encode.encode(text).length);
      if (pageMessages === messagesPerPage || (pageMessages > 0 && pageBytes + bytes > bytesPerPage)) {
        currentPage += 1;
        pageMessages = 0;
        pageBytes = 0;
      }
      if (currentPage === page) messages.push({ role, text });
      pageMessages += 1;
      pageBytes += bytes;
      totalMessages += 1;
    }
    const totalPages = totalMessages ? currentPage + 1 : 0;
    const result = { title, page, totalPages, totalMessages, messages };
    return page < totalPages ? result : { ...result, error: "This conversation page is unavailable." };
  }

  return {
    tagsFor: text => evaluate(text).tags, evaluate, projectVectors, projectList, snapshot, conversation, pageSize,
    instruction: () => settings().instruction,
    mapDocument: () => vaultCore.decode.decode(vaultCore.fromBase64("{{MAP_DOCUMENT}}")),
  };
})();
