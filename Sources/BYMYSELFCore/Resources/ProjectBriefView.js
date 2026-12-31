"use strict";

// Shared by the local app and the read-only vault. Only the open dialog holds a brief.
function ProjectBriefView(dialog, onBuilt) {
  const labels = {
    instruction: "Instruction", proposal: "Proposal", report: "Reported outcome",
    question: "Question", context: "Context",
  };
  const decisions = { direction: "Direction", decision: "Decision", reversal: "Change of plan" };
  const dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  let controller;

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

  function metadata({ role, sourceName, timestamp }, includeDate = true) {
    const speaker = role === "user" ? "User" : role === "assistant" ? "Assistant" : "Transcript";
    return [speaker, sourceName, includeDate && (when({ timestamp }) || "Undated")].filter(Boolean).join(" · ");
  }

  function count(n, noun) {
    return n.toLocaleString() + " " + noun + (n === 1 ? "" : "s");
  }

  function updateSummary({ first, added, changed, reused, removed }) {
    if (first) return "First brief · " + count(added, "message") + " analyzed";
    if (!(added || changed || removed)) return count(reused, "message") + " reused";
    return ["Project messages", reused.toLocaleString() + " reused", added.toLocaleString() + " new",
      changed.toLocaleString() + " changed", removed.toLocaleString() + " removed"].join(" · ");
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

  function showSource({ record, conversation, start, end }, number, brief, trigger) {
    const selected = conversation.indexOf(record);
    const source = node("div", "brief-context");
    const bar = node("div", "brief-toolbar");
    const back = button("brief-back", "Back to brief", () => {
      source.remove();
      brief.hidden = false;
      trigger.focus();
    });
    bar.append(back, node("strong", "brief-label", "Source [" + number + "]"),
      node("span", "brief-file", record.relativePath || record.sourceName));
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

  async function open(data, project) {
    clear();
    controller = new AbortController();
    const { signal } = controller;
    const header = node("div", "brief-header");
    const title = node("h2", "", project.name);
    title.id = "brief-heading";
    const heading = node("div", "");
    heading.append(node("p", "brief-label", "Project brief"), title);
    const close = button("brief-close", "Cancel", clear);
    header.append(heading, close);
    const brief = node("div", "brief-report");
    const body = node("div", "brief-scroll");
    const status = node("p", "brief-meta", "Finding passages in your saved conversations…");
    status.setAttribute("role", "status");
    body.append(status);
    brief.append(body);
    dialog.append(header, brief);
    dialog.showModal();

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
    const overview = button("brief-highlights", "Highlights", () => render(false));
    const history = button("brief-timeline", "Decision timeline", () => render(true));
    views.append(overview, history);
    brief.replaceChildren(views, body);
    const summary = node("p", "brief-stats", updateSummary(stats));
    const notice = node("p", "brief-warning");
    notice.setAttribute("role", "alert");
    let request = 0;
    // A passage keeps the same source number when switching between views.
    const numbers = new Map();

    function sourceNumber(citation) {
      const key = JSON.stringify([citation.key, citation.recordID, citation.start, citation.end]);
      if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
      return numbers.get(key);
    }
    for (const group of timeline) for (const source of group.sources) sourceNumber(source);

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
          notice.textContent = "Source [" + number + "] is unavailable. Rebuild the brief to check the current evidence.";
          notice.scrollIntoView({ block: "nearest" });
          return;
        }
        notice.textContent = "";
        showSource(passage, number, brief, source);
      });
      return source;
    }

    function addList(groups, view) {
      const dated = view === "dated";
      const list = node("ol", dated ? "brief-list brief-track" : "brief-list");
      for (const group of groups) {
        const primary = group.sources[0];
        const item = node("li", "brief-item");
        const line = node("div", "brief-byline");
        if (dated) line.append(node("span", "brief-date", when(primary)));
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

    function render(showTimeline) {
      ++request;
      overview.setAttribute("aria-pressed", String(!showTimeline));
      history.setAttribute("aria-pressed", String(showTimeline));
      notice.textContent = "";
      body.replaceChildren(summary, status, notice);
      body.scrollTop = 0;
      if (!showTimeline) {
        const conversations = new Set(highlights.flatMap(group => group.sources.map(source => source.key)));
        status.textContent = highlights.length
          ? count(highlights.length, "passage") + " from " + count(conversations.size, "conversation") +
            ". Select a source to read the surrounding messages."
          : "No passages found. Try adding more conversations to this project.";
        addList(highlights, "highlights");
        return;
      }
      status.textContent = timeline.length
        ? "Only user messages appear here. Check the source to confirm what was agreed."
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
    render(false);
  }
  return { open, clear };
}
