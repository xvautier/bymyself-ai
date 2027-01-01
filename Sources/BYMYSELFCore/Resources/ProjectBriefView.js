"use strict";

// Render a validated exact source using the same paging and contextual roles
// for briefs, project discovery, and project classification.
function ProjectSourceView(dialog) {
  const dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

  function node(tag, className, text) {
    const element = document.createElement(tag);
    element.className = className;
    if (text != null) element.textContent = text;
    return element;
  }

  function button(className, text, action) {
    const control = node("button", className, text);
    control.type = "button";
    control.addEventListener("click", action);
    return control;
  }

  function when({ timestamp }) {
    return Number.isFinite(timestamp) && Number.isFinite(new Date(timestamp).getTime()) ? dates.format(timestamp) : "";
  }

  function metadata({ role, sourceName, timestamp, text }, includeDate = true) {
    const speaker = role === "user" ? "User" : role === "assistant" ? "Assistant" : "Transcript";
    const review = typeof text === "string" && ProjectBriefEngine.isReview(text);
    return [speaker, review && "Review history", sourceName, includeDate && (when({ timestamp }) || "Undated")]
      .filter(Boolean).join(" · ");
  }

  function showSource({ record, conversation, start, end }, number, brief, trigger, backLabel) {
    const selected = conversation.indexOf(record);
    const source = node("div", "brief-context");
    const bar = node("div", "brief-toolbar");
    const back = button("brief-back", backLabel, () => {
      source.remove();
      brief.hidden = false;
      trigger.focus();
    });
    const filename = node("span", "brief-file", record.relativePath || record.sourceName);
    bar.append(back, node("strong", "brief-label", "Source [" + number + "]"));
    if (filename.textContent.length > 38) {
      const path = node("details", "brief-path");
      path.append(node("summary", "", "Source path"), filename);
      bar.append(path);
    } else bar.append(filename);
    if (ProjectBriefEngine.isReview(record.text)) {
      bar.append(node("p", "brief-history-note", "Review history · " + (when(record) || "Undated") +
        ". The original may be older."));
    }
    const body = node("div", "brief-scroll");
    const paging = node("div", "brief-paging");
    const previous = button("", "Earlier", () => display(first - 3));
    const next = button("", "Later", () => display(first + 3));
    const jump = button("", "Jump to quote", () => display(selected - 1, true));
    paging.append(previous, jump, next);
    source.append(bar, body, paging);
    brief.hidden = true;
    dialog.append(source);

    // Keep the cited turn beside its neighbours even when the thread is long.
    let first;
    function display(index, highlight = false) {
      first = Math.max(0, Math.min(index, conversation.length - 3));
      previous.disabled = first === 0;
      next.disabled = first + 3 >= conversation.length;
      body.replaceChildren();
      let quote;
      conversation.slice(first, first + 3).forEach((message, offset) => {
        const heading = node("h3", "brief-meta", "Message " + (first + offset + 1) +
          " of " + conversation.length + " · " + metadata(message));
        const text = node("p", "brief-message");
        if (message === record) {
          quote = node("mark", "", record.text.slice(start, end));
          quote.tabIndex = -1;
          text.append(record.text.slice(0, start), quote, record.text.slice(end));
        } else {
          text.textContent = message.text;
        }
        body.append(heading, text);
      });
      body.scrollTop = 0;
      const target = highlight ? quote : body.firstElementChild;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: highlight ? "center" : "start" });
    }
    display(selected - 1, true);
  }

  return { node, button, metadata, when, showSource };
}

