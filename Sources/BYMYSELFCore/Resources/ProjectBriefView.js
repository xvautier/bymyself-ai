"use strict";

// Shared by the local app and the read-only vault. Only the open dialog holds a brief.
function ProjectBriefView(dialog) {
  const labels = {
    instruction: "Instruction", proposal: "Proposal", report: "Reported outcome",
    question: "Question", context: "Context",
  };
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

  function metadata({ role, sourceName, timestamp }) {
    const date = Number.isFinite(timestamp) ? new Date(timestamp) : null;
    const when = date && Number.isFinite(date.getTime())
      ? date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Undated";
    const speaker = role === "user" ? "User" : role === "assistant" ? "Assistant" : "Transcript";
    return [speaker, sourceName, when].filter(Boolean).join(" · ");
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
    const brief = node("div", "brief-scroll");
    const status = node("p", "brief-meta", "Finding passages in your saved conversations…");
    status.setAttribute("role", "status");
    brief.append(status);
    dialog.append(header, brief);
    dialog.showModal();

    let citations;
    try {
      citations = await ProjectBrief.generate(data, project, signal);
    } catch {
      if (!signal.aborted) {
        close.textContent = "Close";
        status.textContent = "Couldn’t build this brief. Check the project’s matched conversations and try again.";
      }
      return;
    }
    if (signal.aborted || !dialog.open) return;
    close.textContent = "Close";
    if (!citations.length) {
      status.textContent = "No passages found. Add matching conversations to this project in bymyself.ai and try again.";
      return;
    }
    const count = new Set(citations.map(citation => citation.key)).size;
    const introduction = citations.length + (citations.length === 1 ? " passage" : " passages") +
      " from " + count + (count === 1 ? " conversation." : " conversations.") +
      " Select a source to read the surrounding messages.";
    status.textContent = introduction;
    const list = node("ol", "brief-list");
    brief.append(list);
    let resolving = false;
    citations.forEach((citation, index) => {
      const number = index + 1;
      const item = node("li", "brief-item");
      const line = node("div", "brief-byline");
      const source = button("brief-source", "Source [" + number + "]", async () => {
        if (signal.aborted || resolving) return;
        resolving = true;
        let result;
        try {
          result = await ProjectBrief.resolve(citation, data);
        } catch {
          result = null;
        } finally {
          resolving = false;
        }
        if (signal.aborted || !dialog.open) return;
        if (!result) {
          status.textContent = "Source [" + number + "] is unavailable. Rebuild the brief to check the current evidence.";
          status.scrollIntoView({ block: "nearest" });
          return;
        }
        status.textContent = introduction;
        showSource(result, number, brief, source);
      });
      line.append(node("strong", "brief-kind", labels[citation.kind] || labels.context),
        node("span", "brief-meta", metadata(citation)), source);
      item.append(line, node("blockquote", "brief-excerpt", citation.quote));
      list.append(item);
    });
  }
  return { open, clear };
}
