"use strict";

// One local, read-only model selection can serve every inference feature.
// Only a user-approved file handle may persist. No GGUF bytes, file paths,
// vault contents or inference history enter browser storage.
const ModelInstaller = (() => {
  let active = false, generation = 0, pending = null, saved = null, file = null;
  let status = "", error = false, useFileInput = false, transaction;
  const views = new Set();
  const canceled = () => new DOMException("Model selection canceled", "AbortError");
  function check(ticket) {
    if (!active || generation !== ticket) throw canceled();
  }
  function supportsLink() {
    try {
      // The standalone desktop renderer uses a disposable, permission-denying partition.
      return !useFileInput && !globalThis.bymyselfAIHistories && typeof globalThis.showOpenFilePicker === "function"
        && Boolean(globalThis.indexedDB);
    } catch { return false; }
  }
  function link(ticket, action, value) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("bymyself-offline-model", 1);
      let blocked = false;
      request.onblocked = () => { blocked = true; reject(new Error("Storage busy")); };
      request.onupgradeneeded = () => request.result.createObjectStore("links");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) { db.close(); return; }
        try {
          check(ticket);
          const tx = transaction = db.transaction("links", action === "get" ? "readonly" : "readwrite");
          tx.onabort = () => reject(tx.error || canceled());
          const store = tx.objectStore("links");
          const op = action === "put" ? store.put(value, "qwen") : store[action]("qwen");
          tx.oncomplete = () => resolve(op.result);
        } catch (e) { reject(e); }
        finally { db.close(); }
      };
    });
  }
  function refresh(message = "", failed = false, installed = false) {
    status = message;
    error = failed;
    for (const update of views) update(installed);
  }
  async function validate(candidate, ticket) {
    check(ticket);
    if (!NarrativeModel.supportsSize(candidate.size)) throw new Error(NarrativeModel.formatError);
    const header = await candidate.slice(0, NarrativeModel.headerBytes).arrayBuffer();
    check(ticket);
    // Validate the same tensor layout, file bounds and tokenizer used at inference.
    try {
      ProjectNarrative.classificationPlan(new Uint8Array(header), candidate.size, ProjectNarrative.topicLabels());
    } catch { throw new Error(NarrativeModel.formatError); }
  }
  function invalidate() {
    ++generation;
    try { transaction?.abort(); } catch {} // Already committed.
    transaction = null;
    pending = null;
  }
  function lock() {
    active = false;
    invalidate();
    file = saved = null;
    refresh();
  }
  async function select(source, owner) {
    if (!active || pending) return;
    const ticket = ++generation;
    pending = owner;
    refresh("Checking local model…");
    let found, handle;
    try {
      if (source === "restore") {
        try { handle = await link(ticket, "get"); } catch { return; }
        check(ticket);
        if (!handle || handle.kind !== "file") return;
        saved = handle;
        if (await handle.queryPermission({mode:"read"}) !== "granted") return;
      } else if (source === "reconnect") {
        handle = saved;
        if (await handle.requestPermission({mode:"read"}) !== "granted") throw new Error();
      } else if (source === "install") {
        try { [handle] = await globalThis.showOpenFilePicker({multiple:false}); }
        catch (e) {
          check(ticket);
          if (e?.name === "AbortError") return;
          useFileInput = true;
          error = true;
          status = "File linking is blocked. Choose Install model again for this session.";
          return;
        }
      }
      check(ticket);
      found = handle ? await handle.getFile() : source;
      await validate(found, ticket);
      if (handle && source === "install") {
        try {
          await link(ticket, "put", handle);
          check(ticket);
          saved = handle;
        } catch { check(ticket); } // Storage may be disabled, full, or ephemeral.
      }
      check(ticket);
      file = found;
    } catch (e) {
      if (generation !== ticket) return;
      if (e?.name !== "AbortError") {
        error = true;
        status = e?.message === NarrativeModel.formatError ? NarrativeModel.formatError :
          saved ? "The saved file is unavailable. Reconnect or remove the link and install again."
          : "Couldn’t open that local file. Try again or choose a file for one run.";
      }
    } finally {
      if (generation === ticket) {
        pending = transaction = null;
        refresh(error ? status : "", error, Boolean(file && source !== "restore"));
      }
    }
  }
  async function unlock() {
    if (active) return;
    active = true;
    if (supportsLink()) await select("restore", "restore");
    else refresh();
  }
  async function remove() {
    if (!active || pending) return;
    const ticket = ++generation;
    pending = "remove";
    refresh("Removing model link…");
    try {
      if (saved) await link(ticket, "delete");
      check(ticket);
      file = saved = null;
      pending = transaction = null;
      refresh("Model removed. Your file is unchanged.");
    } catch {
      if (generation !== ticket) return;
      pending = transaction = null;
      refresh("Couldn’t remove the saved link. Check browser storage and try again.", true);
    }
  }
  async function resolve() {
    if (!active || !file) throw canceled();
    if (!saved) return file;
    const ticket = generation, handle = saved;
    try {
      if (await handle.queryPermission({mode:"read"}) !== "granted") throw new Error();
      check(ticket);
      // A fresh File guards against stale snapshots after a change on disk.
      const latest = await handle.getFile();
      check(ticket);
      if (latest.lastModified !== file.lastModified || latest.size !== file.size) {
        throw new Error();
      }
      return latest;
    } catch {
      check(ticket);
      file = null;
      refresh("Model access or file contents changed. Reconnect to verify the file again.", true);
      throw new Error(status);
    }
  }
  function mount(host, changed = () => {}) {
    const install = document.createElement("button");
    install.type = "button";
    install.className = "install-model";
    const forget = document.createElement("button");
    forget.type = "button";
    forget.className = "remove-model";
    forget.textContent = "Remove model";
    forget.title = "Remove the model link without deleting the GGUF file";
    const state = document.createElement("span");
    state.className = "install-state";
    state.setAttribute("role", "status");
    const input = document.createElement("input");
    input.type = "file";
    input.className = "install-file";
    input.hidden = true;
    let pickerTicket;
    install.addEventListener("click", () => {
      if (!active || pending) return;
      if (saved) return select("reconnect", host);
      if (supportsLink()) return select("install", host);
      pickerTicket = generation;
      input.click();
    });
    input.addEventListener("change", () => {
      const picked = input.files[0];
      input.value = "";
      if (picked && pickerTicket === generation) return select(picked, host);
    });
    forget.addEventListener("click", remove);
    function update(installed) {
      install.textContent = saved ? "Reconnect" : "Install model";
      install.hidden = Boolean(file);
      forget.hidden = !saved && !file;
      install.disabled = forget.disabled = !active || Boolean(pending);
      state.classList.toggle("install-error", error);
      state.textContent = status || (file ? saved ? "Installed · linked in this browser." :
        "Installed for this session · clears on lock or exit." :
        saved ? "Reconnect to allow read access to the installed model." :
        supportsLink() ? "Choose a local GGUF. This browser will try to remember a read-only link." :
        "Choose a local GGUF once for this session. Clears on lock or exit.");
      changed(installed);
    }
    host.append(install, forget, state, input);
    views.add(update);
    update(false);
    return () => {
      views.delete(update);
      if (pending === host) {
        invalidate();
        refresh();
      }
    };
  }
  return { mount, unlock, lock, resolve, get file() { return file; } };
})();

