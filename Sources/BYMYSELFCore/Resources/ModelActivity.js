"use strict";

// One instance per document. Model text is never attached to the vault or exported.
const ModelActivity = (() => {
  const calls = [];
  let ui, selected = null, choose, page = 0, state = "", keep = false;
  const pageSize = 40;
  const time = new Intl.DateTimeFormat(undefined, {hour:"numeric", minute:"2-digit", second:"2-digit"});
  function el(tag, text, cls) {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (cls) item.className = cls;
    return item;
  }
  function button(text, action, cls) {
    const b = el("button", text, cls);
    b.type = "button";
    b.addEventListener("click", action);
    return b;
  }
  function build() {
    const dialog = el("dialog");
    dialog.id = "model-activity-dialog";
    dialog.setAttribute("aria-label", "Model Activity");
    const bar = el("div", undefined, "ma-bar");
    const status = el("p", undefined, "ma-status");
    const list = el("div", undefined, "ma-list");
    const detail = el("div", undefined, "ma-detail");
    const selector = el("select");
    selector.setAttribute("aria-label", "Model call");
    selector.addEventListener("change", () => inspect(calls[Number(selector.value)]));
    const follow = button("Follow latest", () => inspect(null), "ma-follow");
    const clearButton = button("Clear log", () => { calls.length = 0; inspect(null); }, "ma-clear");
    const setup = button("Set up classification", () => { dialog.close(); choose?.(); }, "ma-setup");
    const close = button("Back", () => dialog.close(), "ma-close");
    const body = el("div", undefined, "ma-body");
    const side = el("div", undefined, "ma-side");
    const paging = el("div", undefined, "ma-bar");
    const older = button("Older", () => inspect(calls[(page-1)*pageSize]));
    const newer = button("Newer", () => inspect(calls[(page+1)*pageSize]));
    const opt = el("label");
    const check = el("input");
    check.type = "checkbox";
    check.checked = keep;
    check.addEventListener("change", () => { keep = check.checked; if (!keep) closeBrief(true); });
    opt.append(check, " Keep narrative text until lock");
    bar.append(el("h2","Model Activity"), follow, clearButton);
    const lock = document.getElementById("lock");
    if (lock && !lock.hidden && !lock.disabled) bar.append(button("Lock vault", () => lock.click(), "ma-lock"));
    bar.append(close);
    paging.append(older, newer);
    side.append(list, paging);
    body.append(side, detail);
    const foot = el("div", undefined, "ma-bar");
    foot.append(el("small","Classification text stays in memory until cleared or locked."), opt);
    dialog.append(bar, status, selector, body, foot);
    dialog.addEventListener("close", () => {
      if (ui?.dialog !== dialog || dialog.open) return;
      dialog.remove();
      ui = null;
      selected = null;
      page = 0;
    });
    document.body.append(dialog);
    return { dialog, list, detail, selector, status, follow, clearButton, setup, older, newer, paging };
  }
  function inspect(call) {
    selected = call;
    page = call ? Math.floor(calls.indexOf(call) / pageSize) : 0;
    if (ui) ui.detail.scrollTop = 0;
    render();
  }
  function render(refreshList = true) {
    if (!ui?.dialog.open) return;
    const current = selected || calls.at(-1);
    const active = state || calls.findLast(c => !c.done)?.state;
    ui.clearButton.disabled = Boolean(active) || !calls.length;
    ui.follow.disabled = !selected;
    ui.status.textContent = "Qwen2.5 1.5B Instruct · " + (active || "Idle") + " · " +
      calls.length.toLocaleString() + (calls.length === 1 ? " call" : " calls");
    if (refreshList) {
      ui.selector.replaceChildren();
      ui.list.replaceChildren();
      if (!selected) page = Math.max(0, Math.floor((calls.length - 1) / pageSize));
      const lo = page * pageSize;
      for (let i = Math.min(calls.length, lo + pageSize) - 1; i >= lo; i--) {
        const call = calls[i];
        const title = (i+1) + ". " + call.title;
        const b = button("", () => inspect(call), "ma-call");
        b.append(el("strong", title), el("small", time.format(call.when) + " · " + call.state));
        b.setAttribute("aria-pressed", String(call === current));
        ui.list.append(b);
        ui.selector.add(new Option(title + " · " + call.state, String(i), false, call === current));
      }
      ui.selector.hidden = !calls.length;
      ui.older.disabled = page === 0;
      ui.newer.disabled = lo + pageSize >= calls.length;
      ui.paging.hidden = calls.length <= pageSize;
      ui.dialog.classList.toggle("ma-empty", !current);
    }
    if (!current) {
      ui.detail.replaceChildren(el("h3", active || "No Qwen calls yet"),
        el("p", "The built-in classifier runs separately. Choose a local GGUF file, then classify a message or generate a project narrative. No weights are downloaded."));
      if (choose && !active && !document.querySelector("#brief-dialog[open]")) ui.detail.append(ui.setup);
      return;
    }
    const content = [el("h3", current.title), el("p", time.format(current.when) + " · " + current.state +
      (current.detail ? " · " + current.detail : ""), "ma-info")];
    if (current.redacted) content.push(el("p","Narrative text cleared when the brief closed."));
    for (const pass of [...current.passes.values()].reverse()) {
      content.push(el("h4", "Pass " + pass.index + " of " + pass.total + " · " + pass.inputTokens +
        " input · " + pass.outputTokens + " output tokens" + (pass.truncated ? " · shortened input" : "")));
      if (current.redacted) continue;
      content.push(el("strong","Raw response"), el("pre",pass.response ||
        (pass.isComplete || current.done ? "No text returned." : "Waiting for the first token…"), "ma-response"),
        el("strong","Exact prompt"), el("pre",pass.prompt, "ma-prompt"));
    }
    ui.detail.replaceChildren(...content);
  }
  function open() {
    ui ??= build();
    if (!ui.dialog.open) ui.dialog.showModal();
    inspect(null);
  }
  function start(kind, title) {
    const call = {kind, title: (kind === "classification" ? "Classification · " : "Narrative · ") + title,
      state: kind === "classification" ? "Preparing input" : "Loading model", when: new Date(), passes: new Map()};
    calls.push(call);
    render();
    return {
      receive(snapshot) {
        if (call.done) return;
        call.passes.set(snapshot.index, snapshot);
        const prev = call.state;
        call.state = snapshot.isComplete ? "Checking result" : snapshot.outputTokens ? "Generating" : "Reading prompt";
        if (!selected || selected === call || prev !== call.state) render(prev !== call.state);
      },
      finish(status, detail = "") {
        if (call.done) return;
        call.done = true;
        call.state = status;
        call.detail = detail;
        render();
      }
    };
  }
  function closeBrief(onlyFinished = false) {
    for (const call of calls) {
      if (call.kind !== "narrative" || call.redacted || (onlyFinished && !call.done)) continue;
      if (!call.done) { call.done = true; call.state = "Canceled"; }
      if (!keep) {
        call.redacted = true;
        for (const [i,p] of call.passes) call.passes.set(i, {...p, response:"",prompt:""});
      }
    }
    render();
  }
  function clear() {
    for (const call of calls) { call.done = true; call.passes.clear(); }
    calls.length = 0;
    keep = false;
    state = "";
    if (ui) {
      ui.dialog.close();
      ui.dialog.replaceChildren();
      ui.dialog.remove();
    }
    ui = selected = null;
    page = 0;
  }
  return { start, open, clear, closeBrief, configure(action) { choose = action; },
    loading(message) { state = message || "Loading model"; render(); },
    idle(message) { state = ""; render(); if (message && ui) ui.status.textContent += " · " + message; }
  };
})();
