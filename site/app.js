"use strict";

const one = selector => document.querySelector(selector);
const all = selector => Array.from(document.querySelectorAll(selector));

// The same files work at the domain root and in a local folder.
if (location.protocol === "file:") {
  for (const link of all("[data-file]")) link.setAttribute("href", link.dataset.file);
}

function selectForCopy(element) {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

function wireChecksums() {
  for (const details of all(".package details, .model-digest")) {
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "copy";
    copy.textContent = "Copy checksum";
    copy.setAttribute("aria-live", "polite");
    copy.addEventListener("click", async () => {
      const digest = details.querySelector("code");
      try {
        await navigator.clipboard.writeText(digest.textContent);
        copy.textContent = "Copied";
      } catch {
        selectForCopy(digest);
        copy.textContent = "Use your device’s Copy command";
      }
    });
    details.addEventListener("toggle", () => { if (!details.open) copy.textContent = "Copy checksum"; });
    details.append(copy);
  }
}

// Ask about the intended computer explicitly. Download visitors may be on
// a different machine, and no fingerprint or browser hint is needed.
function wireEditions() {
  const choices = one("#platforms");
  const rows = all("#packages .package");
  const hasNative = key => rows.some(row => row.dataset.platform === key);
  const hint = one("#edition-hint");
  const options = [
    ["all", "All", "Compare editions below. The source ZIP is for building the app yourself."],
    ["macos", "Mac", "On macOS 14 or later, start with the desktop app or use the portable edition."],
    ["linux", "Linux", "On Ubuntu x64, start with the desktop app. Use the portable edition for other systems."],
    ["windows", "Windows", "The desktop edition uses Windows Sandbox. The portable edition runs in a browser."]
  ];
  function choose(key) {
    const allPlatforms = key === "all";
    for (const button of choices.children) button.setAttribute("aria-pressed",String(button.value === key));
    for (const row of rows) row.hidden = !allPlatforms && ![key, "portable"].includes(row.dataset.platform);
    hint.textContent = allPlatforms || hasNative(key) ? options.find(item => item[0] === key)[2] :
      "Choose Portable. This release has no verified native download for that system.";
  }
  for (const [key, title] of options) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = title;
    button.value = key;
    button.setAttribute("aria-controls","packages");
    button.addEventListener("click", () => choose(key));
    choices.append(button);
  }
  window.addEventListener("hashchange", () => {
    const target = document.getElementById(location.hash.slice(1));
    if (target?.matches("#packages .package")) {
      choose("all");
      target.scrollIntoView({block:"nearest"});
    }
  });
  one("#edition-picker").hidden = false;
  choose("all");
}

