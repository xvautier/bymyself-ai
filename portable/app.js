(() => {
  const byId = id => document.getElementById(id);
  const panel = byId("authenticate");
  if (location.protocol !== "file:" || !globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) {
    byId("unsupported").hidden = false;
    return;
  }
  panel.hidden = false;
  byId("explore-sample").hidden = false;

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
  let lockedSaveState = null;
  let sealingLockedDraft = false;
  const saveStates = new WeakMap();
  const conversationSizes = new WeakMap();
  let pendingProject = null;
  let recordProjectDraft = null;
  let verifyingCopy = 0;
  let browsingSample = false;
  let sampleClassification = null;
  let selectedRecord = null;
  let busy = false;
  let generation = 0;
  let filtered = [];
  let view = "list";
  let currentPage = 0;
  let currentPosition = 0;
  let sharingDraft = null;
  let inferenceRun = null;
  let workspaceTab = "dataset";
  let continuityView, sampleHome;
  const continuityData = () => browsingSample ? sampleHome : session?.data;
  function home() {
    if (!continuityData() || typeof ContinuityView === "undefined") return;
    if (!continuityView) {
      continuityView = ContinuityView(byId("home-panel"), {
        get: continuityData,
        sample: browsingSample,
        temporary: () => browsingSample,
        busy: () => busy,
        library: () => { showWorkspaceTab("dataset"); byId(browsingSample ? "search" : "transcripts").focus(); },
        projects: browsingSample ? null : () => showWorkspaceTab("projects"),
        refreshLabel: "Import updates",
        refresh: browsingSample ? null : () => { showWorkspaceTab("dataset"); byId("transcripts").focus(); },
        brief: openBrief,
        commit: async (data,next) => {
          if (busy || continuityData()!==data) throw new Error("The vault has changed. Reopen Home.");
          if (browsingSample) { sampleHome=next; refreshAfterProjectEdit(); return; }
          const runID=generation, current=session;
          setBusy(true);
          try {
            const encrypted=await vaultCore.sealVault(next,current.key,current.salt,reader);
            if (generation!==runID || current!==session) throw new Error("The vault has changed.");
            session={...current, data:next, encrypted, briefDirty:false};
            activity?.clear();
            refreshAfterProjectEdit();
            status(""); // Home and the always-visible save state acknowledge this edit.
          } finally {
            if (generation===runID) setBusy(false);
          }
        }
      });
    }
    const scope = pendingProject;
    pendingProject = null;
    continuityView.open(scope ?? undefined);
  }
  function openProject(id) {
    if (busy || !session || !localInference.projectList(session.data).some(item => item.id === id)) return;
    pendingProject = id;
    showWorkspaceTab("home");
    byId("workspace-title").focus();
  }
  let editingProject = null;
  let briefView = null;
  let projectEvidence = null;
  let activeConversation = null;
  let inferenceLogPage = 0;
  let heldInferenceEvents = [];
  const installer = typeof ModelInstaller === "undefined" ? null : ModelInstaller;
  const activity = typeof ModelActivity === "undefined" ? null : ModelActivity;
  const usingQwen = () => byId("classification-engine").value === "qwen";
  const classificationData = () => browsingSample ? sampleClassification : session?.data;
  let classificationError = "";
  let availableHistories = {};
  let checkingHistories = false;
  const matchesView = typeof ProjectMatchView === "undefined" ? null : ProjectMatchView;
  const projectMembershipCache = new WeakMap();
  const recordsByID = new WeakMap();
  const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  const sampleRecords = [
    ["garden-plan.jsonl", 1, "user", "We decided to water the garden on Tuesday and Friday mornings."],
    ["volunteer-rota.jsonl", 3, "user", "We decided to water the garden on Tuesday and Friday mornings."],
    ["volunteer-rota.jsonl", 3, "assistant", "We should check when the gate opens before printing the rota."],
    ["community-garden.jsonl", 7, "user", "We switched the watering schedule to Monday and Thursday mornings because the gate is locked on Tuesdays."],
    ["community-garden.jsonl", 7, "assistant", "Set watering shifts for Monday and Thursday mornings. Check the soil first and skip the shift after heavy rain."],
    ["community-garden.jsonl", 7, "user", "What should volunteers bring to the first shift?"],
    ["community-garden.jsonl", 7, "assistant", "Bring gloves and a sun hat. The shed has a hose and two spare cans."],
    ["seed-swap.jsonl", 8, "user", "How should we organize the seed swap table?"],
    ["seed-swap.jsonl", 8, "assistant", "Group packets by planting season. Leave a few blank labels and pencils beside the trays."],
    ["tool-shed.jsonl", null, "user", "Please check the tool shed inventory before the work day."],
  ].map(([relativePath, day, role, text], index) => ({
    id: "sample-" + index, sourceID: "sample", sourceName: "Community garden", relativePath, role, text,
    timestamp: day === null ? null : 1770000000000 + day * 86400000 + index * 60000,
  }));

  function libraryRecords() {
    return browsingSample ? (sampleHome?.records ?? sampleRecords) : session?.data.records;
  }

  function status(message, error = false, gate = false) {
    const node = byId(gate ? "gate-status" : "status");
    node.textContent = message;
    node.classList.toggle("problem", error);
  }

  // Each successful edit replaces the session object. Unknown snapshots default
  // to unsaved, including edits made after a download was requested.
  function saveState() {
    if (!session) return null;
    return heldInferenceEvents.length ? "dirty" : saveStates.get(session) ?? "dirty";
  }

  function refreshSaveState() {
    const state = saveState();
    const container = byId("vault-persistence");
    container.hidden = !state;
    container.dataset.state = state || "";
    byId("vault-save-state").textContent = {
      new: "New vault · save before closing",
      dirty: "Unsaved changes · save before closing",
      opened: "Opened from a saved file",
      requested: "Save requested · check the file",
      written: "Saved to an encrypted file",
      verified: "Encrypted copy verified",
    }[state] || "";
    byId("verify-vault").hidden = state !== "requested";
    byId("verify-vault").disabled = busy;
  }

  async function verifySavedCopy() {
    const input = byId("verify-vault-file");
    const file = input.files[0];
    input.value = "";
    if (busy || !file || saveState() !== "requested") return;
    const current = session, check = ++verifyingCopy;
    try {
      const same = file.size <= vaultCore.maxDocument && await file.text() === current.encrypted;
      if (check !== verifyingCopy || current !== session || busy) return;
      if (!same) {
        status("That file differs from this vault. Choose the latest saved copy or save again.",true);
        return;
      }
      saveStates.set(current,"verified");
      refreshSaveState();
      status("Encrypted copy verified. To continue editing later, choose Open a saved vault and select that file.");
    } catch {
      if (check === verifyingCopy && current === session) status("Could not read that copy. Check its location and try again.",true);
    }
  }

  function setBusy(next) {
    busy = next;
    byId("discover-projects").disabled = busy;
    if (busy) briefView?.clear();
    else if (workspaceTab === "projects") renderProjects();
    else if (workspaceTab === "home") home();
    for (const id of ["authenticate-button", "explore-sample", "save", "import", "prepare-share", "project-save", "library-projects",
      "edit-topics","new-record-project","open-record-project","record-project-create","record-project-cancel","record-project-name",
      "record-project-description","project-name","project-description","project-cancel"]) byId(id).disabled = busy;
    refreshSaveState();
    renderAISources();
    refreshInferenceControls();
  }

  function refreshInferenceControls() {
    const data = classificationData();
    const enabled = data?.localInferenceEnabled === true;
    const qwen = usingQwen();
    const records = data?.records ?? [];
    let pending=0, corrected=0;
    for (const record of records) {
      if (activity.topics.get(data,record)!==null) corrected++;
      else if (needsClassification(data,record,qwen)) pending++;
    }
    const eligible = records.length - corrected;
    byId("topics-protected").hidden = !corrected;
    byId("topics-protected").textContent = corrected ?
      corrected.toLocaleString() + (corrected===1 ? " corrected message is" : " corrected messages are") +
      " excluded from every run, including Reclassify all. Choose Use model result in Dataset to include one again." : "";
    const running = Boolean(inferenceRun);
    const selectedFile = byId("classification-model").files[0];
    const file = selectedFile || installer?.file;
    byId("classification-installer").disabled = busy;
    byId("inference-state").textContent = running ? "Running on this device." :
      !records.length ? "Import a transcript in Dataset to start." :
      !eligible ? "All messages have manual corrections." :
      qwen ? pending.toLocaleString() + " of " + eligible.toLocaleString() + " messages remaining for Qwen." :
      enabled ? pending ? "New records are ready to classify." : "All imported records have been checked." :
        "Classification is off.";
    byId("classification-engine").disabled = busy;
    byId("classification-weights").hidden = !qwen;
    byId("tagger-help").hidden = qwen;
    byId("classification-model").disabled = busy;
    byId("forget-classification-model").hidden = !selectedFile || running;
    byId("forget-classification-model").disabled = busy;
    if (!running) {
      byId("classification-model-state").textContent = !qwen ? "" : classificationError ||
        (file ? "Ready to run offline. Weights load when you start." : "Idle. Choose a local model file to start.");
      byId("classification-model-state").classList.toggle("problem", Boolean(classificationError));
    }
    byId("classify-one").hidden = !qwen || running;
    byId("classify-one").disabled = busy || !file || !eligible;
    byId("enable-inference").hidden = enabled || running || (qwen && !pending);
    byId("tag-new-records").hidden = !enabled || running || (qwen && !pending);
    byId("enable-inference").textContent = qwen ? "Classify remaining" : "Start classification";
    byId("tag-new-records").textContent = qwen ? "Classify remaining" : "Classify new records";
    byId("reclassify-all").hidden = running || !records.some(record => hasTags(data.recordTags, record));
    byId("reclassify-all").disabled = busy || !eligible || (qwen && !file);
    byId("disable-inference").hidden = !enabled || running || browsingSample;
    for (const id of ["enable-inference", "tag-new-records"]) byId(id).disabled = busy || !pending || (qwen && !file);
    byId("disable-inference").disabled = busy;
    const pause = byId("pause-inference");
    pause.hidden = !inferenceRun || inferenceRun.saving;
    pause.disabled = inferenceRun?.canceled === true;
    pause.textContent = inferenceRun?.paused ? "Resume" : "Pause";
    byId("cancel-inference").hidden = !inferenceRun || inferenceRun.saving;
    byId("cancel-inference").disabled = inferenceRun?.canceled === true;
    currentTopics.refresh();
    activity?.refresh();
  }

  function hasTags(tags, record) {
    return tags != null && Object.hasOwn(tags, record.id) && Array.isArray(tags[record.id]);
  }

  function needsClassification(data, record, qwen) {
    const previous = data.recordTagEngines?.[record.id];
    if (qwen && previous === "qwen-skipped") return false;
    return !hasTags(data.recordTags, record) || (qwen && previous !== "qwen");
  }

  function showWorkspaceTab(selected) {
    workspaceTab = selected;
    const panels = {
      home: "home-panel", dataset: "dataset-panel", classification: "classification-panel", projects: "projects-panel",
    };
    for (const [tab, panelID] of Object.entries(panels)) {
      byId(panelID).hidden = tab !== selected;
      byId(tab + "-tab").setAttribute("aria-pressed", tab === selected);
    }
    byId("workspace-title").textContent=browsingSample ? "Sample dataset" : (selected==="home" ? "Home" : "Your personal dataset");
    byId("prepare-share").hidden = selected === "home" || browsingSample;
    if (selected === "home") home(); else continuityView?.hide();
    if (selected === "projects") renderProjects();
    if (selected === "dataset") renderRecordProjects(selectedRecord);
    if (selected === "classification") renderInferenceLog();
    refreshInferenceControls();
  }

  function savedInferenceEvents(data) {
    return Array.isArray(data?.inferenceEvents) ? data.inferenceEvents : [];
  }

  function historyParts() {
    return [savedInferenceEvents(classificationData()),heldInferenceEvents,inferenceRun?.events];
  }

  function renderCoverage() {
    const data=classificationData();
    const panel=byId("classification-coverage");
    panel.hidden=!data;
    if (!data) panel.open=false;
    const counts=data && activity.describe(data,activity.summary(historyParts()),inferenceRun);
    byId("coverage-title").textContent=counts?.title ?? "";
    byId("coverage-current").textContent=counts?.current ?? "";
    byId("coverage-history").textContent=counts?.events ?? "";
    byId("coverage-log").textContent=counts ? counts.callsText+" "+counts.explanation : "";
  }

  function renderInferenceLog() {
    renderCoverage();
    const data = classificationData();
    const parts = historyParts();
    const stats = activity.summary(parts);
    byId("inference-log-count").textContent = stats.length.toLocaleString();
    byId("inference-log-tokens").textContent = stats.terms.toLocaleString();
    byId("llm-totals").hidden = !stats.input && !stats.output;
    byId("llm-log-tokens").textContent = stats.input.toLocaleString() + " in · " + stats.output.toLocaleString() + " out";
    byId("inference-log-empty").hidden = stats.length > 0;
    const pages = Math.max(1, Math.ceil(stats.length / perPage));
    inferenceLogPage = Math.min(inferenceLogPage, pages - 1);
    byId("inference-log-paging").hidden = pages <= 1;
    byId("inference-log-previous").disabled = inferenceLogPage === 0;
    byId("inference-log-next").disabled = inferenceLogPage >= pages - 1;
    byId("inference-log-page").textContent = (inferenceLogPage + 1) + " of " + pages;
    if (data && !recordsByID.has(data.records)) {
      recordsByID.set(data.records, new Map(data.records.map(record => [record.id, record])));
    }
    const records = data && recordsByID.get(data.records);
    // Traverse only the rows being displayed. Avoid flattening thousands of
    // saved events together with the growing live batch on every completion.
    const end = stats.length - inferenceLogPage * perPage;
    const visible = [];
    let offset = 0;
    for (const part of parts) {
      if (!part?.length) continue;
      const from = Math.max(0,end - perPage - offset);
      const to = Math.min(part.length,end-offset);
      if (to>from) visible.push(...part.slice(from,to));
      offset += part.length;
    }
    const rows = visible.reverse().map(event => {
      const item = document.createElement("li");
      const record = records?.get(event?.recordID);
      const content = document.createElement("div");
      const recordButton = document.createElement("button");
      recordButton.type = "button";
      recordButton.className = "classification-record";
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
      const qwen = event?.engine === "qwen";
      const date = new Date(event?.timestamp);
      metadata.textContent = [
        qwen ? "Qwen2.5" : "Built-in tagger", record?.sourceName, count.toLocaleString() + (qwen ? " input tokens" : " terms"),
        qwen && Number.isSafeInteger(event.outputTokens) ? event.outputTokens.toLocaleString() + " output tokens" : "",
        event?.cleaned ? "Wrapper removed" : "", event?.truncated ? "Input shortened" : "",
        Number.isFinite(date.getTime()) ? timeFormat.format(date) : "",
      ].filter(Boolean).join(" · ");
      content.append(recordButton, metadata);
      if (record) {
        const excerpt = document.createElement("p");
        excerpt.className = "classification-excerpt";
        if (!qwen && event.inputFingerprint) {
          excerpt.textContent = "Checking saved input…";
          localInference.verifiedExcerpt(record,event).then(text => {
            if (!excerpt.isConnected) return;
            excerpt.textContent = text === null ? "Original input unavailable. The message changed." :
              text ? "Verified input · " + text : "No request remained after removing metadata.";
          }).catch(() => { if (excerpt.isConnected) excerpt.textContent = "Couldn’t verify the original input."; });
        } else {
          // The current dataset text can differ from a historic model input.
          const label = qwen ? "Current record · " : "Current record · historical input unverified · ";
          excerpt.textContent = label + record.text.slice(0,280) + (record.text.length > 280 ? "…" : "");
        }
        content.append(excerpt);
      }
      const results = document.createElement("div");
      results.className = "classification-tags";
      const tags = Array.isArray(event?.tags) ? event.tags : [];
      for (const label of tags.length ? tags : [event?.skipped ? "Skipped · no message" : event?.invalidOutput ? "Invalid output · tags unchanged" : "Unclassified"]) {
        const tag = document.createElement("span");
        tag.className = tags.length ? "topic-tag" : "unclassified-tag";
        tag.textContent = label;
        results.append(tag);
      }
      if (Array.isArray(event?.projectNames) && event.projectNames.length) {
        const legacy = document.createElement("span");
        legacy.className = "hint";
        legacy.textContent = "Previous project results · " + event.projectNames.join(", ");
        results.append(legacy);
      }
      if (record && activity.topics.get(data,record)!==null) {
        const correction=document.createElement("span");
        correction.className="hint";
        correction.textContent="Your correction · "+tagsForRecord(record).join(" · ");
        results.append(correction);
      }
      item.append(content, results);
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

  function openBrief(data, project) {
    briefView ??= ProjectBriefView(byId("brief-dialog"), rememberBrief);
    briefView.open(data, project);
  }

  // Stage only extraction metadata. The next save (or encrypted session lock)
  // picks it up without racing an edit, share, import, or close.
  function rememberBrief(data, project, cache) {
    if (!cache || session?.data !== data || busy) return;
    const previous = saveState();
    session = { ...session, data: ProjectBrief.remember(data, project, cache), briefDirty: true };
    // Derived metadata does not change the user's evidence or decisions.
    saveStates.set(session,previous);
    if (workspaceTab === "home") home();
  }

  function findRelated(project) {
    if (!matchesView || busy || !session || !localInference.projectList(session.data).includes(project)) return;
    const owner = session, active = generation;
    matchesView.open({
      project, data:owner.data, get:()=>session?.data,
      file:()=>byId("classification-model").files[0], lock:()=>lock(),
      commit:async (before,after)=>{
        if (busy || session!==owner || active!==generation || before!==owner.data) throw new Error("Stale project.");
        setBusy(true);
        try {
          const next = Continuity.prune(after);
          const encrypted = await vaultCore.sealVault(next, owner.key, owner.salt, reader);
          if (active!==generation || session!==owner) throw new Error("Vault locked.");
          session = {...owner,data:next,encrypted,briefDirty:false};
          pendingProject = project.id;
          continuityView?.clear();
          refreshAfterProjectEdit();
          status("Project review applied. Save the encrypted vault to keep the changes.");
        } finally {
          if (active===generation) setBusy(false);
        }
      },
    });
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
      count.textContent = matches.toLocaleString() + (matches === 1 ? " included conversation" : " included conversations");
      const browse = document.createElement("button");
      browse.type = "button";
      browse.textContent = "Manage conversations";
      browse.addEventListener("click", () => {
        projectEvidence = { id: project.id, page: 0 };
        byId("project-evidence-search").value = "";
        byId("project-evidence-mode").value = "all";
        renderProjectEvidence();
        byId("project-evidence-search").focus();
      });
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
      const brief = document.createElement("button");
      brief.type = "button";
      brief.className = "build-brief";
      brief.textContent = "Build brief";
      brief.disabled = busy || !matches;
      brief.addEventListener("click", () => {
        if (session && !busy) openBrief(session.data, project);
      });
      const actions = document.createElement("div");
      actions.className = "inference-actions";
      actions.append(browse);
      if (matchesView) {
        const related = document.createElement("button");
        related.type = "button";
        related.className = "project-match-open";
        related.setAttribute("aria-haspopup","dialog");
        related.textContent = "Find related chats";
        related.disabled = busy || !data.records.length;
        related.addEventListener("click",()=>findRelated(project));
        actions.append(related);
      }
      actions.append(brief, edit);
      if (matches) {
        const open = document.createElement("button");
        open.type = "button";
        open.className = "open-project";
        open.textContent = "Open on Home";
        open.disabled = busy;
        open.addEventListener("click", () => openProject(project.id));
        actions.append(open);
      }
      item.append(title, description, count, actions);
      return item;
    });
    byId("projects-list").replaceChildren(...cards);
    renderProjectEvidence();
  }

  function conversationSize(data,record) {
    if (!conversationSizes.has(data.records)) {
      const sizes = new Map();
      for (const message of data.records) {
        const key = localInference.conversationKey(message);
        sizes.set(key,(sizes.get(key) || 0) + 1);
      }
      conversationSizes.set(data.records,sizes);
    }
    const count = conversationSizes.get(data.records).get(localInference.conversationKey(record));
    return count.toLocaleString() + (count === 1 ? " message" : " messages");
  }

  function beginRecordProject() {
    const record = selectedRecord;
    if (!session || busy || !record || !session.data.records.includes(record)) return;
    const dialog = byId("record-project");
    if (dialog.open) return;
    recordProjectDraft = { owner: session, record };
    byId("record-project-source").textContent = [record.sourceName,record.relativePath].filter(Boolean).join(" · ");
    byId("record-project-scope").textContent = "This includes the whole conversation (" +
      conversationSize(session.data,record) + "). You can remove it later in Projects.";
    dialog.showModal();
    byId("record-project-name").focus();
  }

  function closeRecordProject() {
    recordProjectDraft = null;
    const dialog = byId("record-project");
    if (dialog.open) dialog.close();
    byId("record-project-name").value = "";
    byId("record-project-description").value = "";
    for (const id of ["record-project-source","record-project-scope","record-project-error"]) byId(id).textContent = "";
  }

  async function saveProject(event) {
    event.preventDefault();
    if (!session || busy) return;
    const fromRecord = event.target === byId("record-project-form");
    const draft = fromRecord ? recordProjectDraft : null;
    if (fromRecord && (!draft || !byId("record-project").open)) return;
    const error = message => {
      if (fromRecord) byId("record-project-error").textContent = message;
      else status(message,true);
    };
    const prefix = fromRecord ? "record-project-" : "project-";
    const name = byId(prefix + "name").value.trim();
    const description = byId(prefix + "description").value.trim() || "Conversations about " + name + ".";
    if (!name || name.length > 55 || description.length > 500) {
      error("Enter a name up to 55 characters. The optional description can be up to 500 characters.");
      return;
    }
    const active = generation;
    const owner = session;
    const { data, key, salt } = owner;
    if (draft && (owner !== draft.owner || !data.records.includes(draft.record))) {
      error("The conversation changed. Cancel and open it again.");
      return;
    }
    const projects = localInference.projectList(data);
    const existing = fromRecord ? null : editingProject;
    if (projects.some(project => project.id !== existing &&
        !project.name.localeCompare(name, undefined, {sensitivity:"base"}))) {
      error("Choose a different project name.");
      return;
    }
    const id = existing ?? crypto.randomUUID();
    const project = { id, name, description };
    const updated = projects.some(project => project.id === id)
      ? projects.map(existing => existing.id === id ? project : existing) : [...projects, project];
    setBusy(true);
    try {
      const projectData = { ...data, projects: updated };
      const next = draft ? localInference.withEvidenceDecision(projectData,project,draft.record,"include") : projectData;
      const encrypted = await vaultCore.sealVault(next, key, salt, reader);
      if (active !== generation || owner !== session || (draft && draft !== recordProjectDraft)) return;
      session = { ...owner, data: next, encrypted, briefDirty: false };
      activity?.clear();
      pendingProject = id;
      refreshAfterProjectEdit();
      if (draft) {
        closeRecordProject();
        status("Project created with the whole conversation. Save the encrypted vault to keep it.");
      } else {
        resetProjectForm();
        status(existing ? "Project updated. Save the encrypted vault to keep the changes." :
          "Project created. Choose Find related chats to scan or Manage conversations to add one manually.");
      }
    } catch (problem) {
      if (active === generation) error(problem.message || "The project could not be saved.");
    } finally {
      if (active === generation) {
        setBusy(false);
        if (draft && pendingProject === id) openProject(id);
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

  function projectNamesForRecord(record, names = new Map(localInference.projectList(continuityData())
    .map(project => [project.id, project.name]))) {
    const projects = projectMembership(continuityData()).get(localInference.conversationKey(record)) ?? [];
    return Array.from(projects, id => names.get(id)).filter(Boolean);
  }

  function renderProjectEvidence() {
    const data = session?.data;
    const project = localInference.projectList(data).find(item => item.id === projectEvidence?.id);
    byId("project-evidence").hidden = !project;
    const list = byId("project-evidence-entries");
    if (!project) {
      byId("project-evidence-title").textContent = "";
      byId("project-evidence-summary").textContent = "";
      byId("project-evidence-page").textContent = "";
      list.replaceChildren();
      return;
    }
    const mode = byId("project-evidence-mode").value;
    const query = byId("project-evidence-search").value;
    const evidence = localInference.projectEvidence(data, project, projectEvidence.page, mode, query,
      data.recordProjects, { explain: false });
    projectEvidence.page = evidence.page;
    byId("project-evidence-title").textContent = project.name;
    byId("project-evidence-summary").textContent = evidence.filteredCount.toLocaleString() +
      " shown · " + evidence.totalMatches.toLocaleString() + " included";
    byId("project-evidence-paging").hidden = evidence.totalPages <= 1;
    byId("project-evidence-previous").disabled = evidence.page === 0;
    byId("project-evidence-next").disabled = evidence.page >= evidence.totalPages - 1;
    byId("project-evidence-page").textContent = (evidence.page + 1) + " of " + evidence.totalPages;

    list.replaceChildren(...evidence.rows.map(row => {
      const item = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = row.title;
      const metadata = document.createElement("p");
      metadata.className = "hint";
      metadata.textContent = row.source + " · " + row.messageCount + (row.messageCount === 1 ? " message" : " messages") +
        (row.origin === "inferred" ? " · Previous project match" : "");
      const preview = document.createElement("p");
      preview.textContent = row.preview;
      const actions = document.createElement("div");
      actions.className = "inference-actions";
      const read = document.createElement("button");
      read.type = "button";
      read.textContent = "Read conversation";
      read.addEventListener("click", () => openConversation(data.records[row.recordIndex]));
      const change = document.createElement("button");
      change.type = "button";
      change.textContent = row.matched ? "Remove" : "Include";
      change.disabled = busy;
      change.addEventListener("click", () => editProjectEvidence(project, data.records[row.recordIndex], row.matched ? "exclude" : "include"));
      actions.append(read, change);
      if (row.origin === "included" || row.origin === "excluded") {
        const reset = document.createElement("button");
        reset.type = "button";
        reset.textContent = "Reset decision";
        reset.disabled = busy;
        reset.addEventListener("click", () => editProjectEvidence(project, data.records[row.recordIndex], "automatic"));
        actions.append(reset);
      }
      item.append(title, metadata, preview, actions);
      return item;
    }));
  }

  function openConversation(record, fromSearch = false) {
    if (!record || !libraryRecords()) return;
    const pages=localInference.conversationPages(libraryRecords(),record);
    activeConversation = {record,pages,page:fromSearch ? null : 0,fromSearch};
    datasetSearch.closeThread();
    if (fromSearch) datasetSearch.openThread(pages.thread,record,index=>{
      if (activeConversation?.pages!==pages) return;
      activeConversation.page=pages.pageFor(index);
      renderConversation();
      datasetSearch.revealThread(byId("project-conversation-messages"),true);
    });
    renderConversation();
    byId("project-conversation").showModal();
    if (fromSearch) {
      byId("project-conversation-messages").querySelector('[aria-current="true"]')?.focus();
      datasetSearch.revealThread(byId("project-conversation-messages"),true);
    }
  }

  function renderConversation() {
    const list = byId("project-conversation-messages");
    const records = libraryRecords();
    if (!activeConversation || !records) {
      datasetSearch.closeThread();
      byId("project-conversation-origin").textContent = "";
      byId("project-conversation-title").textContent = "";
      byId("project-conversation-page").textContent = "";
      list.replaceChildren();
      return;
    }
    const { record, fromSearch, pages } = activeConversation;
    const conversation = pages.read(activeConversation.page);
    byId("project-conversation-origin").textContent = [record.sourceName,record.relativePath].filter(Boolean).join(" · ");
    const { page } = conversation;
    activeConversation.page = page;
    byId("project-conversation-title").textContent = conversation.title;
    byId("project-conversation-paging").hidden = conversation.totalPages <= 1;
    byId("project-conversation-previous").disabled = page === 0;
    byId("project-conversation-next").disabled = page >= conversation.totalPages - 1;
    byId("project-conversation-page").textContent = (page + 1) + " of " + conversation.totalPages;
    list.replaceChildren(...conversation.messages.map((message, index) => {
      const item = document.createElement("li");
      const role = document.createElement("strong");
      role.textContent = DatasetSearch.speaker(pages.thread[pages.starts[page]+index]);
      if (fromSearch && index === conversation.selectedIndex) {
        item.setAttribute("aria-current", "true");
        item.tabIndex = -1;
        role.textContent += " · Selected message";
      }
      const text = document.createElement("pre");
      if (!datasetSearch.paintThread(pages.thread[pages.starts[page]+index],text)) text.textContent=message.text;
      item.append(role, text);
      return item;
    }));
    datasetSearch.revealThread(list,false);
  }

  async function editProjectEvidence(project, record, action) {
    if (busy || !session) return;
    const active = generation;
    const { data, key, salt } = session;
    if (!data.records.includes(record) || !localInference.projectList(data).some(item => item.id === project.id)) return;
    setBusy(true);
    try {
      const edited = localInference.withEvidenceDecision(data, project, record, action);
      const next = typeof Continuity !== "undefined" ? Continuity.prune(edited) : edited;
      const encrypted = await vaultCore.sealVault(next, key, salt, reader);
      if (active !== generation) return;
      session = { ...session, data: next, encrypted, briefDirty: false };
      pendingProject = project.id;
      activity?.clear();
      const message = action === "include" ? "Conversation added to " + project.name + "." : "Project updated.";
      status(message + " Save the encrypted vault to keep the change.");
    } catch {
      if (active === generation) status("The project change could not be saved. Try again.", true);
    } finally {
      if (active === generation) {
        setBusy(false);
        refreshAfterProjectEdit(record);
      }
    }
  }

  function wakeInference(run) {
    const resume = run.resume;
    run.resume = null;
    resume?.();
  }

  function cancelLocalInference() {
    if (!inferenceRun || inferenceRun.canceled) return;
    inferenceRun.canceled = true;
    inferenceRun.controller?.abort();
    wakeInference(inferenceRun);
    byId("inference-progress").textContent = "Stopping classification…";
    refreshInferenceControls();
  }

  function reportInference(run) {
    const message = run.paused ? "Paused. " : "";
    const volume = run.qwen ? run.inputTokens.toLocaleString() + " in · " + run.outputTokens.toLocaleString() + " out"
      : run.inputTokens.toLocaleString() + " terms";
    const eta = activity.estimate(run);
    byId("inference-progress").textContent = message + "Checked " + run.completed + " of " + run.total +
      " records · " + volume + (eta ? " · " + eta : "");
    activity.refresh();
    const progress = byId("classification-progress");
    progress.max = run.total || 1;
    progress.value = run.completed;
  }

  function toggleInferencePause() {
    const run = inferenceRun;
    if (!run || run.canceled || run.saving) return;
    run.paused = !run.paused;
    if (!run.paused) wakeInference(run);
    reportInference(run);
    refreshInferenceControls();
  }

  function waitIfPaused(run) {
    if (run.paused && !run.canceled) return new Promise(resolve => { run.resume = resolve; });
  }

  // A long model run may stop partway through the vault. Apply only the validated,
  // completed Qwen results. The fast tagger keeps its all-or-nothing semantics.
  function classificationSnapshot(data, events, run, completed) {
    const next = { ...data, inferenceEvents: [...savedInferenceEvents(data), ...events] };
    if (run?.events.length && (completed || run.qwen)) {
      next.localInferenceEnabled = true;
      next.recordTags = run.tags;
      next.recordTagEngines = run.engines;
    }
    return next;
  }

  async function runLocalInference(scope = "pending") {
    const data = classificationData();
    if (!data || busy) return;
    const active = generation;
    const vault = session;
    const qwen = usingQwen();
    const override = qwen ? byId("classification-model").files[0] : null;
    if (qwen && !override && !installer?.file) return;
    const eligible = data.records.filter(record=>activity.topics.get(data,record)===null);
    let pending = scope === "all" ? eligible : eligible.filter(record => needsClassification(data, record, qwen));
    if (scope === "one") pending = (pending.length ? pending : eligible).slice(0, 1);
    if (!pending.length) return;
    const run = {
      events: [], inputTokens: 0, outputTokens: 0, invalid: 0,
      tags: Object.assign(Object.create(null), data.recordTags),
      engines: Object.assign(Object.create(null), data.recordTagEngines),
      qwen, controller: qwen ? new AbortController() : null,
      paused: false, canceled: false, saving: false, resume: null, completed: 0, skipped: 0, total: pending.length,
    };
    const current = () => active === generation && run === inferenceRun && !run.canceled;
    const modelState = byId("classification-model-state");
    const update = (stage, done, total) => {
      if (!current()) return;
      if (stage === "loading") {
        modelState.textContent = "Loading Qwen · " + Math.floor(done * 100 / total) + "%";
      } else {
        modelState.textContent = "Message " + (run.completed + 1) + " of " + run.total + " · " +
          (stage === "reading" ? "Reading prompt" : "Writing response") + " · " + done + " tokens";
      }
    };
    inferenceRun = run;
    inferenceLogPage = 0;
    classificationError = "";
    modelState.classList.toggle("problem", false);
    byId("classification-run").hidden = false;
    setBusy(true);
    status("");
    let model;
    let completed = false;
    try {
      reportInference(run);
      if (qwen) {
        modelState.textContent = "Loading Qwen…";
        activity.loading("Loading Qwen for classification…");
        byId("model-activity").setAttribute("data-live", "");
        const file = override || await installer.resolve();
        if (!current()) return;
        model = await ProjectNarrative.classifier(file, localInference.topicLabels(), run.controller.signal, update);
        if (!current()) return;
        activity.idle();
      }
      let nextHistoryUpdate = 0;
      while (run.completed < run.total) {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (run.paused) await waitIfPaused(run);
        if (!current()) return;
        const end = Math.min(run.completed + (qwen ? 1 : 24), run.total);
        while (run.completed < end) {
          const record = pending[run.completed];
          let evaluation;
          if (qwen) {
            const title = "Message " + (run.completed + 1) + " of " + run.total + " · " + record.sourceName;
            let call;
            try {
              evaluation = await model.classify(record.text, run.controller.signal, update,
                pass => {
                  if (!current()) return;
                  call ??= activity.start("classification", title);
                  call.receive(pass);
                }, () => waitIfPaused(run));
            } catch (error) {
              if (active === generation) call?.finish(run.canceled ? "Canceled" : "Failed", run.canceled ? "" : error.message);
              throw error;
            }
            if (!current()) {
              if (active === generation) call?.finish("Canceled", "");
              return;
            }
            call?.finish(evaluation.valid ? "Completed" : "Failed", !evaluation.valid ? "Invalid output · tags unchanged" :
              evaluation.tags.length ? evaluation.tags.join(" · ") : "Unclassified");
            run.outputTokens += evaluation.outputTokens;
          } else {
            evaluation = localInference.evaluate(record.text);
            if (evaluation.cleaned) {
              evaluation.evidence = await localInference.inputEvidence(record.text,true);
              if (!current()) return;
            }
          }
          const skipped = qwen && evaluation.skipped === true;
          const invalidOutput = qwen && !skipped && !evaluation.valid;
          if (skipped) {
            run.skipped++;
            run.engines[record.id] = "qwen-skipped";
          } else if (invalidOutput) run.invalid += 1;
          else {
            run.tags[record.id] = evaluation.tags;
            if (qwen) run.engines[record.id] = "qwen";
            else delete run.engines[record.id];
          }
          run.inputTokens += evaluation.inputTokens;
          run.events.push({
            id: crypto.randomUUID(), recordID: record.id, timestamp: Date.now(), inputTokens: evaluation.inputTokens,
            tags: invalidOutput ? [] : evaluation.tags, projectNames: [],
            ...(qwen ? { engine: "qwen", outputTokens: evaluation.outputTokens,
              truncated: evaluation.truncated, cleaned: !!evaluation.cleaned, skipped, invalidOutput } : evaluation.evidence ?? {}),
          });
          run.completed += 1;
        }
        const now = Date.now();
        if (qwen || now >= nextHistoryUpdate || run.completed === run.total) {
          reportInference(run);
          if (workspaceTab === "classification") renderInferenceLog();
          nextHistoryUpdate = now + 120;
        }
      }
      completed = true;
    } catch (error) {
      if (current()) {
        classificationError = error.message || "The local model could not run.";
        status("Classification could not finish. " + classificationError, true);
        byId("inference-progress").textContent = "Classification could not finish.";
      }
    } finally {
      model?.close();
      if (active === generation && qwen) {
        activity.idle(classificationError);
        byId("model-activity").removeAttribute("data-live");
      }
      if (active === generation && run.events.length) {
        run.saving = true;
        refreshInferenceControls();
        try {
          const next = classificationSnapshot(data, [...heldInferenceEvents, ...run.events], run, completed);
          if (vault) {
            byId("inference-progress").textContent = "Encrypting classification results…";
            const encrypted = await vaultCore.sealVault(next, vault.key, vault.salt, reader);
            if (active === generation) session = { ...vault, data: next, encrypted, briefDirty: false };
          } else sampleClassification = next;
          if (active === generation) {
            heldInferenceEvents = [];
            run.events = [];
            renderLibrary();
          }
        } catch {
          if (active === generation) {
            // Keep completed labels paired with their pending evaluations.
            // Retrying Save or Lock must not produce a history without tags.
            if (vault && (completed || qwen)) {
              session = {...vault,data:{...data,localInferenceEnabled:true,
                recordTags:run.tags,recordTagEngines:run.engines}};
            }
            heldInferenceEvents.push(...run.events);
            run.events = [];
            renderLibrary();
            status("The latest classification results are unsaved in this session. Retry Save encrypted vault before closing.", true);
            byId("inference-progress").textContent = "Classification results could not be saved.";
          }
        }
      }
      if (active === generation) {
        if (!heldInferenceEvents.length) {
          if (run.canceled || completed) {
            const summary = run.canceled ? "Classification stopped." : "Classification complete.";
            const skipped = run.skipped ? " " + run.skipped + " skipped (no message)." : "";
            const invalid = run.invalid ? " " + run.invalid + (run.invalid === 1 ? " invalid response" : " invalid responses") +
              " left existing tags unchanged." : "";
            const save = !vault ? " Sample results clear when you exit." : run.canceled && !qwen
              ? " Save the encrypted vault to keep its history." : " Save the encrypted vault to keep the results.";
            byId("inference-progress").textContent = summary + skipped + invalid + save;
            status(summary + skipped + invalid + save);
          } else byId("inference-progress").textContent = "Classification could not finish.";
        }
        inferenceRun = null;
        setBusy(false);
        if (workspaceTab === "classification") renderInferenceLog();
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
      session = { ...session, data: next, encrypted, briefDirty: false };
      status("Classification is off. Save the encrypted vault to keep this setting.");
    } catch (error) {
      if (active === generation) status(error.message, true);
    } finally {
      if (active === generation) setBusy(false);
    }
  }

  // Requesting a download is not evidence that the browser wrote the file.
  function requiresDiscard(mode) {
    return Boolean(lockedDraft && mode !== "resume" && ["dirty","requested"].includes(lockedSaveState));
  }

  function updateGate() {
    const mode = byId("action").value;
    byId("open-fields").hidden = mode !== "open";
    byId("vault-file").required = mode === "open";
    byId("confirm-fields").hidden = mode !== "create";
    byId("confirm").required = mode === "create";
    byId("authenticate-button").textContent = mode === "create" ? "Create vault" : "Unlock vault";
    const reminder = byId("locked-save-note");
    const needsSave = lockedDraft && ["dirty","new","requested"].includes(lockedSaveState);
    reminder.hidden = !needsSave;
    reminder.textContent = !needsSave ? "" : mode === "resume" ?
      "This encrypted session lasts only in this window. Resume and save or check your file before closing." :
      "Opening another vault replaces this session. Choose Resume this session first to keep unsaved work.";
    const discard = requiresDiscard(mode);
    byId("discard-session").hidden = !discard;
    byId("discard-confirmed").checked = false;
    byId("discard-confirmed").required = discard;
  }

  function setSampleMode(enabled) {
    browsingSample = enabled;
    sampleHome = enabled && typeof Continuity !== "undefined" ? Continuity.sample(sampleRecords) : null;
    sampleClassification = enabled ? { records: sampleHome?.records ?? sampleRecords } : null;
    byId("workspace-title").textContent = enabled ? "Sample dataset" : "Your personal dataset";
    for (const id of ["projects-tab", "import-panel", "vault-actions"]) byId(id).hidden = enabled;
    for (const id of ["sample-guide", "exit-sample"]) byId(id).hidden = !enabled;
  }

  function exploreSample() {
    if (session || busy || byId("share-reader").open) return;
    clearGate();
    setSampleMode(true);
    installer?.unlock();
    byId("gate").hidden = true;
    byId("workspace").hidden = false;
    renderLibrary();
    if (sampleHome) showWorkspaceTab("home");
    byId("workspace-title").focus();
  }

  const datasetSearch=DatasetSearch.attach(byId,"detail-text",localInference.topicLabels(),localInference.conversationKey,()=> {
    currentPage=currentPosition=0;
    renderLibrary();
  });
  const currentTopics=activity.topicPanel(byId,name=>{
    showWorkspaceTab("dataset");
    datasetSearch.openTopic(name);
  });

  function renderList() {
    const pages = Math.max(1, Math.ceil(filtered.length / perPage));
    currentPage = Math.min(currentPage, pages - 1);
    const visible = filtered.slice(currentPage * perPage, (currentPage + 1) * perPage);
    const buttons = visible.map(record => {
      const button = document.createElement("button");
      button.type = "button";
      const meta = document.createElement("span");
      meta.className = "result-meta";
      meta.textContent = [activity.topics.get(classificationData(),record)!==null ? "Corrected" : "", DatasetSearch.speaker(record),
        record.relativePath || record.sourceName].filter(Boolean).join(" · ") + " · ";
      const snippet = document.createElement("span");
      snippet.className = "result-snippet";
      const reason=datasetSearch.snippet(record,snippet);
      if (reason) {
        const why=document.createElement("span");
        why.className="ds-reason";
        why.textContent=reason;
        button.append(why);
      }
      button.append(meta,snippet);
      button.setAttribute("aria-pressed","false");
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
      label.textContent = DatasetSearch.speaker(record);
      const name = document.createElement("strong");
      name.textContent = record.relativePath;
      const snippet = document.createElement("span");
      snippet.className = "spatial-card-snippet";
      const reason=datasetSearch.snippet(record,snippet);
      if (reason) name.textContent=reason;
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

  function refreshAfterProjectEdit(focusRecord) {
    const current = selectedRecord;
    renderLibrary();
    if (current && filtered.includes(current)) showRecord(current, workspaceTab === "dataset" && current === focusRecord);
  }

  function renderLibrary(retain) {
    const records = libraryRecords();
    if (!records) return;
    const projects = new Map(localInference.projectList(continuityData()).map(project => [project.id, project.name]));
    const data=classificationData(), manualOnly=byId("only-corrections").checked;
    const corrected=data?.manualTopics ? Object.keys(data.manualTopics).length : 0;
    byId("correction-count").textContent="("+corrected.toLocaleString()+")";
    filtered=datasetSearch.filter(records,
      r=>activity.topics.get(data,r) ?? modelTopics(data,r),
      r=>projectNamesForRecord(r,projects),
      r=>!manualOnly || activity.topics.get(data,r)!==null,manualOnly);
    const keep = retain ? filtered.indexOf(retain) : -1;
    if (keep>=0) {
      currentPage=Math.floor(keep/perPage);
      currentPosition=keep;
    }
    const count = records.length.toLocaleString() + (records.length === 1 ? " interaction" : " interactions");
    byId("summary").textContent = browsingSample ? count + " · Fictional conversations" : count;
    const summary=byId("empty");
    if (byId("clear-search").hidden) {
      summary.textContent=records.length ? "" : "Import a transcript to see its messages here.";
    } else if (filtered.length) {
      summary.textContent=filtered.length.toLocaleString()+(filtered.length===1 ? " matching interaction." : " matching interactions.");
    } else {
      summary.textContent=datasetSearch.emptyHint || (manualOnly
        ? "No corrections match. Clear My corrections to see other messages."
        : "No matches. Try another word or clear the search.");
    }
    updateView(view);
    if (view === "spatial") renderSpatial();
    else renderList();
    if (keep>=0) showRecord(retain,false);
  }

  function changeView(next) {
    if (!libraryRecords() || next === view) return;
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
    if (!libraryRecords() || view !== "spatial" || index < 0 || index >= filtered.length) return;
    currentPosition = index;
    renderSpatial(focusCard);
  }

  function renderRecordProjects(record) {
    const data = session?.data;
    const projects = record && data ? localInference.projectList(data) : [];
    const included = record && data ? projectMembership(data).get(localInference.conversationKey(record)) ?? [] : [];
    const names = projects.filter(project => included.includes(project.id)).map(project => project.name);
    byId("detail-projects").hidden = !names.length;
    byId("detail-projects").textContent = names.map(name => "Project: " + name).join(" · ");
    const picker = byId("add-to-project");
    byId("new-record-project").hidden = !record || !data;
    byId("add-scope").textContent = projects.length ?
      "Includes the whole conversation (" + conversationSize(data,record) + ")." : "";
    const open = byId("open-record-project");
    const target = included.includes(pendingProject) ? pendingProject : included[0];
    open.hidden = !target;
    open.dataset.project = target || "";
    open.textContent = target && names.length > 1 ?
      "Open " + projects.find(item => item.id === target).name + " on Home" : "Open on Home";
    picker.hidden = projects.length === 0;
    picker.open = false;
    byId("library-projects").replaceChildren(...projects.map(project => {
      const button = document.createElement("button");
      button.type = "button";
      button.disabled = included.includes(project.id);
      button.textContent = project.name + (button.disabled ? " · Included" : "");
      button.addEventListener("click", () => editProjectEvidence(project, record, "include"));
      return button;
    }));
  }

  function showRecord(record, focus = true) {
    selectedRecord = record;
    byId("detail").hidden = !record;
    byId("detail-title").textContent = record ? DatasetSearch.speaker(record) + " · " + record.relativePath : "";
    datasetSearch.detail(record);
    if (view==="list") {
      const buttons=byId("results").querySelectorAll("button");
      for (let i=0;i<buttons.length;i++) {
        buttons[i].setAttribute("aria-pressed",String(filtered[currentPage*perPage+i]===record));
      }
    }
    const tags = record ? tagsForRecord(record) : [];
    byId("detail-tags").hidden = !tags.length;
    const data=classificationData();
    const corrected=activity.topics.get(data,record)!==null;
    byId("detail-tags").textContent = (corrected ? "Your correction · " : "") + tags.join(" · ");
    const prior=record && modelTopics(data,record);
    byId("detail-topic-model").hidden=!corrected;
    byId("detail-topic-model").textContent=corrected ?
      "Last model result · " + (prior ? prior.join(" · ") || "Unclassified" : "No result yet") : "";
    renderRecordProjects(record);
    if (record && focus) {
      byId("detail-title").focus();
      datasetSearch.reveal();
    }
  }

  function modelTopics(data,record) {
    return hasTags(data?.recordTags,record) ? data.recordTags[record.id].filter(value=>typeof value==="string") : null;
  }

  function tagsForRecord(record) {
    const data=classificationData();
    const labels=activity.topics.get(data,record) ?? modelTopics(data,record);
    return labels ? labels.length ? labels : ["Unclassified"] : [];
  }

  function editTopics() {
    const record=selectedRecord, before=classificationData(), owner=session, active=generation;
    if (busy || !record || !before || !libraryRecords()?.includes(record)) return;
    const temporary=browsingSample;
    // Corrections on the full fictional library live only until the sample closes.
    const data=temporary ? {...before,records:libraryRecords()} : before;
    activity.topics.open({data,record,model:modelTopics(before,record),labels:localInference.topicLabels(),temporary,
      commit:async next=>{
        const current=()=>active===generation && before===classificationData() && owner===session && selectedRecord===record;
        if (!current() || busy) throw new Error("The message changed.");
        setBusy(true);
        try {
          if (temporary) {
            sampleClassification={...next,records:before.records};
          } else {
            const encrypted=await vaultCore.sealVault(next,owner.key,owner.salt,reader);
            if (!current()) throw new Error("The message changed.");
            session={...owner,data:next,encrypted,briefDirty:false};
          }
          renderLibrary(record);
          const changed=activity.topics.get(next,record)===null ? "Model result restored." : "Topic correction applied.";
          status(changed + (selectedRecord ? "" : " This message no longer matches your filter.") +
            (temporary ? " Clears on exit." : " Save the encrypted vault to keep the change."));
        } finally {
          if (active===generation) setBusy(false);
        }
      }
    });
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
        saveStates.set(session,"requested");
        refreshSaveState();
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
      if (session?.encrypted === preview.ownerCopy) {
        saveStates.set(session,"verified");
        refreshSaveState();
      }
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
    // Hiding an already locked window must not increment the generation and
    // invalidate the only pending encrypted copy. Page unload still clears it.
    if (retainDraft && sealingLockedDraft) {
      clearGate();
      return;
    }
    verifyingCopy++;
    byId("verify-vault-file").value = "";
    closeRecordProject();
    matchesView?.clear();
    activity.topics.close();
    byId("only-corrections").checked=false;
    byId("correction-count").textContent="";
    pendingProject = null;
    cancelRevision?.();
    continuityView?.clear();
    continuityView=null;
    sampleHome=null;
    setSampleMode(false);
    const previous = session;
    const pending = retainDraft && previous ? [...heldInferenceEvents, ...(inferenceRun?.events ?? [])] : [];
    const completed = Boolean(inferenceRun?.saving && inferenceRun.completed === inferenceRun.total);
    const history = pending.length ? classificationSnapshot(previous.data, pending, inferenceRun, completed) : previous?.data;
    generation += 1;
    const lockGeneration = generation;
    if (previous) {
      lockedDraft = retainDraft ? previous.encrypted : null;
      lockedSaveState = retainDraft ? saveState() : null;
    }
    session = null;
    briefView?.clear();
    availableHistories = {};
    checkingHistories = false;
    for (const input of sourceInputs) input.checked = false;
    byId("ai-history-status").textContent = "";
    cancelLocalInference();
    installer?.lock();
    currentTopics.clear();
    activity?.clear();
    byId("model-activity").removeAttribute("data-live");
    byId("classification-engine").value = "statistical";
    byId("classification-model").value = "";
    classificationError = "";
    inferenceRun = null;
    heldInferenceEvents = [];
    byId("classification-run").hidden = true;
    byId("inference-progress").textContent = "";
    byId("classification-progress").value = 0;
    showWorkspaceTab("dataset");
    resetProjectForm();
    projectEvidence = activeConversation = null;
    byId("project-evidence-search").value = "";
    if (byId("project-conversation").open) byId("project-conversation").close();
    renderConversation();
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
    // Rebuilding a derived brief index changes no evidence or edits. Until
    // the requested download is verified retain the exact ciphertext the user
    // was given. A cache can be rebuilt, their downloaded bytes cannot.
    sealingLockedDraft = pending.length > 0 ||
      Boolean(retainDraft && previous?.briefDirty && lockedSaveState !== "requested");
    setBusy(sealingLockedDraft);
    clearGate();
    byId("transcripts").value = "";
    datasetSearch.clear();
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
    if (sealingLockedDraft) {
      vaultCore.sealVault(history, previous.key, previous.salt, reader).then(encrypted => {
        if (generation === lockGeneration) {
          lockedDraft = encrypted;
          if (pending.length) lockedSaveState = "dirty";
          updateGate();
        }
      }).catch(() => {
        if (generation === lockGeneration) status("Vault locked. The latest local analysis could not be encrypted.", true, true);
      }).finally(() => {
        if (generation === lockGeneration) {
          sealingLockedDraft = false;
          setBusy(false);
        }
      });
    }
  }

  async function authenticate(event) {
    event.preventDefault();
    if (busy || browsingSample || session) return;
    const mode = byId("action").value;
    if (requiresDiscard(mode) && !byId("discard-confirmed").checked) {
      status("Resume and save the current session or confirm that you want to replace it.",true,true);
      return;
    }
    const attempt = ++generation;
    const file = byId("vault-file").files[0];
    const confirmation = byId("confirm").value;
    let passphrase = byId("passphrase").value;
    clearGate();
    setBusy(true);
    status(mode === "create" ? "Creating vault…" : "Unlocking vault…", false, true);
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
      // Unlocking a session does not change its contents. Keep the exact
      // ciphertext so an earlier download can still be checked after lock.
      const encrypted = mode === "resume" ? lockedDraft : await vaultCore.sealVault(opened.data, opened.key, opened.salt, reader);
      if (attempt !== generation) return;
      session = { ...opened, encrypted };
      saveStates.set(session,mode === "create" ? "new" : mode === "resume" ? lockedSaveState || "dirty" : "opened");
      installer?.unlock();
      lockedDraft = null;
      lockedSaveState = null;
      byId("locked-save-note").textContent = "";
      byId("locked-save-note").hidden = true;
      byId("discard-confirmed").checked = false;
      byId("discard-confirmed").required = false;
      byId("discard-session").hidden = true;
      byId("gate").hidden = true;
      byId("workspace").hidden = false;
      byId("lock").hidden = false;
      status(mode === "create" ? "Vault created. Import a transcript, then save your encrypted vault." : "");
      renderLibrary();
      if (typeof ContinuityView !== "undefined") showWorkspaceTab("home");
      detectAISources(true);
      byId("workspace-title").focus();
    } catch (error) {
      if (attempt === generation) status(error.message, true, true);
    } finally {
      passphrase = "";
      if (attempt === generation) byId("discard-confirmed").checked = false;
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

  // Keep the import transactional. A review never writes to the original file.
  // Lock and Escape abandon the whole batch, including earlier staged choices.
  let cancelRevision = null;
  function reviewRevision(previous, incoming, allowReplace) {
    return new Promise(resolve => {
      const dialog = document.createElement("dialog");
      dialog.className = "share-dialog revision";
      dialog.setAttribute("aria-labelledby","revision-title");
      const element = (tag,text) => {
        const node = document.createElement(tag);
        node.textContent = text;
        return node;
      };
      const title = element("h2","Review a changed message");
      title.id = "revision-title";
      const heading = element("p",previous.sourceName+" · "+previous.relativePath+" · "+previous.role);
      const help = element("p",allowReplace ?
        "The same note or message ID has different text. Replacing it keeps your project choices and clears the old classification. The original file stays untouched." :
        "Several versions share this ID. Keep the stored messages or import a separate copy.");
      help.className = "hint";
      const columns = element("div","");
      columns.className = "share-grid";
      for (const [label,record] of [["In your vault",previous],["Incoming",incoming]]) {
        const column = element("section","");
        const body = element("pre",record.text);
        body.tabIndex = 0;
        body.setAttribute("aria-label",label);
        column.append(element("h3",label),body);
        columns.append(column);
      }
      const controls = element("div","");
      controls.className = "gate-actions";
      const finish = choice => {
        if (cancelRevision !== cancel) return;
        cancelRevision = null;
        dialog.close();
        dialog.replaceChildren();
        dialog.remove();
        resolve(choice);
      };
      const cancel = () => finish("cancel");
      for (const [id,label] of [["skip","Keep stored"],["both","Keep both"],["replace","Use new version"],["cancel","Cancel import"]]) {
        if (id==="replace" && !allowReplace) continue;
        const button = element("button",label);
        button.type = "button";
        button.dataset.choice = id;
        button.addEventListener("click",()=>finish(id));
        controls.append(button);
      }
      dialog.append(title,heading,help,columns,controls);
      dialog.addEventListener("cancel",event=>{ event.preventDefault(); cancel(); });
      cancelRevision = cancel;
      document.body.append(dialog);
      dialog.showModal();
      controls.firstChild.focus();
    });
  }

  function clearReplacedAnalysis(data, replaced) {
    if (!replaced.size) return data;
    const next = {...data, projectBriefCache:undefined};
    for (const field of ["recordTags","recordTagEngines","recordProjects","manualTopics"]) {
      if (!next[field]) continue;
      next[field] = {...next[field]};
      for (const id of replaced) delete next[field][id];
    }
    if (next.inferenceEvents) next.inferenceEvents=next.inferenceEvents.filter(event=>!replaced.has(event.recordID));
    // Conversation-level approvals remain in force. Prune inferred links that
    // disappeared with the former text before rebuilding any reviewed counts.
    const updated = next.projectMatching && typeof ProjectMatch!=="undefined" ? ProjectMatch.prune(next) : next;
    return typeof Continuity==="undefined" ? updated : Continuity.prune(updated);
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
      const revisionIndex = new Map(), replaced = new Set();
      let retained = 0;
      function anchorKey(record) {
        return JSON.stringify([record.sourceID.toLowerCase(),record.relativePath,record.role,record.importAnchor]);
      }
      function indexRevision(record) {
        if (!record.importAnchor) return;
        const key=anchorKey(record);
        if (!revisionIndex.has(key)) revisionIndex.set(key,[]);
        revisionIndex.get(key).push(record.id);
      }
      // A legacy single-note import can be proven from its content-derived
      // record ID. Never infer a message match from position, timestamp or title.
      const noteKey = r => JSON.stringify([r.sourceID.toLowerCase(),r.relativePath]);
      const legacyNotes=new Map();
      for (const record of data.records) {
        indexRevision(record);
        if (record.role === "transcript" && !record.importAnchor && record.id.startsWith("portable:")) {
          const key=noteKey(record);
          legacyNotes.set(key,legacyNotes.has(key) ? null : record);
        }
      }
      let added = 0, duplicates = 0, unchanged = 0, hintsAdded = 0;
      let sourcesChanged = false;
      let fingerprintsChanged = false;
      let limit = null;
      let room;
      const fit = value => {
        if (!approvedSources.length) return true;
        room ??= vaultCore.maxDocument * 2 / 3 - vaultCore.jsonSize({ ...data, projectBriefCache: undefined }) - 1024;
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
        const originalPath = relativePath;
        for (const { text, role, timestamp, key, sourceKind, stable, entryID } of parsed.messages) {
          const relativePath = entryID ? originalPath + " · entry " + entryID : originalPath;
          let identity = isAutomatic && kind !== "codex" ? relativePath : relativePath.split("/").at(-1);
          if (folderName) identity = path + "/" + relativePath;
          if (isAutomatic && kind === "geminiCLI") identity = identity.replace(/\.jsonl?$/i, "");
          const id = await vaultCore.recordID(sourceKind, identity, { text, role, key });
          if (active !== generation) return;
          const anchor = stable ? await vaultCore.recordID(sourceKind, identity, { text:"", role, key }) : null;
          if (active !== generation) return;
          const prior = records.get(id);
          if (prior && prior.text===text && prior.role===role) {
            const hint = (parsed.projectHint && !prior.projectHint) || (parsed.mixedWorkspace && prior.projectHint);
            if (source && prior.sourceID===source.id && prior.relativePath===relativePath &&
                (hint || (anchor && !prior.importAnchor)) && fit([parsed.projectHint,anchor])) {
              const updated={...prior,...(hint ? {projectHint:parsed.projectHint}:{}),...(anchor ? {importAnchor:anchor}:{})};
              records.set(id,updated);
              if (anchor && !prior.importAnchor) indexRevision(updated);
              if (hint) hintsAdded++;
              sourcesChanged = true;
            }
            duplicates++;
            continue;
          }
          const target = source ?? makeTranscriptSource(kind, path, isAutomatic, folderName);
          const record = { id:prior ? crypto.randomUUID() : id, sourceID:target.id, sourceName:target.name, relativePath, text, role, timestamp,
            ...(parsed.projectHint ? {projectHint:parsed.projectHint}:{}), ...(anchor ? {importAnchor:anchor}:{}) };
          if (anchor && source) {
            const group = revisionIndex.get(anchorKey(record)) ?? [];
            const legacy = role === "transcript" && !group.length && legacyNotes.get(noteKey(record));
            if (legacy && legacy.id===await vaultCore.recordID(sourceKind,identity,{key,role,text:legacy.text})) {
              if (active!==generation) return;
              const restored={...legacy,importAnchor:anchor};
              records.set(legacy.id,restored);
              revisionIndex.set(anchorKey(record),group);
              group.push(legacy.id);
              sourcesChanged=true;
            }
            if (active!==generation) return;
            const stored = group.map(key=>records.get(key));
            if (stored.some(item=>item.text===text)) { duplicates++; continue; }
            if (stored.length) {
              const old = stored.at(-1);
              const choice = await reviewRevision(old,record,stored.length===1);
              if (active !== generation) return;
              if (choice==="cancel") { status("Import canceled. Your vault has not changed."); return; }
              if (choice==="skip") { retained++; continue; }
              if (choice==="replace") {
                const updated={...old,...record,id:old.id};
                records.set(old.id,updated);
                replaced.add(old.id);
                continue;
              }
            }
          }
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
          records.set(record.id, record);
          indexRevision(record);
          added += 1;
        }
        remember(fingerprint);
      }
      const changed = added > 0 || hintsAdded > 0 || sourcesChanged || fingerprintsChanged || replaced.size>0;
      if (changed) {
        const next = clearReplacedAnalysis({ ...data, records: Array.from(records.values()), sources },replaced);
        if (fingerprintsChanged) next.historyFingerprints = Array.from(fingerprints).slice(-vaultCore.limits.records);
        const encrypted = await vaultCore.sealVault(next, session.key, session.salt, reader);
        if (active !== generation) return;
        session = { ...session, data: next, encrypted, briefDirty: false };
        if (replaced.size) heldInferenceEvents=heldInferenceEvents.filter(event=>!replaced.has(event.recordID));
        activity?.clear();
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
      status("Imported " + added.toLocaleString() + (added === 1 ? " interaction." : " interactions.") + duplicateNote + note +
        (replaced.size ? " Updated "+replaced.size+" in place." : "") + (retained ? " Kept "+retained+" stored versions." : "") +
        (hintsAdded ? " Updated project hints for " + hintsAdded + "." : "") + unchangedNote + limitNote + (changed ? " Save the encrypted vault to keep this import." : ""));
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
      if (heldInferenceEvents.length || session.briefDirty) {
        const { data, key, salt } = session;
        const next = heldInferenceEvents.length ?
          { ...data, inferenceEvents: [...savedInferenceEvents(data), ...heldInferenceEvents] } : data;
        const encrypted = await vaultCore.sealVault(next, key, salt, reader);
        if (active !== generation) return;
        session = { ...session, data: next, encrypted, briefDirty: false };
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
            if (active !== generation) { await writer.abort(); return; }
            await writer.write(blob);
            if (active !== generation) { await writer.abort(); return; }
            await writer.close();
          } catch (error) {
            await writer.abort().catch(() => {});
            throw error;
          }
          if (active === generation) {
            saveStates.set(session,"written");
            status("Saved the encrypted vault. To edit it again, choose Open a saved vault and select your file.");
          }
          return;
        }
      }
      if (active !== generation) return;
      downloadLocal(blob);
      saveStates.set(session,"requested");
      status("Check saved copy lets you select the downloaded index.html to confirm it contains your latest changes.");
    } catch (error) {
      if (active === generation) {
        status(error.name === "AbortError" ? "Save canceled." : "The encrypted vault could not be saved.", error.name !== "AbortError");
      }
    } finally {
      if (active === generation) setBusy(false);
    }
  }

  updateGate();
  byId("explore-sample").addEventListener("click", exploreSample);
  byId("exit-sample").addEventListener("click", () => {
    if (!browsingSample) return;
    const mode = byId("action").value;
    lock("");
    byId("action").value = mode;
    updateGate();
    byId("explore-sample").focus();
  });
  byId("sample-search").addEventListener("click", () => {
    if (!browsingSample) return;
    showWorkspaceTab("dataset");
    datasetSearch.clear();
    const search = byId("search");
    search.value = "watering";
    currentPage = currentPosition = 0;
    renderLibrary();
    search.focus();
  });
  byId("sample-brief").addEventListener("click", () => {
    if (!browsingSample || session || busy) return;
    const project = { id: "garden", name: "Community garden", description: "Watering schedule, volunteers, tool shed and seed swap" };
    const included = Object.fromEntries(sampleRecords.map(record => [localInference.conversationKey(record), true]));
    openBrief({ projects: [project], records: sampleRecords, projectEvidenceOverrides: { [project.id]: included } }, project);
  });
  byId("sample-match").addEventListener("click", () => {
    if (!browsingSample || session || busy || !sampleHome || !matchesView) return;
    matchesView.open({
      project:sampleHome.projects[0], data:sampleHome, get:()=>sampleHome,
      temporary:true, sample:true, lock:()=>byId("exit-sample").click(),
      commit:async(before,after)=>{
        if (session || !browsingSample || sampleHome!==before || busy) throw new Error("The sample has changed.");
        sampleHome=Continuity.prune(after);
        continuityView?.clear();
        refreshAfterProjectEdit();
      }
    });
  });
  byId("sample-discovery").addEventListener("click", () => {
    if (!browsingSample || session || busy) return;
    briefView ??= ProjectBriefView(byId("brief-dialog"), rememberBrief);
    briefView.discover(ProjectDiscovery.sample());
  });
  byId("read-conversation").addEventListener("click", () => openConversation(selectedRecord, true));
  byId("edit-topics").addEventListener("click",editTopics);
  byId("only-corrections").addEventListener("change",()=>{
    currentPage=0;
    currentPosition=0;
    renderLibrary();
  });
  byId("action").addEventListener("change", () => { clearGate(); updateGate(); });
  panel.addEventListener("submit", authenticate);
  aiForm.addEventListener("submit", importAISources);
  aiForm.addEventListener("change", renderAISources);
  byId("detect-ai").addEventListener("click", () => detectAISources());
  byId("importer").addEventListener("submit", importTranscripts);
  byId("save").addEventListener("click", save);
  for (const tab of ["home", "dataset", "classification", "projects"]) {
    byId(tab + "-tab").addEventListener("click", () => showWorkspaceTab(tab));
  }
  byId("project-form").addEventListener("submit", saveProject);
  byId("new-record-project").addEventListener("click",beginRecordProject);
  byId("open-record-project").addEventListener("click",()=>openProject(byId("open-record-project").dataset.project));
  byId("record-project-form").addEventListener("submit",saveProject);
  byId("record-project-cancel").addEventListener("click",closeRecordProject);
  byId("record-project").addEventListener("cancel",event=>{
    event.preventDefault();
    if (!busy) closeRecordProject();
  });
  byId("verify-vault").addEventListener("click",()=>byId("verify-vault-file").click());
  byId("verify-vault-file").addEventListener("change",verifySavedCopy);
  byId("discover-projects").addEventListener("click", () => {
    if (!session || busy) return;
    briefView ??= ProjectBriefView(byId("brief-dialog"), rememberBrief);
    briefView.discover(session.data);
  });
  byId("project-cancel").addEventListener("click", resetProjectForm);
  function changeProjectEvidencePage(step) {
    if (!projectEvidence) return;
    projectEvidence.page = step ? Math.max(0, projectEvidence.page + step) : 0;
    renderProjectEvidence();
  }
  byId("project-evidence-search").addEventListener("input", () => changeProjectEvidencePage(0));
  byId("project-evidence-mode").addEventListener("change", () => changeProjectEvidencePage(0));
  byId("project-evidence-previous").addEventListener("click", () => changeProjectEvidencePage(-1));
  byId("project-evidence-next").addEventListener("click", () => changeProjectEvidencePage(1));
  function changeConversationPage(step) {
    if (!activeConversation) return;
    activeConversation.page = Math.max(0, activeConversation.page + step);
    renderConversation();
    byId("project-conversation-title").focus();
  }
  byId("project-conversation-close").addEventListener("click", () => byId("project-conversation").close());
  byId("project-conversation").addEventListener("close", () => {
    if (byId("project-conversation").open) return;
    activeConversation = null;
    renderConversation();
  });
  byId("project-conversation-previous").addEventListener("click", () => changeConversationPage(-1));
  byId("project-conversation-next").addEventListener("click", () => changeConversationPage(1));
  byId("inference-log-previous").addEventListener("click", () => {
    inferenceLogPage = Math.max(0, inferenceLogPage - 1);
    renderInferenceLog();
  });
  byId("inference-log-next").addEventListener("click", () => {
    inferenceLogPage += 1;
    renderInferenceLog();
  });
  function resetClassificationChoice() {
    if (busy) return;
    classificationError = "";
    byId("classification-run").hidden = true;
    if (!usingQwen()) byId("classification-model").value = "";
    refreshInferenceControls();
  }
  installer?.mount(byId("classification-installer"), installed => {
    if (installed) {
      byId("classification-model").value = "";
      classificationError = "";
    }
    refreshInferenceControls();
  });
  byId("model-activity").addEventListener("click", () => activity.open());
  activity?.configure(() => {
    if (!classificationData() || busy) return;
    byId("classification-engine").value = "qwen";
    resetClassificationChoice();
    showWorkspaceTab("classification");
    const target = installer?.file ? byId("classify-one") : installer && byId("classification-installer").querySelector(".install-model");
    (target || byId("classification-model")).focus();
  }, {
    run: () => inferenceRun,
    history: historyParts,
    data: classificationData,
    labels: localInference.topicLabels(),
    onLogChange: () => { if (workspaceTab==="classification") renderCoverage(); },
    pause: toggleInferencePause,
    stop: cancelLocalInference,
    evaluations: () => {
      if (!classificationData()) return;
      showWorkspaceTab("classification");
      byId("inference-log-entries").querySelector("button")?.focus();
    },
  });
  byId("classification-engine").addEventListener("change", resetClassificationChoice);
  byId("classification-model").addEventListener("change", resetClassificationChoice);
  byId("forget-classification-model").addEventListener("click", () => {
    byId("classification-model").value = "";
    resetClassificationChoice();
    byId("classification-model").focus();
  });
  byId("classify-one").addEventListener("click", () => runLocalInference("one"));
  byId("reclassify-all").addEventListener("click", () => runLocalInference("all"));
  byId("enable-inference").addEventListener("click", () => runLocalInference());
  byId("tag-new-records").addEventListener("click", () => runLocalInference());
  byId("disable-inference").addEventListener("click", disableLocalInference);
  byId("pause-inference").addEventListener("click", toggleInferencePause);
  byId("cancel-inference").addEventListener("click", cancelLocalInference);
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
    if (document.hidden && (session || busy || browsingSample)) lock("Vault locked while this window was hidden.");
  });
  window.addEventListener("pagehide", () => {
    closeShareReader();
    lock(undefined, false);
    lockedDraft = null;
    lockedSaveState = null;
    byId("action").querySelector('[value="resume"]').hidden = true;
    byId("action").value = "create";
    updateGate();
  });
  window.addEventListener("dragover", event => event.preventDefault());
  window.addEventListener("drop", event => event.preventDefault());
})();
