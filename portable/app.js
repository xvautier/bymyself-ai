(() => {
  const byId = id => document.getElementById(id);
  const panel = byId("authenticate");
  if (location.protocol !== "file:" || !globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) {
    byId("unsupported").hidden = false;
    return;
  }
  panel.hidden = false;

  const reader = vaultCore.decode.decode(vaultCore.fromBase64("{{READER}}"));
  const aiHistories = globalThis.bymyselfAIHistories;
  const aiForm = byId("ai-histories");
  const sourceInputs = aiHistories ? Array.from(aiForm.querySelectorAll("input")) : [];
  aiForm.hidden = !aiHistories;
  const perPage = 30;
  const sharePerPage = 8;
  const shareDownloads = new Set();
  let shareReaderAttempt = 0;
  let session = null;
  let lockedDraft = null;
  let busy = false;
  let generation = 0;
  let filtered = [];
  let view = "list";
  let currentPage = 0;
  let currentPosition = 0;
  let sharingDraft = null;
  let inferenceRun = null;
  let mapPage = 0;
  let mapPresentation = 0;
  let mapFullscreen = false;
  let workspaceTab = "dataset";
  let editingProject = null;
  let inferenceLogPage = 0;
  let heldInferenceEvents = [];
  let availableHistories = {};
  let checkingHistories = false;
  const projectMembershipCache = new WeakMap();
  const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

  function status(message, error = false, gate = false) {
    const node = byId(gate ? "gate-status" : "status");
    node.textContent = message;
    node.classList.toggle("problem", error);
  }

  function setBusy(next) {
    busy = next;
    for (const id of ["authenticate-button", "save", "import", "prepare-share", "project-save"]) byId(id).disabled = busy;
    renderAISources();
    refreshInferenceControls();
  }

  function refreshInferenceControls() {
    const enabled = session?.data.localInferenceEnabled === true;
    byId("inference-state").textContent = enabled ? "Local inference is on." : "Local inference is off.";
    byId("enable-inference").hidden = enabled;
    for (const id of ["tag-new-records", "open-inference-map", "disable-inference"]) byId(id).hidden = !enabled;
    for (const id of ["enable-inference", "tag-new-records", "disable-inference"]) byId(id).disabled = busy;
    const pause = byId("pause-inference");
    pause.hidden = !inferenceRun || inferenceRun.saving;
    pause.disabled = inferenceRun?.canceled === true;
    pause.textContent = inferenceRun?.paused ? "Resume Tagging" : "Pause Tagging";
    byId("cancel-inference").hidden = !inferenceRun;
    byId("cancel-inference").disabled = inferenceRun?.canceled === true;
  }

  function showWorkspaceTab(selected) {
    workspaceTab = selected;
    const panels = {
      dataset: "dataset-panel", projects: "projects-panel",
      "local-inference": "inference-panel", "inference-log": "inference-log-panel",
    };
    for (const [tab, panelID] of Object.entries(panels)) {
      byId(panelID).hidden = tab !== selected;
      byId(tab + "-tab").setAttribute("aria-pressed", tab === selected);
    }
    if (selected === "local-inference") byId("inference-instruction").textContent = localInference.instruction();
    if (selected === "projects") renderProjects();
    if (selected === "inference-log") renderInferenceLog();
    refreshInferenceControls();
  }

  function savedInferenceEvents(data) {
    return Array.isArray(data?.inferenceEvents) ? data.inferenceEvents : [];
  }

  function renderInferenceLog() {
    const data = session?.data;
    const events = [...savedInferenceEvents(data), ...heldInferenceEvents, ...(inferenceRun?.events ?? [])];
    const totalTokens = events.reduce((sum, event) => sum + (Number.isSafeInteger(event?.inputTokens) ? event.inputTokens : 0), 0);
    byId("inference-log-count").textContent = events.length.toLocaleString();
    byId("inference-log-tokens").textContent = totalTokens.toLocaleString();
    const pages = Math.max(1, Math.ceil(events.length / perPage));
    inferenceLogPage = Math.min(inferenceLogPage, pages - 1);
    byId("inference-log-paging").hidden = pages <= 1;
    byId("inference-log-previous").disabled = inferenceLogPage === 0;
    byId("inference-log-next").disabled = inferenceLogPage >= pages - 1;
    byId("inference-log-page").textContent = (inferenceLogPage + 1) + " of " + pages;
    const records = new Map((data?.records ?? []).map(record => [record.id, record]));
    const end = events.length - inferenceLogPage * perPage;
    const rows = events.slice(Math.max(0, end - perPage), end).reverse().map(event => {
      const item = document.createElement("li");
      const record = records.get(event?.recordID);
      const recordButton = document.createElement("button");
      recordButton.type = "button";
      recordButton.disabled = !record;
      recordButton.textContent = record ? record.relativePath || "Saved record" : "Removed record";
      if (record) {
        recordButton.addEventListener("click", () => {
          showWorkspaceTab("dataset");
          showRecord(record);
        });
      }
      const metadata = document.createElement("p");
      metadata.className = "hint";
      const count = Number.isSafeInteger(event?.inputTokens) ? event.inputTokens : 0;
      const date = new Date(event?.timestamp);
      metadata.textContent = count.toLocaleString() + " input tokens" +
        (Number.isFinite(date.getTime()) ? " · " + timeFormat.format(date) : "");
      const results = document.createElement("p");
      const labels = [
        ...(Array.isArray(event?.tags) ? event.tags : []),
        ...(Array.isArray(event?.projectNames) ? event.projectNames.map(name => "Project: " + name) : []),
      ];
      results.textContent = labels.length ? labels.join(" · ") : "No matching tags or projects";
      item.append(recordButton, metadata, results);
      return item;
    });
    byId("inference-log-entries").replaceChildren(...rows);
  }

  function resetProjectForm() {
    editingProject = null;
    byId("project-name").value = "";
    byId("project-description").value = "";
    byId("project-save").textContent = "Create Project";
    byId("project-cancel").hidden = true;
  }

  function renderProjects() {
    const data = session?.data;
    const projects = localInference.projectList(data);
    const counts = new Map();
    for (const ids of projectMembership(data).values()) {
      for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const cards = projects.map(project => {
      const item = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = project.name;
      const description = document.createElement("p");
      description.textContent = project.description;
      const count = document.createElement("p");
      count.className = "hint";
      const matches = counts.get(project.id) ?? 0;
      count.textContent = matches.toLocaleString() + (matches === 1 ? " matched conversation" : " matched conversations");
      const edit = document.createElement("button");
      edit.type = "button";
      edit.textContent = "Edit";
      edit.disabled = busy;
      edit.addEventListener("click", () => {
        editingProject = project.id;
        byId("project-name").value = project.name;
        byId("project-description").value = project.description;
        byId("project-save").textContent = "Save Project";
        byId("project-cancel").hidden = false;
        byId("project-name").focus();
      });
      item.append(title, description, count, edit);
      return item;
    });
    byId("projects-list").replaceChildren(...cards);
  }

  async function saveProject(event) {
    event.preventDefault();
    if (!session || busy) return;
    const name = byId("project-name").value.trim();
    const description = byId("project-description").value.trim();
    if (!name || !description || name.length > 55 || description.length > 500) {
      status("Enter a project name and a short description.", true);
      return;
    }
    const active = generation;
    const { data, key, salt } = session;
    const projects = localInference.projectList(data);
    if (projects.some(project => project.id !== editingProject && project.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      status("Choose a different project name.", true);
      return;
    }
    const id = editingProject ?? crypto.randomUUID();
    const project = { id, name, description };
    const updated = projects.some(project => project.id === id)
      ? projects.map(existing => existing.id === id ? project : existing) : [...projects, project];
    setBusy(true);
    try {
      const next = { ...data, projects: updated, recordProjects: {} };
      const encrypted = await vaultCore.sealVault(next, key, salt, reader);
      if (active !== generation) return;
      session = { ...session, data: next, encrypted };
      resetProjectForm();
      status("Project saved. Open Local Inference to match records, and save the encrypted vault to keep the changes.");
    } catch (error) {
      if (active === generation) status(error.message, true);
    } finally {
      if (active === generation) {
        setBusy(false);
        renderProjects();
      }
    }
  }

  function projectMembership(data) {
    if (!data) return new Map();
    if (!projectMembershipCache.has(data)) {
      projectMembershipCache.set(data, localInference.projectMembership(data.records,
        localInference.projectList(data), data.recordProjects, data.projectEvidenceOverrides));
    }
    return projectMembershipCache.get(data);
  }

  function projectNamesForRecord(record, names = new Map(localInference.projectList(session?.data)
    .map(project => [project.id, project.name]))) {
    const projects = projectMembership(session?.data).get(localInference.conversationKey(record)) ?? [];
    return Array.from(projects, id => names.get(id)).filter(Boolean);
  }

  function renderInferenceMap() {
    const dialog = byId("inference-dialog");
    if (!session || !dialog.open) return;
    const {records, recordTags} = session.data;
    const lastPage = Math.max(0, Math.ceil(records.length / localInference.pageSize) - 1);
    mapPage = Math.min(mapPage, lastPage);
    byId("inference-map-previous").disabled = mapPage === 0;
    byId("inference-map-next").disabled = mapPage === lastPage;
    const run = inferenceRun?.canceled ? null : inferenceRun;
    const snapshot = localInference.snapshot(records, run?.tags ?? recordTags ?? {}, mapPage, run !== null,
      localInference.projectList(session.data), run?.recordProjects ?? session.data.recordProjects ?? {},
      session.data.projectEvidenceOverrides);
    snapshot.isPaused = run?.paused === true;
    snapshot.canEditProjectEvidence = !busy;
    byId("inference-map-frame").contentWindow?.postMessage({ type: "bymyself-inference-map", snapshot }, "*");
  }

  function openMapConversation(target, request) {
    const { requestID, recordIndex, pageStart, page } = request;
    const start = mapPage * localInference.pageSize;
    if (!Number.isSafeInteger(recordIndex) || recordIndex < 0 || recordIndex >= localInference.pageSize ||
        pageStart !== start + 1) return;
    sendMapConversation(target, requestID, start + recordIndex, page);
  }

  function sendMapConversation(target, requestID, recordIndex, page) {
    const { records } = session.data;
    const record = records[recordIndex];
    if (!record) return;
    const conversation = localInference.conversation(records, record, page);
    target.postMessage({
      type: "bymyself-inference-conversation",
      conversation: { requestID, ...conversation },
    }, "*");
  }

  function replyMapProject(target, request, project, error) {
    const { requestID, name, page, mode, query } = request;
    const run = inferenceRun?.canceled ? null : inferenceRun;
    const evidence = project ? localInference.projectEvidence(session.data, project, page, mode, query,
      run?.recordProjects ?? session.data.recordProjects) : { name };
    target.postMessage({
      type: "bymyself-inference-project",
      project: { ...evidence, requestID, canEdit: !busy, error },
    }, "*");
  }

  async function editMapEvidence(target, request, project) {
    if (busy) {
      replyMapProject(target, request, project, "Finish or stop local tagging before changing evidence.");
      return;
    }
    const { recordIndex, action } = request;
    const { data, key, salt } = session;
    const record = data.records[recordIndex];
    if (!record || !["include", "exclude", "automatic"].includes(action)) return;

    const active = generation;
    const presentation = mapPresentation;
    setBusy(true);
    let error;
    try {
      const next = localInference.withEvidenceDecision(data, project, record, action);
      const encrypted = await vaultCore.sealVault(next, key, salt, reader);
      if (active !== generation) return;
      session = { ...session, data: next, encrypted };
      status("Project evidence updated. Save the encrypted vault to keep the change.");
    } catch {
      error = "The evidence change could not be saved. Try again.";
    } finally {
      if (active === generation) {
        setBusy(false);
        if (!error) {
          renderLibrary();
          renderProjects();
        }
        renderInferenceMap();
        if (byId("inference-dialog").open && presentation === mapPresentation) {
          replyMapProject(target, request, project, error);
        }
      }
    }
  }

  function handleMapMessage(event) {
    const target = byId("inference-map-frame").contentWindow;
    if (!session || !byId("inference-dialog").open || !target || event.source !== target) return;
    const request = event.data;
    const { type, requestID, page, name, recordIndex, mode, query } = request ?? {};
    if (typeof requestID !== "string" || !requestID.length || requestID.length > 128 ||
        !Number.isSafeInteger(page) || page < 0) return;
    if (type === "bymyself-inference-conversation-request") return openMapConversation(target, request);
    const isEdit = type === "bymyself-inference-project-edit";
    const isReader = type === "bymyself-inference-project-conversation-request";
    if (!isEdit && !isReader && type !== "bymyself-inference-project-request") return;
    if (typeof name !== "string" || !name.length || name.length > 55) return;
    if ((isEdit || isReader) && (!Number.isSafeInteger(recordIndex) || recordIndex < 0)) return;
    const project = localInference.projectList(session.data).find(project => project.name === name);
    if (isReader) return project && sendMapConversation(target, requestID, recordIndex, page);
    if ((mode !== "matched" && mode !== "all") || typeof query !== "string" || query.length > 120) return;
    if (!project) return replyMapProject(target, request, null, "This project is unavailable.");
    if (isEdit) return editMapEvidence(target, request, project);
    replyMapProject(target, request, project);
  }

  function openInferenceMap() {
    const dialog = byId("inference-dialog");
    if (!session || dialog.open) return;
    const active = generation;
    const presentation = ++mapPresentation;
    const request = document.fullscreenElement ? undefined : document.documentElement.requestFullscreen?.();
    mapPage = 0;
    byId("inference-progress").textContent = "";
    byId("inference-map-frame").srcdoc = localInference.mapDocument();
    dialog.showModal();
    request?.then(() => {
      if (active === generation && presentation === mapPresentation && dialog.open) mapFullscreen = true;
      else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }).catch(() => {});
    renderInferenceMap();
  }

  function clearInferenceMap() {
    mapPresentation += 1;
    byId("inference-map-frame").removeAttribute("srcdoc");
    byId("inference-progress").textContent = "";
    if (mapFullscreen && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    mapFullscreen = false;
  }

  function wakeInference(run) {
    const resume = run.resume;
    run.resume = null;
    resume?.();
  }

  function cancelLocalInference() {
    if (!inferenceRun || inferenceRun.canceled) return;
    inferenceRun.canceled = true;
    wakeInference(inferenceRun);
    byId("inference-progress").textContent = "Stopping tagging…";
    refreshInferenceControls();
    renderInferenceMap();
  }

  function reportInference(run) {
    const message = run.paused ? "Tagging paused. " : "";
    byId("inference-progress").textContent = message + "Checked " + run.completed + " of " + run.total +
      " records · " + run.inputTokens.toLocaleString() + " input tokens";
  }

  function toggleInferencePause() {
    const run = inferenceRun;
    if (!run || run.canceled || run.saving) return;
    run.paused = !run.paused;
    if (!run.paused) wakeInference(run);
    reportInference(run);
    refreshInferenceControls();
    renderInferenceMap();
  }

  async function runLocalInference() {
    if (!session || busy) return;
    const active = generation;
    const { data, key, salt } = session;
    const tags = Object.create(null);
    const recordProjects = Object.create(null);
    const projects = localInference.projectList(data);
    const run = {
      tags, recordProjects, events: [], inputTokens: 0,
      paused: false, canceled: false, saving: false, resume: null, completed: 0, total: 0,
    };
    inferenceRun = run;
    setBusy(true);
    try {
      const previous = data.recordTags ?? {};
      const previousProjects = data.recordProjects ?? {};
      const projectNames = new Map(projects.map(project => [project.id, project.name]));
      const vectors = localInference.projectVectors(projects);
      const pending = [];
      for (const record of data.records) {
        const hasTags = Object.hasOwn(previous, record.id) && Array.isArray(previous[record.id]);
        const hasProjects = Object.hasOwn(previousProjects, record.id) && Array.isArray(previousProjects[record.id]);
        if (hasTags) tags[record.id] = previous[record.id];
        if (hasProjects) recordProjects[record.id] = previousProjects[record.id];
        if (!hasTags || (projects.length && !hasProjects)) pending.push(record);
      }
      run.total = pending.length;
      openInferenceMap();
      reportInference(run);
      let nextMapUpdate = 0;
      while (run.completed < run.total) {
        await new Promise(resolve => setTimeout(resolve, 0));
        while (run.paused && !run.canceled) {
          await new Promise(resolve => { run.resume = resolve; });
        }
        if (active !== generation || run.canceled) return;
        const end = Math.min(run.completed + 24, run.total);
        while (run.completed < end) {
          const record = pending[run.completed];
          const evaluation = localInference.evaluate(record.text, vectors);
          tags[record.id] = evaluation.tags;
          recordProjects[record.id] = evaluation.projectIDs;
          run.inputTokens += evaluation.inputTokens;
          run.events.push({
            id: crypto.randomUUID(), recordID: record.id, timestamp: Date.now(), inputTokens: evaluation.inputTokens,
            tags: evaluation.tags, projectNames: evaluation.projectIDs.map(id => projectNames.get(id)).filter(Boolean),
          });
          run.completed += 1;
        }
        const now = Date.now();
        if (now >= nextMapUpdate || run.completed === run.total) {
          reportInference(run);
          renderInferenceMap();
          nextMapUpdate = now + 120;
        }
      }
      if (active !== generation || run.canceled) return;
      run.saving = true;
      byId("inference-progress").textContent = "Encrypting tags and inference history…";
      refreshInferenceControls();
      const next = {
        ...data, localInferenceEnabled: true, recordTags: tags, recordProjects,
        inferenceEvents: [...savedInferenceEvents(data), ...heldInferenceEvents, ...run.events],
      };
      const encrypted = await vaultCore.sealVault(next, key, salt, reader);
      if (active !== generation || run.canceled) return;
      session = { ...session, data: next, encrypted };
      heldInferenceEvents = [];
      run.events = [];
      renderLibrary();
      byId("inference-progress").textContent = "Tags ready. Save the encrypted vault to keep them.";
      status("Tags ready. Save the encrypted vault to keep them.");
    } catch (error) {
      if (active === generation) {
        status("Local tagging could not finish. " + error.message, true);
        byId("inference-progress").textContent = "Local tagging could not finish.";
      }
    } finally {
      if (active === generation && run.events.length) {
        try {
          const next = { ...data, inferenceEvents: [...savedInferenceEvents(data), ...heldInferenceEvents, ...run.events] };
          const encrypted = await vaultCore.sealVault(next, key, salt, reader);
          if (active === generation) {
            session = { ...session, data: next, encrypted };
            heldInferenceEvents = [];
            run.events = [];
          }
        } catch {
          if (active === generation) {
            heldInferenceEvents.push(...run.events);
            run.events = [];
            status("The latest inference history is available for this session. The vault could not be updated.", true);
          }
        }
      }
      if (active === generation) {
        if (run.canceled && !heldInferenceEvents.length) {
          byId("inference-progress").textContent = "Tagging stopped.";
          status("Tagging stopped. Save the encrypted vault to keep its inference history.");
        }
        inferenceRun = null;
        setBusy(false);
        renderInferenceMap();
        if (workspaceTab === "inference-log") renderInferenceLog();
      }
    }
  }

  async function disableLocalInference() {
    if (!session || busy) return;
    const active = generation;
    const { data, key, salt } = session;
    const next = { ...data, localInferenceEnabled: false };
    setBusy(true);
    try {
      const encrypted = await vaultCore.sealVault(next, key, salt, reader);
      if (active !== generation) return;
      session = { ...session, data: next, encrypted };
      status("Local inference is off. Save the encrypted vault to keep this setting.");
    } catch (error) {
      if (active === generation) status(error.message, true);
    } finally {
      if (active === generation) setBusy(false);
    }
  }

  function updateGate() {
    const mode = byId("action").value;
    byId("open-fields").hidden = mode !== "open";
    byId("vault-file").required = mode === "open";
    byId("confirm-fields").hidden = mode !== "create";
    byId("confirm").required = mode === "create";
    byId("authenticate-button").textContent = mode === "create" ? "Create vault" : "Unlock vault";
  }

  function renderList() {
    const pages = Math.max(1, Math.ceil(filtered.length / perPage));
    currentPage = Math.min(currentPage, pages - 1);
    const visible = filtered.slice(currentPage * perPage, (currentPage + 1) * perPage);
    const buttons = visible.map(record => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = record.role + " · " + record.relativePath + " · " + record.text.slice(0, 140);
      button.addEventListener("click", () => showRecord(record));
      const item = document.createElement("li");
      item.append(button);
      return item;
    });
    byId("results").replaceChildren(...buttons);
    byId("paging").hidden = pages < 2;
    byId("previous").disabled = currentPage === 0;
    byId("next").disabled = currentPage === pages - 1;
    byId("page").textContent = String(currentPage + 1) + " of " + pages;
    showRecord(null);
  }

  function renderSpatial(focusCard = false) {
    const deck = byId("spatial-deck");
    currentPosition = Math.max(0, Math.min(currentPosition, filtered.length - 1));
    const cards = [];
    let front;
    for (let index = Math.max(0, currentPosition - 2); index <= Math.min(filtered.length - 1, currentPosition + 2); index += 1) {
      const record = filtered[index];
      const card = document.createElement("button");
      card.type = "button";
      card.className = "spatial-card";
      card.dataset.offset = index - currentPosition;
      const label = document.createElement("span");
      label.className = "spatial-card-role";
      label.textContent = record.role;
      const name = document.createElement("strong");
      name.textContent = record.relativePath;
      const snippet = document.createElement("span");
      snippet.className = "spatial-card-snippet";
      snippet.textContent = record.text.slice(0, 160);
      card.append(label, name, snippet);
      if (index === currentPosition) {
        front = card;
        card.setAttribute("aria-current", "true");
        card.addEventListener("click", () => showRecord(filtered[index]));
      } else {
        card.addEventListener("click", () => navigateSpatial(index, true));
      }
      cards.push(card);
    }
    deck.replaceChildren(...cards);
    byId("spatial-position").textContent = cards.length ? (currentPosition + 1).toLocaleString() + " of " + filtered.length.toLocaleString() : "";
    byId("spatial-previous").disabled = currentPosition === 0;
    byId("spatial-next").disabled = currentPosition >= filtered.length - 1;
    const range = byId("spatial-jump");
    range.max = Math.max(1, filtered.length);
    range.value = currentPosition + 1;
    range.disabled = filtered.length < 2;
    if (cards.length) range.setAttribute("aria-valuetext", byId("spatial-position").textContent);
    else range.removeAttribute("aria-valuetext");
    showRecord(null);
    if (focusCard && front) front.focus({ preventScroll: true });
  }

  function updateView(next) {
    view = next;
    const spatial = view === "spatial";
    byId("list-mode").setAttribute("aria-pressed", !spatial);
    byId("spatial-mode").setAttribute("aria-pressed", spatial);
    byId("list-view").hidden = spatial;
    byId("spatial-view").hidden = !spatial || !filtered.length;
  }

  function renderLibrary() {
    if (!session) return;
    const query = byId("search").value.trim().toLocaleLowerCase();
    const records = session.data.records;
    const projects = new Map(localInference.projectList(session.data).map(project => [project.id, project.name]));
    filtered = query ? records.filter(record => [record.text, record.role, record.relativePath,
      ...tagsForRecord(record), ...projectNamesForRecord(record, projects)]
      .some(value => value.toLocaleLowerCase().includes(query))) : records;
    byId("summary").textContent = records.length.toLocaleString() + (records.length === 1 ? " interaction" : " interactions");
    byId("empty").textContent = filtered.length ? "" : query ? "No matching interactions." : "No transcripts imported yet.";
    updateView(view);
    if (view === "spatial") renderSpatial();
    else renderList();
  }

  function changeView(next) {
    if (!session || next === view) return;
    if (next === "spatial") {
      currentPosition = currentPage * perPage;
      byId("results").replaceChildren();
      updateView(next);
      renderSpatial();
    } else {
      currentPage = Math.floor(currentPosition / perPage);
      byId("spatial-deck").replaceChildren();
      updateView(next);
      renderList();
    }
  }

  function navigateSpatial(index, focusCard = false) {
    if (!session || view !== "spatial" || index < 0 || index >= filtered.length) return;
    currentPosition = index;
    renderSpatial(focusCard);
  }

  function showRecord(record) {
    byId("detail").hidden = !record;
    byId("detail-title").textContent = record ? record.role + " · " + record.relativePath : "";
    byId("detail-text").textContent = record?.text ?? "";
    const tags = record ? tagsForRecord(record) : [];
    byId("detail-tags").hidden = !tags.length;
    byId("detail-tags").textContent = tags.join(" · ");
    const projects = record ? projectNamesForRecord(record) : [];
    byId("detail-projects").hidden = !projects.length;
    byId("detail-projects").textContent = projects.map(name => "Project: " + name).join(" · ");
    if (record) byId("detail-title").focus();
  }

  function tagsForRecord(record) {
    const tags = session?.data.recordTags;
    return tags && Object.hasOwn(tags, record.id) && Array.isArray(tags[record.id])
      ? tags[record.id].filter(tag => typeof tag === "string")
      : [];
  }

  function clearGate() {
    byId("vault-file").value = "";
    byId("passphrase").value = "";
    byId("confirm").value = "";
  }

  function refreshShareSave() {
    const preview = sharingDraft?.preview;
    const ready = Boolean(preview && (!preview.entries.length || preview.mapVerified));
    byId("share-reviewed").disabled = !ready;
    const approved = ready && byId("share-reviewed").checked && !sharingDraft.saving;
    byId("share-save-package").disabled = !approved;
    byId("share-password").disabled = byId("share-confirm").disabled = Boolean(sharingDraft?.saving);
    for (const id of ["share-save-listing", "share-save-data"]) {
      byId(id).disabled = !approved || !byId("share-plaintext").checked;
    }
  }

  function invalidateShareReview() {
    if (sharingDraft) sharingDraft.preview = null;
    byId("share-reviewed").checked = false;
    byId("share-plaintext").checked = false;
    byId("share-exact").textContent = "";
    byId("share-map-step").hidden = true;
    byId("share-map-copy").value = "";
    byId("share-status").textContent = "";
    refreshShareSave();
  }

  function updateShareMode() {
    const mode = byId("share-mode").value;
    byId("share-question-fields").hidden = mode !== "question";
    byId("share-price-fields").hidden = mode !== "subscription";
    invalidateShareReview();
  }

  function clearSharingDraft() {
    if (!sharingDraft) return;
    sharingDraft = null;
    byId("share-map-history").textContent = "";
    byId("share-advanced").open = false;
    byId("share-saved-maps").open = false;
    byId("share-alias-options").hidden = true;
    byId("share-form").reset();
    byId("share-choices").replaceChildren();
    byId("share-editors").replaceChildren();
    byId("share-page").textContent = "";
    byId("share-paging").hidden = true;
    byId("share-empty").hidden = false;
    updateShareMode();
  }

  function renderShareEditors() {
    const editors = Array.from(sharingDraft.records, ([id, record], index) => {
      const form = document.createElement("div");
      const heading = document.createElement("div");
      heading.className = "share-edit-label";
      const label = document.createElement("label");
      const text = document.createElement("textarea");
      text.id = "share-record-" + index;
      text.rows = 4;
      text.spellcheck = false;
      text.setAttribute("autocorrect", "off");
      text.setAttribute("autocapitalize", "none");
      text.value = record.text;
      label.htmlFor = text.id;
      label.textContent = "Record " + (index + 1) + " · " + record.role;
      text.addEventListener("input", () => {
        record.text = text.value;
        invalidateShareReview();
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", "Remove record " + (index + 1));
      remove.addEventListener("click", () => {
        selectShareRecord(id, null);
        renderShareChoices();
        byId("share-search").focus();
      });
      heading.append(label, remove);
      form.append(heading, text);
      return form;
    });
    byId("share-editors").replaceChildren(...editors);
    byId("share-empty").hidden = editors.length > 0;
  }

  function selectShareRecord(id, record) {
    if (!sharingDraft) return;
    if (record) {
      sharingDraft.records.set(id, {
        role: vaultCore.shareRole(record.role),
        text: record.text,
      });
    } else {
      sharingDraft.records.delete(id);
    }
    invalidateShareReview();
    renderShareEditors();
  }

  function renderShareChoices() {
    if (!session || !sharingDraft) return;
    const query = byId("share-search").value.trim().toLocaleLowerCase();
    const records = session.data.records.filter(record => !query ||
      [record.text, record.role, record.relativePath].some(value => value.toLocaleLowerCase().includes(query)));
    const pages = Math.max(1, Math.ceil(records.length / sharePerPage));
    const page = Math.max(0, Math.min(sharingDraft.page, pages - 1));
    sharingDraft.page = page;
    const choices = records.slice(page * sharePerPage, (page + 1) * sharePerPage).map(record => {
      const label = document.createElement("label");
      label.className = "share-check share-choice";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = sharingDraft.records.has(record.id);
      box.addEventListener("change", () => selectShareRecord(record.id, box.checked ? record : null));
      const name = document.createElement("span");
      name.textContent = record.role + " · " + record.relativePath + " · " + record.text.slice(0, 140);
      label.append(box, name);
      return label;
    });
    if (!choices.length) {
      const empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = query ? "No matching records." : "No records in this vault yet.";
      choices.push(empty);
    }
    byId("share-choices").replaceChildren(...choices);
    byId("share-paging").hidden = pages < 2;
    byId("share-previous").disabled = page === 0;
    byId("share-next").disabled = page === pages - 1;
    byId("share-page").textContent = String(page + 1) + " of " + pages;
  }

  function openSharingDraft() {
    if (!session || busy || sharingDraft) return;
    sharingDraft = { page: 0, records: new Map() };
    byId("share-form").reset();
    updateShareMode();
    renderShareChoices();
    renderShareEditors();
    renderCorrespondences();
    byId("share-dialog").showModal();
    byId("share-offer-title").focus();
  }

  function shareStatus(message, error = false) {
    const feedback = byId("share-status");
    feedback.textContent = message;
    feedback.classList.toggle("problem", error);
  }

  function previewSharingDraft() {
    if (!sharingDraft) return;
    invalidateShareReview();
    try {
      const payload = vaultCore.shareDraftPayload({
        mode: byId("share-mode").value, title: byId("share-offer-title").value,
        preview: byId("share-preview").value, question: byId("share-question").value,
        monthlyUSD: byId("share-price").value, allowUpdates: byId("share-updates").checked,
        records: [...sharingDraft.records.values()],
      });
      const preview = vaultCore.prepareShareText(payload, byId("share-aliases").checked,
        byId("share-private-terms").value.split(/\r?\n/));
      sharingDraft.preview = preview;
      byId("share-exact").textContent = JSON.stringify(preview.payload, null, 2);
      byId("share-map-step").hidden = !preview.entries.length;
      refreshShareSave();
    } catch (error) { shareStatus(error.message, true); }
  }

  function renderCorrespondences() {
    const maps = session?.data.shareCorrespondences ?? [];
    const section = byId("share-saved-maps");
    section.hidden = !maps.length;
    byId("share-map-history").textContent = section.open ? JSON.stringify(maps, null, 2) : "";
  }

  function downloadShareFile(filename, blob) {
    const url = URL.createObjectURL(blob);
    shareDownloads.add(url);
    setTimeout(() => {
      if (shareDownloads.delete(url)) URL.revokeObjectURL(url);
    }, 1000);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
  }

  async function saveCorrespondence() {
    const preview = sharingDraft?.preview;
    if (!preview?.entries.length || busy || sharingDraft.saving) return;
    const draft = sharingDraft;
    const owner = session;
    draft.saving = true;
    refreshShareSave();
    try {
      if (!preview.ownerCopy) {
        const map = { id: crypto.randomUUID(), title: preview.payload.listing.title, entries: preview.entries };
        const data = { ...owner.data, shareCorrespondences: [...(owner.data.shareCorrespondences ?? []), map] };
        const encrypted = await vaultCore.sealVault(data, owner.key, owner.salt, reader);
        if (session !== owner || sharingDraft?.preview !== preview) return;
        preview.ownerCopy = encrypted;
        session = { ...owner, data, encrypted };
        renderCorrespondences();
      }
      downloadShareFile("index.html", new Blob([preview.ownerCopy], {type: "text/html;charset=utf-8"}));
      shareStatus("Keep this encrypted vault private. Choose the saved file above to verify your table.");
    } catch (error) {
      if (sharingDraft?.preview === preview) shareStatus(error.message, true);
    } finally {
      draft.saving = false;
      if (sharingDraft === draft) refreshShareSave();
    }
  }

  async function verifyCorrespondence() {
    const preview = sharingDraft?.preview;
    const file = byId("share-map-copy").files[0];
    if (!preview) return;
    preview.mapVerified = false;
    refreshShareSave();
    try {
      const match = preview.ownerCopy && file && file.size <= vaultCore.maxDocument &&
        await file.text() === preview.ownerCopy;
      if (sharingDraft?.preview !== preview || byId("share-map-copy").files[0] !== file) return;
      if (!match) throw new Error("Choose the encrypted index.html saved for this share.");
      preview.mapVerified = true;
      refreshShareSave();
      shareStatus("Your saved vault contains this correspondence table.");
    } catch (error) {
      if (sharingDraft?.preview === preview) shareStatus(error.message, true);
    }
  }

  async function saveSharingDraft(file) {
    const draft = sharingDraft, preview = draft?.preview;
    if (!session || !preview || draft.saving || !byId("share-dialog").open ||
        !byId("share-reviewed").checked || (preview.entries.length && !preview.mapVerified) ||
        (file !== "package" && !byId("share-plaintext").checked)) return;
    const owner = session;
    draft.saving = true;
    refreshShareSave();
    try {
      let payload, filename;
      if (file === "package") {
        const password = byId("share-password").value;
        if (password !== byId("share-confirm").value) throw new Error("The recipient passphrases do not match.");
        payload = await vaultCore.sealShare(preview.payload, password, owner);
        filename = "share.bymyself.json";
      } else {
        payload = preview.payload[file];
        filename = file + ".json";
      }
      if (session !== owner || sharingDraft?.preview !== preview || !byId("share-reviewed").checked) return;
      downloadShareFile(filename, new Blob([JSON.stringify(payload, null, 2) + "\n"], { type: "application/json;charset=utf-8" }));
      byId("share-password").value = byId("share-confirm").value = "";
      shareStatus("Check your chosen save location or Downloads for " + filename + ".");
    } catch (error) {
      if (sharingDraft?.preview === preview) shareStatus(error.message, true);
    } finally {
      draft.saving = false;
      if (sharingDraft === draft) refreshShareSave();
    }
  }

  function clearShareReader() {
    shareReaderAttempt += 1;
    byId("share-reader-form").reset();
    byId("share-reader-output").textContent = "";
    byId("share-reader-status").textContent = "";
  }

  async function readEncryptedShare(event) {
    event.preventDefault();
    const attempt = ++shareReaderAttempt;
    const file = byId("share-reader-file").files[0];
    const passphrase = byId("share-reader-password").value;
    byId("share-reader-password").value = "";
    byId("share-reader-output").textContent = "";
    try {
      if (!file || file.size > vaultCore.maxDocument) throw new Error("Choose a supported encrypted share file.");
      byId("share-reader-status").textContent = "Opening share…";
      const payload = await vaultCore.openShare(await file.text(), passphrase);
      if (attempt !== shareReaderAttempt || !byId("share-reader").open) return;
      byId("share-reader-output").textContent = JSON.stringify(payload, null, 2);
      byId("share-reader-status").textContent = "Opened locally. Close this window to clear the text.";
    } catch (error) {
      if (attempt === shareReaderAttempt) byId("share-reader-status").textContent = error.message;
    }
  }

  function lock(message = "Vault locked. Unlock to keep working.", retainDraft = true) {
    const previous = session;
    const pending = retainDraft && previous ? [...heldInferenceEvents, ...(inferenceRun?.events ?? [])] : [];
    generation += 1;
    const lockGeneration = generation;
    if (previous) lockedDraft = retainDraft ? previous.encrypted : null;
    session = null;
    availableHistories = {};
    checkingHistories = false;
    for (const input of sourceInputs) input.checked = false;
    byId("ai-history-status").textContent = "";
    cancelLocalInference();
    inferenceRun = null;
    heldInferenceEvents = [];
    if (byId("inference-dialog").open) byId("inference-dialog").close();
    clearInferenceMap();
    showWorkspaceTab("dataset");
    resetProjectForm();
    renderProjects();
    inferenceLogPage = 0;
    renderInferenceLog();
    if (byId("share-dialog").open) byId("share-dialog").close();
    clearSharingDraft();
    for (const url of shareDownloads) URL.revokeObjectURL(url);
    shareDownloads.clear();
    filtered = [];
    currentPage = 0;
    currentPosition = 0;
    setBusy(pending.length > 0);
    clearGate();
    byId("transcripts").value = "";
    byId("search").value = "";
    byId("results").replaceChildren();
    byId("spatial-deck").replaceChildren();
    byId("spatial-position").textContent = "";
    byId("spatial-jump").max = 1;
    byId("spatial-jump").value = 1;
    byId("spatial-jump").removeAttribute("aria-valuetext");
    updateView("list");
    byId("empty").textContent = "";
    byId("summary").textContent = "";
    byId("page").textContent = "";
    showRecord(null);
    status("");
    byId("lock").hidden = true;
    byId("workspace").hidden = true;
    byId("gate").hidden = false;
    byId("action").querySelector('[value="resume"]').hidden = !lockedDraft;
    byId("action").value = lockedDraft ? "resume" : "create";
    updateGate();
    status(message, false, true);
    if (pending.length) {
      const history = { ...previous.data, inferenceEvents: [...savedInferenceEvents(previous.data), ...pending] };
      vaultCore.sealVault(history, previous.key, previous.salt, reader).then(encrypted => {
        if (generation === lockGeneration) lockedDraft = encrypted;
      }).catch(() => {
        if (generation === lockGeneration) status("Vault locked. The latest inference history could not be encrypted.", true, true);
      }).finally(() => {
        if (generation === lockGeneration) setBusy(false);
      });
    }
  }

  async function authenticate(event) {
    event.preventDefault();
    if (busy) return;
    const attempt = ++generation;
    const mode = byId("action").value;
    const file = byId("vault-file").files[0];
    const confirmation = byId("confirm").value;
    let passphrase = byId("passphrase").value;
    clearGate();
    setBusy(true);
    status("Unlocking vault…", false, true);
    try {
      if (mode === "create" && (Array.from(passphrase).length < 12 || passphrase !== confirmation)) {
        throw new Error("Enter matching passphrases of at least 12 characters.");
      }
      if (mode === "open" && (!file || file.size > vaultCore.maxDocument)) {
        throw new Error("Choose a saved bymyself.ai index.html within the portable size limit.");
      }
      const opened = mode === "create" ? await vaultCore.newVault(passphrase) :
        await vaultCore.openVault(mode === "resume" ? lockedDraft : await file.text(), passphrase);
      passphrase = "";
      const encrypted = await vaultCore.sealVault(opened.data, opened.key, opened.salt, reader);
      if (attempt !== generation) return;
      session = { ...opened, encrypted };
      lockedDraft = null;
      byId("gate").hidden = true;
      byId("workspace").hidden = false;
      byId("lock").hidden = false;
      status(mode === "create" ? "Vault created. Save it when you’re ready." : "Vault unlocked.");
      renderLibrary();
      detectAISources(true);
      byId("workspace-title").focus();
    } catch (error) {
      if (attempt === generation) status(error.message, true, true);
    } finally {
      passphrase = "";
      if (attempt === generation) setBusy(false);
    }
  }

  function renderAISources() {
    if (!aiHistories) return;
    const folders = byId("context-folders");
    folders.hidden = true;
    for (const input of sourceInputs) {
      const paths = availableHistories[input.value];
      const available = Boolean(paths?.length);
      const row = input.parentElement;
      const folder = row.parentElement === folders;
      if (folder) {
        row.hidden = !available;
        if (available) folders.hidden = false;
      }
      input.disabled = busy || checkingHistories || !available;
      row.querySelector("small").textContent = available ?
        (isKnownSource(input.value, paths) ? "In this vault" : folder ? "" : "History found") :
        (paths ? "No local history found" : "");
      row.querySelector(".source-paths").textContent = paths?.join("\n") ?? "";
    }
    byId("import-ai").disabled = !sourceInputs.some(input => input.checked && !input.disabled);
    byId("detect-ai").disabled = busy || checkingHistories;
  }

  function isKnownSource(kind, paths) {
    return session?.data.sources.some(source => source.isAutomatic === true ?
      (source.transcriptKind ?? source.kind) === kind :
      (kind === "documents" || kind === "desktop") && source.fullImport === true && paths.includes(source.path));
  }

  async function detectAISources(restore = false) {
    if (!aiHistories || !session || checkingHistories || (busy && !restore)) return;
    const active = generation;
    const feedback = byId("ai-history-status");
    checkingHistories = true;
    feedback.textContent = "Checking for local sources…";
    renderAISources();
    try {
      const found = await aiHistories.discover(!restore);
      if (active !== generation) return;
      availableHistories = found;
      if (restore) {
        for (const input of sourceInputs) {
          const paths = found[input.value] ?? [];
          input.checked = paths.length > 0 && isKnownSource(input.value, paths);
        }
      }
      feedback.textContent = "";
    } catch {
      if (active === generation) feedback.textContent = "Could not check for local sources. Try Check again.";
    } finally {
      if (active === generation) {
        checkingHistories = false;
        renderAISources();
      }
    }
  }

  async function* detectedTranscripts(kinds, approvedPaths, fingerprints) {
    const token = await aiHistories.start({ kinds, approvedPaths, fingerprints });
    try {
      let file;
      while ((file = await aiHistories.next(token)) !== null) {
        const { text, ...source } = file;
        yield { ...source, isAutomatic: !source.folderName, read: () => text };
      }
    } finally {
      await aiHistories.cancel(token).catch(() => {});
    }
  }

  function importAISources(event) {
    event.preventDefault();
    if (!session || busy || !aiHistories) return;
    const kinds = sourceInputs.filter(input => input.checked && !input.disabled).map(input => input.value);
    if (kinds.length) {
      const files = detectedTranscripts(kinds, availableHistories, session.data.historyFingerprints ?? []);
      const approvedSources = kinds.map(kind => {
        const [path, ...additionalPaths] = availableHistories[kind];
        const folderName = { desktop: "Desktop", documents: "Documents" }[kind];
        return makeTranscriptSource(folderName ? "fullImport" : kind, path, !folderName, folderName, additionalPaths);
      });
      return importTranscriptFiles(files, 0, "Reading selected sources…", approvedSources);
    }
  }

  async function importTranscripts(event) {
    event.preventDefault();
    if (!session || busy) return;
    const chosen = Array.from(byId("transcripts").files, file => ({
      file,
      extension: file.name.toLowerCase().match(/\.[^.]+$/)?.[0],
    }));
    if (!chosen.length) {
      status("Choose transcript files first.", true);
      return;
    }
    const kind = byId("source-kind").value;
    const automatic = kind === "fullImport";
    const { limits, supportedExtensions } = vaultCore;
    const files = automatic ? chosen.filter(item => supportedExtensions.includes(item.extension)) : chosen;
    if (!files.length) {
      status("Choose TXT, Markdown, JSON, or JSONL files for Full Import.", true);
      return;
    }
    const total = files.reduce((sum, item) => sum + item.file.size, 0);
    if (files.length > limits.files || total > limits.total || files.some(item => item.file.size > limits.perFile)) {
      status("Choose a smaller batch. Each file may be at most 32 MB, with 64 MB and 1,000 files per import.", true);
      return;
    }

    const path = "Files selected in BYMYSELF.ai Portable";
    const transcripts = files.map(({ file }) => ({ kind, path, relativePath: file.name,
      read: async () => automatic ? vaultCore.decode.decode(await file.arrayBuffer()) : file.text() }));
    await importTranscriptFiles(transcripts, chosen.length - files.length, "Reading the selected files…");
  }

  function makeTranscriptSource(kind, path, isAutomatic, folderName, additionalPaths = []) {
    const transcriptKind = kind === "geminiCLI" || kind === "githubCopilotCLI" ? kind : null;
    return {
      id: crypto.randomUUID(),
      name: folderName ?? (kind === "fullImport" ? "Full Import" : vaultCore.kinds[kind]),
      path,
      kind: kind === "fullImport" || transcriptKind ? "genericFolder" : kind,
      ...(kind === "fullImport" ? { fullImport: true } : {}),
      ...(transcriptKind ? { transcriptKind } : {}),
      ...(isAutomatic ? { isAutomatic: true } : {}),
      ...(additionalPaths.length ? { additionalPaths } : {}),
    };
  }

  async function importTranscriptFiles(files, skipped, progress, approvedSources = []) {
    const active = generation;
    setBusy(true);
    status(progress);
    try {
      const data = session.data;
      const sources = [...data.sources];
      const sourceKey = (kind, path, isAutomatic) => JSON.stringify([kind, isAutomatic === true ? null : path]);
      const keyFor = source => {
        const kind = source.fullImport === true ? "fullImport" : source.transcriptKind ?? source.kind;
        const path = source.path === "Files selected in Coompose Portable" ? "Files selected in BYMYSELF.ai Portable" : source.path;
        return sourceKey(kind, path, source.isAutomatic);
      };
      const bySource = new Map(sources.map(source => [keyFor(source), source]));
      const records = new Map(data.records.map(record => [record.id, record]));
      const fingerprints = new Set(data.historyFingerprints);
      let added = 0, duplicates = 0, unchanged = 0;
      let sourcesChanged = false;
      let fingerprintsChanged = false;
      let limit = null;
      let room;
      const fit = value => {
        if (!approvedSources.length) return true;
        room ??= vaultCore.maxDocument * 2 / 3 - vaultCore.jsonSize(data) - 1024;
        const extra = vaultCore.jsonSize(value) + 1;
        if (room < extra) return false;
        room -= extra;
        return true;
      };
      const remember = fingerprint => {
        if (!fingerprint || !fit(fingerprint)) return;
        fingerprints.add(fingerprint);
        fingerprintsChanged = true;
      };
      for (const source of approvedSources) {
        const key = keyFor(source);
        if (!bySource.has(key) && fit(source)) {
          bySource.set(key, source);
          sources.push(source);
          sourcesChanged = true;
        }
      }
      transcriptFiles: for await (const entry of files) {
        if (active !== generation) return;
        if (typeof entry.unchanged === "number") {
          unchanged = entry.unchanged;
          limit = entry.limit;
          break;
        }
        const { kind, path, relativePath, isAutomatic, read, fingerprint, folderName } = entry;
        const extension = relativePath.toLowerCase().match(/\.[^.]+$/)?.[0];
        let parsed;
        try {
          const text = await read();
          if (text === null) {
            skipped += 1;
            continue;
          }
          if (active !== generation) return;
          parsed = vaultCore.parseFile(text, kind, extension);
        } catch {
          skipped += 1;
          continue;
        }
        skipped += parsed.invalid;
        if (!parsed.messages.length) {
          remember(fingerprint);
          continue;
        }
        const origin = sourceKey(kind, path, isAutomatic);
        let source = bySource.get(origin);
        if (source && isAutomatic && source.path !== path && !source.additionalPaths?.includes(path) && fit(path)) {
          const updated = { ...source, additionalPaths: [...(source.additionalPaths ?? []), path] };
          sources[sources.indexOf(source)] = updated;
          bySource.set(origin, updated);
          source = updated;
          sourcesChanged = true;
        }
        for (const { text, role, timestamp, key, sourceKind } of parsed.messages) {
          let identity = isAutomatic && kind !== "codex" ? relativePath : relativePath.split("/").at(-1);
          if (folderName) identity = path + "/" + relativePath;
          if (isAutomatic && kind === "geminiCLI") identity = identity.replace(/\.jsonl?$/i, "");
          const id = await vaultCore.recordID(sourceKind, identity, { text, role, key });
          if (active !== generation) return;
          if (records.has(id)) {
            duplicates += 1;
            continue;
          }
          const target = source ?? makeTranscriptSource(kind, path, isAutomatic, folderName);
          const record = { id, sourceID: target.id, sourceName: target.name, relativePath, text, role, timestamp };
          if (records.size >= vaultCore.limits.records || !fit(source ? record : [target, record])) {
            if (!approvedSources.length) throw new Error("This vault reached the 50,000-interaction portable limit.");
            limit = "vault";
            break transcriptFiles;
          }
          if (!source) {
            source = target;
            bySource.set(origin, source);
            sources.push(source);
          }
          records.set(id, record);
          added += 1;
        }
        remember(fingerprint);
      }
      const changed = added > 0 || sourcesChanged || fingerprintsChanged;
      if (changed) {
        const next = { ...data, records: Array.from(records.values()), sources };
        if (fingerprintsChanged) next.historyFingerprints = Array.from(fingerprints).slice(-vaultCore.limits.records);
        const encrypted = await vaultCore.sealVault(next, session.key, session.salt, reader);
        if (active !== generation) return;
        session = { ...session, data: next, encrypted };
      }
      renderLibrary();
      const note = skipped ? " " + skipped + " unreadable lines or unsupported files skipped." : "";
      const duplicateNote = duplicates ? " " + duplicates + " already in the vault." : "";
      const unchangedNote = unchanged ? ` ${unchanged} unchanged ${unchanged === 1 ? "file" : "files"} skipped.` : "";
      const limitNote = {
        import: " This import reached its file or size limit. Run it again to continue.",
        search: " The app reached its search limit in at least one history folder.",
        vault: " This vault is full. Use another vault to import more.",
      }[limit] ?? "";
      status("Imported " + added + (added === 1 ? " interaction." : " interactions.") + duplicateNote + note +
        unchangedNote + limitNote + (changed ? " Save the encrypted vault to keep this import." : ""));
    } catch (error) {
      if (active === generation) status(error.message, true);
    } finally {
      if (active === generation) {
        byId("transcripts").value = "";
        setBusy(false);
      }
    }
  }

  function downloadLocal(blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "index.html";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function save() {
    if (!session || busy) return;
    const active = generation;
    setBusy(true);
    status("Choose where to save your encrypted vault.");
    try {
      if (heldInferenceEvents.length) {
        const { data, key, salt } = session;
        const next = { ...data, inferenceEvents: [...savedInferenceEvents(data), ...heldInferenceEvents] };
        const encrypted = await vaultCore.sealVault(next, key, salt, reader);
        if (active !== generation) return;
        session = { ...session, data: next, encrypted };
        heldInferenceEvents = [];
      }
      const blob = new Blob([session.encrypted], { type: "text/html;charset=utf-8" });
      if (typeof window.showSaveFilePicker === "function") {
        let handle;
        try {
          handle = await window.showSaveFilePicker({
            suggestedName: "index.html",
            types: [{ description: "Encrypted bymyself.ai vault", accept: { "text/html": [".html"] } }],
          });
        } catch (error) {
          if (error.name !== "SecurityError" && error.name !== "NotAllowedError") throw error;
        }
        if (active !== generation) return;
        if (handle) {
          const writer = await handle.createWritable();
          try {
            await writer.write(blob);
            await writer.close();
          } catch (error) {
            await writer.abort().catch(() => {});
            throw error;
          }
          if (active === generation) status("Saved the encrypted vault. Open index.html to browse it offline.");
          return;
        }
      }
      if (active !== generation) return;
      downloadLocal(blob);
      status("Your browser is saving the encrypted index. Check its download location.");
    } catch (error) {
      if (active === generation) {
        status(error.name === "AbortError" ? "Save canceled." : "The encrypted vault could not be saved.", error.name !== "AbortError");
      }
    } finally {
      if (active === generation) setBusy(false);
    }
  }

  updateGate();
  byId("action").addEventListener("change", () => { clearGate(); updateGate(); });
  panel.addEventListener("submit", authenticate);
  aiForm.addEventListener("submit", importAISources);
  aiForm.addEventListener("change", renderAISources);
  byId("detect-ai").addEventListener("click", () => detectAISources());
  byId("importer").addEventListener("submit", importTranscripts);
  byId("save").addEventListener("click", save);
  for (const tab of ["dataset", "projects", "local-inference", "inference-log"]) {
    byId(tab + "-tab").addEventListener("click", () => showWorkspaceTab(tab));
  }
  byId("project-form").addEventListener("submit", saveProject);
  byId("project-cancel").addEventListener("click", resetProjectForm);
  byId("inference-log-previous").addEventListener("click", () => {
    inferenceLogPage = Math.max(0, inferenceLogPage - 1);
    renderInferenceLog();
  });
  byId("inference-log-next").addEventListener("click", () => {
    inferenceLogPage += 1;
    renderInferenceLog();
  });
  byId("enable-inference").addEventListener("click", runLocalInference);
  byId("tag-new-records").addEventListener("click", runLocalInference);
  byId("disable-inference").addEventListener("click", disableLocalInference);
  byId("open-inference-map").addEventListener("click", openInferenceMap);
  byId("inference-map-frame").addEventListener("load", renderInferenceMap);
  byId("inference-map-previous").addEventListener("click", () => {
    mapPage = Math.max(0, mapPage - 1);
    renderInferenceMap();
  });
  byId("inference-map-next").addEventListener("click", () => {
    mapPage += 1;
    renderInferenceMap();
  });
  byId("pause-inference").addEventListener("click", toggleInferencePause);
  byId("cancel-inference").addEventListener("click", cancelLocalInference);
  byId("close-inference-map").addEventListener("click", () => byId("inference-dialog").close());
  byId("inference-dialog").addEventListener("close", () => {
    if (byId("inference-dialog").open) return;
    cancelLocalInference();
    clearInferenceMap();
  });
  byId("share-reader-open").hidden = false;
  byId("share-reader-open").addEventListener("click", () => byId("share-reader").showModal());
  byId("share-reader-close").addEventListener("click", () => byId("share-reader").close());
  byId("share-reader").addEventListener("close", clearShareReader);
  byId("share-reader-form").addEventListener("submit", readEncryptedShare);
  byId("share-reader-file").addEventListener("change", () => {
    shareReaderAttempt += 1;
    byId("share-reader-output").textContent = "";
    byId("share-reader-status").textContent = "";
    byId("share-reader-password").value = "";
  });
  function closeShareReader() {
    if (byId("share-reader").open) {
      clearShareReader();
      byId("share-reader").close();
    }
  }
  byId("share-aliases").addEventListener("change", () => {
    byId("share-alias-options").hidden = !byId("share-aliases").checked;
    invalidateShareReview();
  });
  byId("share-private-terms").addEventListener("input", invalidateShareReview);
  byId("share-generate").addEventListener("click", previewSharingDraft);
  byId("share-save-map").addEventListener("click", saveCorrespondence);
  byId("share-map-copy").addEventListener("change", verifyCorrespondence);
  byId("share-saved-maps").addEventListener("toggle", renderCorrespondences);
  byId("share-save-package").addEventListener("click", () => saveSharingDraft("package"));
  byId("share-plaintext").addEventListener("change", refreshShareSave);
  byId("prepare-share").addEventListener("click", openSharingDraft);
  byId("share-close").addEventListener("click", () => byId("share-dialog").close());
  byId("share-dialog").addEventListener("close", () => {
    if (!byId("share-dialog").open) clearSharingDraft();
  });
  byId("share-form").addEventListener("submit", event => event.preventDefault());
  byId("share-mode").addEventListener("change", updateShareMode);
  for (const id of ["share-offer-title", "share-preview", "share-question", "share-price"]) {
    byId(id).addEventListener("input", invalidateShareReview);
  }
  byId("share-updates").addEventListener("change", invalidateShareReview);
  byId("share-reviewed").addEventListener("change", refreshShareSave);
  byId("share-search").addEventListener("input", () => {
    if (!sharingDraft) return;
    sharingDraft.page = 0;
    renderShareChoices();
  });
  byId("share-previous").addEventListener("click", () => {
    if (!sharingDraft) return;
    sharingDraft.page -= 1;
    renderShareChoices();
  });
  byId("share-next").addEventListener("click", () => {
    if (!sharingDraft) return;
    sharingDraft.page += 1;
    renderShareChoices();
  });
  byId("share-save-listing").addEventListener("click", () => saveSharingDraft("listing"));
  byId("share-save-data").addEventListener("click", () => saveSharingDraft("data"));
  byId("lock").addEventListener("click", () => lock());
  byId("search").addEventListener("input", () => { currentPage = 0; currentPosition = 0; renderLibrary(); });
  byId("previous").addEventListener("click", () => { currentPage -= 1; renderList(); });
  byId("next").addEventListener("click", () => { currentPage += 1; renderList(); });
  byId("list-mode").addEventListener("click", () => changeView("list"));
  byId("spatial-mode").addEventListener("click", () => changeView("spatial"));
  byId("spatial-previous").addEventListener("click", () => navigateSpatial(currentPosition - 1));
  byId("spatial-next").addEventListener("click", () => navigateSpatial(currentPosition + 1));
  byId("spatial-jump").addEventListener("input", event => navigateSpatial(Number(event.target.value) - 1));
  byId("spatial-deck").addEventListener("keydown", event => {
    const target = { ArrowLeft: currentPosition - 1, ArrowRight: currentPosition + 1, Home: 0, End: filtered.length - 1 };
    if (!Object.hasOwn(target, event.key)) return;
    event.preventDefault();
    navigateSpatial(target[event.key], true);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) closeShareReader();
    if (document.hidden && (session || busy)) lock("Vault locked while this window was hidden.");
  });
  window.addEventListener("pagehide", () => {
    closeShareReader();
    lock(undefined, false);
    lockedDraft = null;
    byId("action").querySelector('[value="resume"]').hidden = true;
    byId("action").value = "create";
    updateGate();
  });
  window.addEventListener("dragover", event => event.preventDefault());
  window.addEventListener("drop", event => event.preventDefault());
  window.addEventListener("message", handleMapMessage);
})();