// Shared by the local app and the read-only vault. Only the open dialog holds a brief.
function ProjectBriefView(dialog, onBuilt) {
  const labels = {
    instruction: "Instruction", proposal: "Proposal", report: "Reported outcome",
    question: "Question", context: "Context",
  };
  const decisions = { direction: "Direction", decision: "Decision", reversal: "Change of plan" };
  const { node, button, metadata, when, showSource } = ProjectSourceView(dialog);
  let controller;

  function count(n, noun) {
    return n.toLocaleString() + " " + noun + (n === 1 ? "" : "s");
  }

  function updateSummary({ first, added, changed, reused, removed }) {
    if (first) return "First brief · " + count(added, "message") + " analyzed";
    if (!(added || changed || removed)) return count(reused, "message") + " reused";
    return ["Project messages", reused.toLocaleString() + " reused", added.toLocaleString() + " new",
      changed.toLocaleString() + " changed", removed.toLocaleString() + " removed"].join(" · ");
  }

  function sourceKey({ key, recordID, start, end }) {
    return JSON.stringify([key, recordID, start, end]);
  }

  function clear() {
    controller?.abort();
    controller = null;
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
  }
  dialog.addEventListener("close", () => {
    if (!dialog.open) clear();
  });

  function narrativePanel(result, signal, sourceButton, invalidateSource, title) {
    const panel = node("section", "brief-draft");
    const evidence = new Map();
    for (const group of [...result.timeline, ...result.highlights]) {
      for (const citation of group.sources) evidence.set(sourceKey(citation), citation);
    }
    if (!evidence.size || typeof ProjectNarrative === "undefined") {
      panel.append(node("p", "brief-meta", !evidence.size
        ? "Add conversations with source passages to this project before generating a narrative."
        : "Local narrative generation is unavailable in this edition. You can still read the highlights and timeline."));
      return { panel, leave() {} };
    }

    const installer = typeof ModelInstaller === "undefined" ? null : ModelInstaller;
    const install = node("fieldset", "model-installer");
    install.id = "brief-installer";
    install.setAttribute("aria-label", "Install local model");
    const file = node("input", "brief-model");
    file.id = "brief-model";
    file.type = "file"; // Model stores may use an extensionless filename.
    const label = node("label", "brief-model-label", "Or choose another file for this draft");
    label.htmlFor = file.id;
    const help = node("p", "brief-meta",
      "Qwen2.5 1.5B Instruct · Q4_K_M GGUF · about 940 MiB. Install once to use it for classification and narratives.");
    help.id = "brief-model-help";
    file.setAttribute("aria-describedby", help.id);
    const actions = node("div", "brief-model-actions");
    const generate = button("brief-generate", "Generate narrative", run);
    const cancel = button("brief-cancel", "Cancel", () => {
      reset();
      state.textContent = installer?.file ? "Generation canceled." : "Generation canceled. Choose a model to try again.";
      file.focus();
    });
    const clearDraft = button("brief-unload", "Clear draft", () => {
      reset();
      activity?.closeBrief();
      file.focus();
    });
    const progress = node("progress", "brief-progress");
    progress.setAttribute("aria-label", "Narrative generation");
    const state = node("p", "brief-model-status");
    state.setAttribute("role", "status");
    const draft = node("div", "brief-output");
    actions.append(generate, cancel, clearDraft);
    const activity = typeof ModelActivity === "undefined" ? null : ModelActivity;
    if (activity) actions.append(button("brief-activity", "Model Activity", activity.open));
    panel.append(node("p", "brief-stats", "Draft a narrative from project passages"),
      node("p", "brief-meta", "Generation runs offline on this device. No account is needed. Closing the brief clears the draft."),
      help, install, label, file, actions, progress, state, draft);

    // Only the finished draft survives a view change. The driver releases its
    // model on completion or abort. Drop the file selection in either case.
    let job;
    function reset(keepSelection = false) {
      invalidateSource();
      const running = job;
      job = null;
      running?.abort();
      if (!keepSelection) file.value = "";
      generate.disabled = !keepSelection && !installer?.file;
      install.disabled = file.disabled = false;
      cancel.hidden = progress.hidden = true;
      clearDraft.hidden = !keepSelection;
      clearDraft.textContent = "Remove file";
      state.textContent = "";
      state.removeAttribute("data-error");
      draft.replaceChildren();
    }
    reset();
    file.addEventListener("change", () => reset(Boolean(file.files[0])));
    const unmount = installer?.mount(install, installed => {
      if (installed && !job) reset();
      generate.disabled = Boolean(job) || !(file.files[0] || installer.file);
    });
    signal.addEventListener("abort", () => { unmount?.(); reset(); activity?.closeBrief(); }, { once: true });

    async function run() {
      if (signal.aborted || job || !(file.files[0] || installer?.file)) return;
      reset(true);
      const active = new AbortController();
      job = active;
      install.disabled = file.disabled = generate.disabled = clearDraft.hidden = true;
      cancel.hidden = progress.hidden = false;
      function update(stage, completed, total) {
        if (active !== job) return;
        const writing = stage === "writing";
        const action = writing ? "Writing narrative" : stage === "reading" ? "Reading passages" : "Loading model";
        const fraction = total > 0 && Number.isFinite(completed) ? Math.min(1, completed / total) : null;
        if (fraction === null || writing) progress.removeAttribute("value");
        else progress.value = fraction;
        const detail = writing && completed > 0 ? count(completed, "token")
          : fraction === null ? "" : Math.floor(fraction * 100) + "%";
        state.textContent = action + (detail ? " · " + detail : "…");
      }
      update("loading");
      let paragraphs;
      const trace = activity?.start("narrative", title);
      active.signal.addEventListener("abort", () => trace?.finish("Canceled"), { once: true });
      try {
        const model = file.files[0] || await installer.resolve();
        if (active !== job) return;
        paragraphs = await ProjectNarrative.generate(model, result, active.signal, update, trace?.receive);
      } catch (error) {
        trace?.finish(error?.name === "AbortError" ? "Canceled" : "Failed", error?.message);
        if (active !== job) return;
        reset();
        if (error?.name !== "AbortError") {
          state.setAttribute("data-error", "true");
          state.textContent = error?.message || "Generation failed. Check the model file and try again.";
        }
        return;
      }
      if (active !== job) return;
      job = null;
      reset();
      // Use only the current brief's source objects and never interpret model text as markup.
      if (!Array.isArray(paragraphs) || !paragraphs.length || !paragraphs.every(p =>
        typeof p?.text === "string" && p.text.trim() && Array.isArray(p.sources) && p.sources.length &&
        p.sources.every(citation => citation && evidence.has(sourceKey(citation))))) {
        state.setAttribute("data-error", "true");
        trace?.finish("Rejected", "Draft failed citation checks.");
        state.textContent = "The model did not return a draft with valid sources. Review Highlights or try again.";
        return;
      }
      trace?.finish("Completed", count(paragraphs.length, "cited paragraph"));
      state.textContent = "AI draft from selected passages. Check each sentence against its sources. The model has been unloaded.";
      clearDraft.textContent = "Clear draft";
      clearDraft.hidden = false;
      for (const paragraph of paragraphs) {
        const references = node("div", "brief-references");
        for (const key of new Set(paragraph.sources.map(sourceKey))) {
          const citation = evidence.get(key);
          const link = sourceButton(citation);
          link.title = (ProjectBrief.isReviewSource(citation) ? "Review history · " : "") + metadata(citation);
          references.append(link);
        }
        draft.append(node("p", "brief-paragraph", paragraph.text), references);
      }
    }
    return { panel, leave() { if (job || file.files[0]) reset(); } };
  }

  function begin(data, name, discovery) {
    clear();
    controller = new AbortController();
    const { signal } = controller;
    const header = node("div", "brief-header");
    const title = node("h2", "", name);
    title.id = "brief-heading";
    const heading = node("div", "");
    heading.append(node("p", "brief-label", discovery ? "On this device" : "Project brief"), title);
    const close = button("brief-close", discovery ? "Close" : "Cancel", clear);
    header.append(heading, close);
    const brief = node("div", "brief-report");
    dialog.append(header, brief);
    dialog.showModal();
    const notice = node("p", "brief-warning");
    notice.setAttribute("role", "alert");
    let request = 0;
    // A passage keeps the same source number when switching between views.
    const numbers = new Map();

    function sourceNumber(citation) {
      const key = sourceKey(citation);
      if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
      return numbers.get(key);
    }

    function sourceButton(citation) {
      const number = sourceNumber(citation);
      const source = button("brief-source", "Source [" + number + "]", async () => {
        if (signal.aborted) return;
        const active = ++request;
        let passage;
        try {
          passage = await ProjectBrief.resolve(citation, data);
        } catch {
          passage = null;
        }
        if (signal.aborted || !dialog.open || active !== request) return;
        if (!passage) {
          notice.textContent = "Source [" + number + "] is unavailable. " +
            (discovery ? "Analyze the projects again." : "Rebuild the brief to check the current evidence.");
          notice.scrollIntoView({ block: "nearest" });
          return;
        }
        notice.textContent = "";
        const label = discovery ? "Back to discovery" : source.closest?.(".brief-references") ? "Back to narrative" : "Back to brief";
        showSource(passage, number, brief, source, label);
      });
      if (ProjectBrief.isReviewSource(citation)) {
        source.append(node("span", "brief-review", "Review history"));
      }
      return source;
    }

    function invalidate(resetNumbers = false) {
      if (resetNumbers) numbers.clear();
      ++request;
      notice.textContent = "";
    }
    return { signal, close, brief, notice, sourceNumber, sourceButton, invalidate };
  }

  function discover(data) {
    const view = begin(data, "Discover across projects", true);
    ProjectDiscoveryView(data, { ...view, node, button, count, metadata });
  }

  async function open(data, project) {
    const { signal, close, brief, notice, sourceNumber, sourceButton, invalidate } = begin(data, project.name, false);
    const body = node("div", "brief-scroll");
    const status = node("p", "brief-meta", "Finding passages in your saved conversations…");
    status.setAttribute("role", "status");
    body.append(status);
    brief.append(body);

    let result;
    try {
      result = await ProjectBrief.build(data, project, signal);
    } catch {
      if (!signal.aborted) {
        close.textContent = "Close";
        status.textContent = "Couldn’t build this brief. Check the project’s matched conversations and try again.";
      }
      return;
    }
    if (signal.aborted || !dialog.open) return;
    const { highlights, timeline, stats, omitted } = result;
    if (stats.first || stats.added || stats.changed || stats.removed) onBuilt?.(data, project, result.cache);
    close.textContent = "Close";
    const views = node("div", "brief-views");
    views.setAttribute("role", "group");
    views.setAttribute("aria-label", "Brief view");
    const overview = button("brief-highlights", "Highlights", () => render("highlights"));
    const history = button("brief-timeline", "Decision timeline", () => render("timeline"));
    const narrative = button("brief-narrative", "Narrative", () => render("narrative"));
    views.append(overview, history, narrative);
    brief.replaceChildren(views, body);
    const summary = node("p", "brief-stats", updateSummary(stats));
    let narrativeView;
    for (const group of timeline) for (const source of group.sources) sourceNumber(source);

    function addList(groups, view) {
      const dated = view === "dated";
      const list = node("ol", dated ? "brief-list brief-track" : "brief-list");
      for (const group of groups) {
        const primary = group.sources[0];
        const item = node("li", "brief-item");
        const line = node("div", "brief-byline");
        if (dated) line.append(node("span", "brief-date",
          (ProjectBrief.isReviewSource(primary) ? "Review date · " : "") + when(primary)));
        const label = decisions[group.decision] || labels[primary.kind] || labels.context;
        if (view !== "highlights" && group.decision === "reversal") item.setAttribute("data-change", "true");
        line.append(node("strong", "brief-kind", label));
        if (group.count > 1) {
          const prefix = group.count > group.sources.length ? "Showing " + group.sources.length + " of " : "";
          line.append(node("span", "brief-meta", prefix + count(group.count, "occurrence")));
        }
        item.append(line, node("blockquote", "brief-excerpt", primary.quote));
        for (const citation of group.sources) {
          const row = node("div", "brief-reference");
          row.append(sourceButton(citation), node("span", "brief-meta", metadata(citation, !dated || citation !== primary)));
          item.append(row);
        }
        list.append(item);
      }
      body.append(list);
    }

    function render(view) {
      invalidate();
      overview.setAttribute("aria-pressed", String(view === "highlights"));
      history.setAttribute("aria-pressed", String(view === "timeline"));
      narrative.setAttribute("aria-pressed", String(view === "narrative"));
      body.scrollTop = 0;
      if (view === "narrative") {
        narrativeView ??= narrativePanel(result, signal, sourceButton, invalidate, project.name);
        body.replaceChildren(notice, narrativeView.panel);
        return;
      }
      narrativeView?.leave();
      body.replaceChildren(summary, status, notice);
      if (view === "highlights") {
        const conversations = new Set(highlights.flatMap(group => group.sources.map(source => source.key)));
        status.textContent = highlights.length
          ? count(highlights.length, "passage") + " from " + count(conversations.size, "conversation") +
            ". Select a source to read the surrounding messages."
          : "No passages found. Try adding more conversations to this project.";
        addList(highlights, "highlights");
        return;
      }
      status.textContent = timeline.length
        ? "Check each source to confirm what was agreed." +
          (timeline.some(group => group.sources.some(ProjectBrief.isReviewSource))
            ? " Review dates can be later than the quoted message." : "")
        : "No directions, decisions or changes were identified in the included messages.";
      if (omitted) body.append(node("p", "brief-meta", count(omitted, "event") + " omitted."));
      const dated = [], undated = [];
      for (const group of timeline) (when(group.sources[0]) ? dated : undated).push(group);
      if (dated.length) addList(dated, "dated");
      if (undated.length) {
        body.append(node("h3", "brief-undated", "Undated messages"),
          node("p", "brief-meta", "These messages have no timestamp. Their order is unknown."));
        addList(undated, "undated");
      }
    }
    render("highlights");
  }
  return { open, discover, clear };
}
