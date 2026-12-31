"use strict";

// The project picker uses existing membership. Only Analyze starts reading passages.
function ProjectDiscoveryView(data, { signal, close, brief, notice, node, button, count, metadata, sourceButton, invalidate }) {
  const projects = ProjectMembership.projectList(data);
  const membership = ProjectMembership.projectMembership(data.records, projects, data.recordProjects, data.projectEvidenceOverrides);
  const totals = new Map();
  for (const ids of membership.values()) {
    for (const id of ids) totals.set(id, (totals.get(id) || 0) + 1);
  }
  const picker = node("div", "brief-scroll");
  const title = node("h3", "", "Choose projects");
  title.tabIndex = -1;
  picker.append(title, node("p", "brief-meta",
    "Find topics in common and see where you’ve described doing similar work. Choose at least two projects with conversations."));
  const choices = node("fieldset", "discovery-choices");
  choices.setAttribute("aria-label", "Projects to compare");
  const inputs = projects.map(project => {
    const size = totals.get(project.id) || 0;
    const input = node("input", "discovery-project");
    input.type = "checkbox";
    input.value = project.id;
    input.checked = size > 0;
    input.disabled = !size;
    input.addEventListener("change", updateSelection);
    const row = node("label", "discovery-choice");
    row.append(input, node("span", "", project.name), node("span", "brief-meta", count(size, "conversation")));
    choices.append(row);
    return input;
  });
  const selected = () => inputs.filter(input => input.checked && !input.disabled).map(input => input.value);
  const select = button("discovery-select", "", () => {
    const check = selected().length !== totals.size;
    for (const input of inputs) input.checked = check && !input.disabled;
    updateSelection();
  });
  const status = node("p", "discovery-status");
  status.setAttribute("role", "status");
  const run = button("discovery-run", "Analyze", analyze);
  const actions = node("div", "discovery-actions");
  select.hidden = totals.size < 2;
  actions.append(select, status, run);
  if (inputs.length) picker.append(choices);
  if (totals.size < 2) {
    picker.append(node("p", "discovery-empty",
      "Add conversations to at least two projects in bymyself.ai, then return to compare them."));
  }
  let running = false;
  function updateSelection() {
    const size = selected().length;
    select.textContent = size === totals.size ? "Clear selection" : "Select all";
    run.disabled = running || size < 2;
    status.textContent = running ? "Analyzing " + count(size, "project") + "…" : count(size, "project") + " selected";
  }

  function choose() {
    invalidate(true);
    updateSelection();
    picker.append(notice);
    brief.replaceChildren(picker, actions);
    title.focus();
  }

  async function analyze() {
    const ids = selected();
    if (running || signal.aborted || ids.length < 2) return;
    invalidate();
    running = choices.disabled = select.disabled = true;
    close.textContent = "Cancel";
    close.focus();
    updateSelection();
    let result;
    try {
      result = await ProjectDiscovery.build(data, ids, signal);
    } catch {
      if (!signal.aborted) notice.textContent = "Couldn’t compare those projects. Check the selected conversations and try again.";
    } finally {
      if (!signal.aborted) {
        close.textContent = "Close";
        running = choices.disabled = select.disabled = false;
        updateSelection();
      }
    }
    if (result && !signal.aborted) showResults(result);
  }

  function totalsText(item) {
    return count(item.projectCount, "project") + " · " + count(item.conversationCount, "conversation");
  }

  function topicDetails(topic) {
    const kinds = {
      practice: "First-person report", team: "Team report", decision: "Decision", question: "Question",
      proposal: "Proposal", report: "Reported outcome", context: "Context",
    };
    const details = node("details", "discovery-topic");
    const summary = node("summary", "discovery-summary");
    summary.append(node("strong", "", topic.label), node("span", "brief-meta", totalsText(topic)));
    const evidence = node("ol", "discovery-evidence");
    for (const citation of topic.sources.slice(0, 6)) {
      const row = node("li", "discovery-example");
      const line = node("div", "brief-byline");
      line.append(node("strong", "brief-kind", citation.project.name),
        node("span", "brief-meta", kinds[citation.kind] || kinds.context));
      const reference = node("div", "brief-reference");
      reference.append(sourceButton(citation), node("span", "brief-meta", metadata(citation)));
      row.append(line, node("blockquote", "brief-excerpt", citation.quote), reference);
      evidence.append(row);
    }
    details.append(summary, evidence);
    return details;
  }

  function showResults(result) {
    const views = node("div", "brief-views");
    views.setAttribute("role", "group");
    views.setAttribute("aria-label", "Discovery view");
    const shared = button("discovery-shared", "Shared knowledge", () => render(false));
    const expertise = button("discovery-expertise", "Expertise signals", () => render(true));
    views.append(shared, expertise);
    const body = node("div", "brief-scroll");
    const heading = node("div", "discovery-heading");
    const stats = node("p", "brief-stats");
    stats.setAttribute("role", "status");
    heading.append(stats, button("discovery-change", "Change projects", choose));
    brief.replaceChildren(views, body);
    function render(practice) {
      invalidate();
      shared.setAttribute("aria-pressed", String(!practice));
      expertise.setAttribute("aria-pressed", String(practice));
      const topics = practice ? result.expertise : result.knowledge;
      stats.textContent = count(topics.length, "topic") + " from " + count(result.conversationCount, "conversation") +
        " across " + count(result.projectCount, "project");
      const guide = practice
        ? "These are first-person accounts of work in at least two projects. Review the cited examples before drawing conclusions about experience."
        : "These topics appear in separate conversations across projects. Expand a topic to review up to six sources.";
      body.replaceChildren(heading, notice);
      body.scrollTop = 0;
      if (!topics.length) {
        body.append(node("p", "discovery-empty", practice
          ? "No repeated first-person reports found. Try projects where you described work you did yourself."
          : "No shared topics found. Try projects that discuss similar work in different conversations. Repeated copies of the same passage don’t count."));
      } else body.append(node("p", "brief-meta", guide));
      for (const topic of topics) body.append(topicDetails(topic));
    }
    render(false);
    shared.focus();
  }
  choose();
}