// Fixed sample questions keep private text out of the website. Neither the
// question choices nor any handoff selections leave this page.
function wireOrchard() {
  const questions = [
    {
      title: "Why did the release move?",
      answer: () => ["Friday was the first plan ", 1, ". You moved the target to Monday after offline sync failed on older phones ", 2, "."]
    },
    {
      title: "Did sync pass?",
      answer: included => included
        ? ["Yes on the new phone. The older phone still needs a second test ", 3, "."]
        : ["The latest included conversation reports a failure on older phones ", 2, ". There’s no later test result in these two chats."]
    },
    {
      title: "Who will retest it?",
      answer: included => included
        ? ["The note asks who will run the retest ", 4, ". It leaves the assignment open."]
        : ["The delay was about older phones ", 2, ". Neither included chat names a tester."]
    },
    {
      title: "Did we ship?",
      answer: included => included
        ? ["Monday was a target ", 2, ". The latest note still has an open test ", 3, ". There’s no release confirmation in this project."]
        : ["You chose Monday ", 2, ". These chats don’t confirm that the release went out."]
    }
  ];
  questions.push({
    title: "What was the previous plan?",
    answer: () => ["The plan was Friday ", 1, ". The later message moved it to Monday ", 2, "."]
  });
  const parts = {
    plan: "The Orchard mobile release is planned for Monday.",
    why: "Offline sync failed on older phones.",
    tests: "Offline sync passed on the new phone. The older phone still needs a second test.",
    owner: "The QA note leaves the retest owner open.",
    next: "My next step is to check both phones before announcing the release."
  };
  const instructions = {
    plan: "Propose the next three steps and flag anything I need to confirm first.",
    decision: "Compare the decisions in the excerpts. Explain what changed and where the evidence is incomplete.",
    risk: "Identify the main risks and suggest a check for each one.",
    none: ""
  };
  const requests = all("input[name=request]");
  const delta = one("#changes");
  const backToSource = one("#source-return");
  const tabs = all(".switch [role=tab]");
  const approval = one("#approval");
  const copyButton = one("#copy-handoff");
  const draft = one("#draft-text");
  const status = one("#sample-status");
  const feedback = one("#copy-result");
  const evidence = one("#evidence");
  const selections = all("input[name=include]");
  const previousQuestion = one("#previous-question");
  const history = [];
  const reviewNote = one("#review-note");
  const askReview = one("#ask-review");
  const footnote = "Nothing is sent to an assistant.";
  let view = "home";
  let scope = "suggested";
  let question = 0;
  let revision = 0;
  let origin;
  let reviewed = null;
  let changesOnly = false;

  function filterChanges(on) {
    changesOnly = on;
    for (const item of all("[data-before-review]")) item.hidden = changesOnly;
    delta.setAttribute("aria-pressed",String(changesOnly));
    delta.textContent = changesOnly ? "Show all dates" : "Show changes";
    one("#change-count").textContent = included() ? "2 updates since May 03" : "1 update since May 03";
  }
  delta.addEventListener("click", () => {
    filterChanges(!changesOnly);
    showSource(included() ? 3 : 2);
  });
  one("#delta").hidden = false;
  backToSource.addEventListener("click", () => {
    if (origin && origin.getClientRects().length) reveal(origin);
  });
  const included = () => scope === "included";

  function reveal(element) {
    element.focus({ preventScroll: true });
    const box = element.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight) {
      element.scrollIntoView({ block: "nearest" });
    }
  }

  function showSource(id, move = false, from = null) {
    origin = from;
    backToSource.hidden = !origin;
    const reviewing = id === 3 && !included();
    all("[data-passage]").forEach(article => { article.hidden = Number(article.dataset.passage) !== id; });
    all("[data-source]").forEach(button => {
      button.setAttribute("aria-pressed", String(Number(button.dataset.source) === id));
    });
    one("#review-actions").hidden = !reviewing;
    one("#evidence-help").hidden = reviewing;
    one("#source-kind").textContent = reviewing ? "Suggested note · outside project" : "Original passage";
    if (move) reveal(evidence);
  }

  function ask(index) {
    question = index;
    const current = questions[index];
    previousQuestion.hidden = history.length === 0;
    previousQuestion.textContent = history.length ? "← " + questions[history[history.length - 1]].title : "";
    const prompt = document.createElement("h4");
    prompt.textContent = current.title;
    const answer = document.createElement("p");
    let latest = 2;
    for (const item of current.answer(included())) {
      if (typeof item === "string") {
        answer.append(item);
      } else {
        const cite = document.createElement("button");
        cite.type = "button";
        cite.className = "cite";
        cite.dataset.source = String(item);
        cite.setAttribute("aria-label", "Source " + item);
        cite.setAttribute("aria-controls", "evidence");
        cite.textContent = "[" + item + "]";
        answer.append(cite);
        latest = item;
      }
    }
    one("#conversation").replaceChildren(prompt, answer);
    for (const next of all("#prompts button")) next.hidden = Number(next.dataset.question) === index;
    askReview.hidden = included();
    askReview.textContent = scope === "excluded" ? "Revisit excluded QA note" : "Review suggested QA notes";
    if (view === "ask") showSource(latest);
  }

  function reviewSources(chosen) {
    const notes = one("#source-list");
    const ids = { plan:2, why:2, tests:3, owner:4, next:0 };
    const sources = new Set(chosen.map(box => ids[box.value]));
    notes.replaceChildren();
    for (const id of sources) {
      const passage = id ? one('[data-passage="' + id + '"]') : one(".timeline .saved");
      const title = document.createElement("span");
      title.className = "byline";
      title.textContent = id ? passage.querySelector("h4").textContent : "Your saved next step";
      const quote = document.createElement("p");
      quote.append(title);
      quote.append(id ? passage.querySelector("mark").textContent :
        passage.querySelector("p").textContent.split(" · ").at(-1));
      notes.append(quote);
    }
    one("#handoff-sources").hidden = !chosen.length;
  }

  function updateDraft() {
    revision++;
    reviewed = null;
    approval.checked = false;
    copyButton.disabled = true;
    feedback.textContent = footnote;
    const chosen = selections.filter(box => box.checked && !box.disabled);
    approval.disabled = chosen.length === 0;
    const task = instructions[requests.find(input => input.checked)?.value] || "";
    draft.textContent = chosen.length
      ? [chosen.map(box => parts[box.value]).join(" "),task].filter(Boolean).join("\n\n")
      : "Choose at least one detail to create a draft.";
    draft.classList.toggle("empty", !chosen.length);
    reviewSources(chosen);
    one("#draft-count").textContent = chosen.length ? chosen.length + (chosen.length===1?" detail":" details") +
      " · " + draft.textContent.split(/\s+/).length + " words" : "";
  }

  function updateScope(next) {
    scope = next;
    history.length = 0;
    filterChanges(changesOnly);
    for (const el of all("[data-qa-only]")) {
      el.hidden = !included();
      const box = el.querySelector("input");
      if (box) { box.checked = false; box.disabled = !included(); }
    }
    one("#scope").textContent = included() ? "3 sources included" : "2 sources included";
    one("#suggestion-heading").textContent = included() ? "QA notes included" :
      scope === "excluded" ? "QA notes kept out" : "Suggested for Orchard";
    one("#suggestion-detail").textContent = included() ? "Your brief, answers and handoff options now include this note." :
      scope === "excluded" ? "The note stays out of answers and handoffs." :
      "QA notes also mention offline sync and an older phone.";
    reviewNote.textContent = included() ? "Remove note" : "Review note";
    updateDraft();
    ask(question);
    if (view === "home") showSource(included() ? 3 : 2);
    status.textContent = included() ? "QA notes included. Your project now has three sources." :
      "The two conversations are the only included sources.";
  }

  function selectTab(name, move = false) {
    view = name;
    const target = one("#" + view + "-tab");
    for (const tab of tabs) {
      const selected = tab === target;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
    }
    one("#handoff-draft").hidden = view !== "handoff";
    evidence.hidden = view === "handoff";
    if (view === "ask") ask(question);
    if (view === "home") showSource(included() ? 3 : 2);
    updateDraft();
    if (move) reveal(target);
  }

  function restart() {
    question = 0;
    for (const box of [...selections,...requests]) box.checked = box.defaultChecked;
    filterChanges(false);
    one("#handoff-sources").open = false;
    updateScope("suggested");
    selectTab("home", true);
    status.textContent = "The fictional project has been reset.";
  }

  function review() {
    showSource(3, true);
    status.textContent = "Review this suggested note before including it.";
  }
  reviewNote.addEventListener("click", () => {
    if (included()) updateScope("excluded");
    else review();
  });
  askReview.addEventListener("click", review);
  for (const action of ["include", "exclude"]) {
    one("#" + action + "-qa").addEventListener("click", () => {
      updateScope(action === "include" ? "included" : "excluded");
      reveal(view === "ask" ? one("#conversation") : reviewNote);
    });
  }
  one(".workbench").addEventListener("click", event => {
    const source = event.target.closest("button[data-source]");
    if (source) showSource(Number(source.dataset.source), true, source);
  });
  tabs.forEach((tab, index) => {
    const activate = node => selectTab(node.id.split("-")[0], true);
    tab.addEventListener("click", () => activate(tab));
    tab.addEventListener("keydown", event => {
      const keys = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 };
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      activate(tabs[(keys[event.key] + tabs.length) % tabs.length]);
    });
  });
  for (const control of all("[data-next]")) {
    control.addEventListener("click", () => selectTab(control.dataset.next, true));
    control.hidden = false;
  }
  previousQuestion.addEventListener("click", () => {
    if (history.length) ask(history.pop());
    reveal(one("#conversation"));
  });
  questions.forEach((item, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.question = String(index);
    button.textContent = item.title;
    button.addEventListener("click", () => {
      if (history.length === 10) history.shift();
      history.push(question);
      ask(index);
      reveal(one("#conversation"));
    });
    one("#prompts").append(button);
  });
  for (const box of [...selections,...requests]) box.addEventListener("change", updateDraft);
  approval.addEventListener("change", () => {
    reviewed = approval.checked && !approval.disabled ? draft.textContent : null;
    copyButton.disabled = !reviewed;
    feedback.textContent = footnote;
  });
  copyButton.addEventListener("click", async () => {
    if (!approval.checked || approval.disabled || copyButton.disabled || view !== "handoff") return;
    if (!reviewed || reviewed !== draft.textContent) { updateDraft(); return; }
    const version = revision;
    const text = reviewed;
    reviewed = null;
    copyButton.disabled = true;
    approval.checked = false;
    try {
      await navigator.clipboard.writeText(text);
      if (version === revision) feedback.textContent = "Sample copied. Nothing was sent.";
    } catch {
      if (version !== revision || draft.textContent !== text) return;
      selectForCopy(draft);
      feedback.textContent = "Use your device’s Copy command on the sample text.";
    }
  });

  one("#show-draft").addEventListener("click", () => reveal(draft));
  one("#show-selection").addEventListener("click", () => reveal(selections[0]));
  one("#restart").addEventListener("click", restart);
  for (const el of [one("#restart"), one(".sample-nav"), one("#suggestion")]) el.hidden = false;
  updateScope("suggested");
  selectTab("home");

  function followLink() {
    const hash = location.hash.slice(1);
    const legacy = ["sample", "demo", "highlights", "timeline", "related", "continuity"];
    const downloads = ["download", "software", "updates", "release", "vault"];
    if (legacy.includes(hash) || ["project-home", "ask-project", "handoff"].includes(hash)) {
      selectTab(hash === "ask-project" ? "ask" : hash === "handoff" ? "handoff" : "home");
      one("#project-briefs").scrollIntoView();
    } else if (downloads.includes(hash) || (hash.startsWith("download-") && !document.getElementById(hash))) {
      one("#downloads").scrollIntoView();
    }
  }
  followLink();
  window.addEventListener("hashchange", followLink);
  // A restored tab may have stale form values. Always require a fresh review.
  window.addEventListener("pageshow", updateDraft);
}

if (one("#project-briefs")) {
  wireOrchard();
  wireEditions();
}
wireChecksums();