// One instance per document. Model text is never attached to the vault or exported.
const ModelActivity = (() => {
  const calls = [];
  const labelCounts = new Map();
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
    const counts = el("p", undefined, "ma-counts");
    const list = el("div", undefined, "ma-list");
    const detail = el("div", undefined, "ma-detail");
    const selector = el("select");
    selector.setAttribute("aria-label", "Model call");
    selector.addEventListener("change", () => inspect(calls[Number(selector.value)]));
    const follow = button("Follow latest", () => inspect(null), "ma-follow");
    const clearButton = button("Clear log", () => { forgetCalls(); inspect(null); }, "ma-clear");
    const setup = button("Set up classification", () => { dialog.close(); choose?.(); }, "ma-setup");
    const install = el("div", undefined, "model-installer");
    install.id = "activity-installer";
    const unmount = ModelInstaller.mount(install);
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
    dialog.append(bar, status, counts, selector, body, foot);
    dialog.addEventListener("close", () => {
      if (ui?.dialog !== dialog || dialog.open) return;
      unmount();
      dialog.remove();
      ui = null;
      selected = null;
      page = 0;
    });
    document.body.append(dialog);
    return { dialog, install, unmount, list, detail, selector, status, counts, follow, clearButton, setup, older, newer, paging };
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
      ui.counts.hidden = !labelCounts.size;
      ui.counts.textContent = !labelCounts.size ? "" : "Labels in this log · " + [...labelCounts]
        .sort(([a, n], [b, m]) => m - n || a.localeCompare(b))
        .map(([label, count]) => label + " " + count.toLocaleString()).join(" · ");
      ui.selector.replaceChildren();
      ui.list.replaceChildren();
      if (!selected) page = Math.max(0, Math.floor((calls.length - 1) / pageSize));
      const lo = page * pageSize;
      for (let i = Math.min(calls.length, lo + pageSize) - 1; i >= lo; i--) {
        const call = calls[i];
        const pass = call.passes.get(1);
        const title = "#" + (i+1) + " · " + (call.label || call.state);
        const excerpt = (call.kind === "classification" && pass?.preview) || call.title;
        const b = button("", () => inspect(call), "ma-call");
        b.title = call.title;
        b.append(el("strong", title), el("span", excerpt, "ma-excerpt"),
          el("small", time.format(call.when) + (call.label ? " · " + call.state : "")));
        b.setAttribute("aria-pressed", String(call === current));
        ui.list.append(b);
        ui.selector.add(new Option(title + " · " + excerpt, String(i), false, call === current));
      }
      if (!selected) ui.list.scrollTop = 0;
      ui.selector.hidden = !calls.length;
      ui.older.disabled = page === 0;
      ui.newer.disabled = lo + pageSize >= calls.length;
      ui.paging.hidden = calls.length <= pageSize;
      ui.dialog.classList.toggle("ma-empty", !current);
    }
    if (!current) {
      ui.detail.replaceChildren(el("h3", active || "No Qwen calls yet"),
        el("p", "The built-in classifier runs separately. Install a local Qwen2.5 1.5B Instruct Q4_K_M file (about 940 MiB) to classify messages and generate narratives offline."));
      if (!active) ui.detail.append(ui.install);
      if (choose && !active && !document.querySelector("#brief-dialog[open]")) ui.detail.append(ui.setup);
      return;
    }
    const content = [el("h3", current.title), el("p", time.format(current.when) + " · " + current.state +
      (current.detail ? " · " + current.detail : ""), "ma-info")];
    if (current.label) content.unshift(el("strong", current.label, "ma-label"));
    if (current.redacted) content.push(el("p","Narrative text cleared when the brief closed."));
    for (const pass of [...current.passes.values()].reverse()) {
      content.push(el("h4", "Pass " + pass.index + " of " + pass.total + " · " + pass.inputTokens +
        " input · " + pass.outputTokens + " output tokens" +
        (pass.cleaned ? " · wrapper removed" : "") + (pass.truncated ? " · shortened input" : "")));
      if (current.redacted) continue;
      content.push(el("strong",current.kind === "classification" ? "Response · restricted to known topics or Unclassified" : "Raw response"), el("pre",pass.response ||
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
        // Count the validated label once per completed classification. Raw model
        // text, narratives and interrupted or rejected responses are not outcomes.
        if (kind === "classification" && status === "Completed" && detail) {
          call.label = detail;
          labelCounts.set(detail, (labelCounts.get(detail) || 0) + 1);
        }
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
        for (const [i,p] of call.passes) call.passes.set(i, {...p, response:"",prompt:"",preview:""});
      }
    }
    render();
  }
  function forgetCalls() {
    for (const call of calls) { call.done = true; call.passes.clear(); }
    calls.length = 0;
    labelCounts.clear();
  }
  function clear() {
    forgetCalls();
    keep = false;
    state = "";
    const previous = ui;
    ui = selected = null;
    page = 0;
    if (previous) {
      previous.unmount();
      previous.dialog.close();
      previous.dialog.replaceChildren();
      previous.dialog.remove();
    }
  }
  return { start, open, clear, closeBrief, configure(action) { choose = action; },
    loading(message) { state = message || "Loading model"; render(); },
    idle(message) { state = ""; render(); if (message && ui) ui.status.textContent += " · " + message; }
  };
})();
