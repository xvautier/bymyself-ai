"use strict";

const byId = id => document.getElementById(id);
const views = ["home", "entries", "sources", "sharing"];
const state = { user: null, csrf: null, contexts: [], context: null, view: "home", next: null };
let pageVersion = 0;
let panelVersion = 0;
let authVersion = 0;
let deleting = null;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function label(value) {
  return value ? value[0].toUpperCase() + value.slice(1) : "";
}

function notify(text = "", isError = false) {
  const element = byId("notice");
  element.hidden = !text;
  element.classList.toggle("error", isError);
  element.textContent = text;
}

async function api(path, options = {}) {
  const headers = { Accept: "application/json" };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.method && state.csrf) headers["X-CSRF-Token"] = state.csrf;
  const response = await fetch("/api/" + path, {
    credentials: "same-origin",
    cache: "no-store",
    method: options.method || "GET",
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    headers,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "The request failed. Check your connection and access.");
    error.status = response.status;
    throw error;
  }
  return data;
}

const create = (path, body) => api(path, {method: "POST", body});
const remove = path => api(path, {method: "DELETE"});
const contextPath = id => "contexts/" + encodeURIComponent(id);
const contextHash = id => "#context=" + encodeURIComponent(id);
const selectedId = () => new URLSearchParams(location.hash.slice(1)).get("context");

// Only authorized, already-delivered entries reach the continuity engine.
// Never copy credentials, grants, origin URLs, or other context objects into it.
let homeData = null;
const showable = () => !document.hidden && state.context && state.context.id === selectedId();
const home = ContinuityView(byId("context-home"), {
  server: true,
  get: () => state.view === "home" && showable() ? homeData : null,
  temporary: () => true,
  busy: () => false,
  commit: async (previous, next) => {
    if (!showable() || state.view !== "home" || previous !== homeData || previous.records !== next.records) {
      throw new Error("The context has changed. Return to Home and review it again.");
    }
    homeData = next;
  }
});

function clearHome() {
  home.clear();
  homeData = null;
  byId("home-count").textContent = "";
  byId("home-more").hidden = true;
}

function discardContext() {
  clearHome();
  state.context = null;
  state.next = null;
  byId("workspace").hidden = true;
  byId("export").removeAttribute("href");
  byId("entry-list").replaceChildren();
  byId("load-more").hidden = true;
  for (const id of ["context-name", "context-description", "context-level", "context-role", "context-visibility",
                    "entries-title", "source-list", "grant-list", "grant-person", "public-summary", "sharing-summary"]) {
    byId(id).replaceChildren();
  }
  document.title = "bymyself.ai · Server";
}

function homeRecord(entry) {
  const id = state.context.id + "-" + entry.id;
  const timestamp = Date.parse(entry.created_at);
  // Each entry is a separate conversation. A name or article title cannot
  // impersonate the current user or merge unrelated notes with identical titles.
  const manual = entry.source_kind === "manual";
  const sourceName = entry.source || "Manual entry";
  const title = entry.title?.replace(/[\\/]/g, " ").trim() || "Entry " + entry.id;
  return {
    id, sourceID: id, sourceName, relativePath: title, text: entry.text,
    role: manual && entry.authored === 1 ? "user" : "transcript",
    timestamp: Number.isFinite(timestamp) ? timestamp : null,
    projectHint: manual ? "" : sourceName,
  };
}

function renderCoverage() {
  const n = homeData.records.length;
  const total = state.context.entry_count;
  const older = state.next != null;
  byId("home-count").textContent = n.toLocaleString() + " of " + total.toLocaleString() +
    (total === 1 ? " entry loaded" : " entries loaded") +
    (older ? " · Older entries excluded" : total !== n ? " · Refresh for newer entries" : "");
  byId("home-more").hidden = !older;
}

function pauseHome() {
  // Do not retain questions, drafts, suggestions, citations or temporary
  // projects behind another tab. Do not reset unrelated entry or token forms.
  if (state.context && state.view !== "home") {
    clearHome();
    return;
  }
  ++pageVersion;
  ++panelVersion;
  discardContext();
  welcome("Home paused", "Reopen this context to check access and load entries again.",
    "Reopen context", loadPage);
}

function showDialog(id) {
  const dialog = byId(id);
  const status = dialog.querySelector(".dialog-status");
  if (status) status.textContent = "";
  dialog.showModal();
}

async function action(element, callback) {
  const control = element.tagName === "FORM" ? element.querySelector("button:not([type=button])") : element;
  const dialog = element.closest("dialog");
  const status = dialog?.querySelector(".dialog-status");
  if (control.disabled) return;
  control.disabled = true;
  if (status) status.textContent = "";
  else notify();
  try {
    await callback();
  } catch (error) {
    if (dialog?.open && status) status.textContent = error.message;
    else notify(error.message, true);
    if (error.status === 401 && state.user) {
      clearPrivateState();
      await loadPage();
      notify("Your sign-in has expired. Sign in again to continue.", true);
    }
  } finally {
    control.disabled = false;
  }
}

function onForm(id, callback) {
  byId(id).addEventListener("submit", event => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    void action(form, () => callback(data, form));
  });
}

function button(text, callback) {
  const control = node("button", text, "text-button");
  control.type = "button";
  control.addEventListener("click", () => void action(control, callback));
  return control;
}

function confirmChange(title, message, verb) {
  const dialog = byId("confirm-dialog");
  byId("confirm-title").textContent = title;
  byId("confirm-message").textContent = message;
  byId("confirm-button").textContent = verb;
  dialog.returnValue = "cancel";
  return new Promise(resolve => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), {once: true});
    dialog.showModal();
  });
}

function showCredential(title, message, token) {
  byId("secret-title").textContent = title;
  byId("secret-message").textContent = message;
  byId("new-token").value = token;
  showDialog("secret-dialog");
}

function clearPrivateState() {
  discardContext();
  ++pageVersion;
  ++panelVersion;
  ++authVersion;
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  for (const form of document.forms) form.reset();
  for (const id of ["secret-title", "secret-message", "confirm-title", "confirm-message",
    "context-list", "people-list", "delete-name"]) byId(id).replaceChildren();
  byId("new-token").value = "";
  state.contexts = [];
  state.user = null;
  state.csrf = null;
  state.view = "home";
  renderAccount();
}

function renderAccount() {
  byId("login-button").hidden = !!state.user;
  byId("logout-button").hidden = !state.user;
  byId("people-button").hidden = !state.user?.owner;
  byId("create-context").hidden = !state.user?.owner;
  byId("session-name").textContent = state.user?.name || "";
}

function renderSidebar(selected) {
  const list = byId("context-list");
  list.replaceChildren();
  for (const ctx of state.contexts) {
    const link = node("a", undefined, "context-link");
    link.href = contextHash(ctx.id);
    if (ctx.id === selected) link.setAttribute("aria-current", "page");
    link.append(node("strong", ctx.name), node("span", label(ctx.level) + " · " + (ctx.published ? "Public" : "Restricted")));
    list.append(link);
  }
  byId("sidebar-empty").hidden = state.contexts.length > 0;
}

function welcome(title, message, controlText, callback) {
  byId("workspace").hidden = true;
  byId("welcome").hidden = false;
  byId("welcome-title").textContent = title;
  byId("welcome-message").textContent = message;
  byId("welcome-action").hidden = !controlText;
  byId("welcome-action").textContent = controlText || "";
  byId("welcome-action").onclick = callback || null;
  document.title = "bymyself.ai · Server";
}

function readEntry(entry) {
  const item = node("li");
  const meta = node("p", undefined, "entry-meta");
  const time = node("time");
  time.dateTime = entry.created_at;
  const date = new Date(entry.created_at);
  time.textContent = Number.isNaN(date.getTime()) ? entry.created_at : date.toLocaleString();
  meta.append(document.createTextNode((entry.source || "Manual entry") + " · " + label(entry.source_kind) + " · "), time);
  item.append(meta);
  if (entry.origin && entry.origin !== entry.source) item.append(node("p", entry.origin, "entry-meta"));
  if (entry.title) item.append(node("h3", entry.title));
  const long = entry.text.length > 680;
  item.append(node("p", long ? entry.text.slice(0, 680) + "…" : entry.text, long ? "entry-body entry-preview" : "entry-body"));
  if (long) {
    const full = node("details");
    full.append(node("summary", "Read full entry"), node("p", entry.text, "entry-body"));
    item.append(full);
  }
  if (entry.external_id) item.append(node("p", "Event ID · " + entry.external_id, "entry-meta"));
  return item;
}

function appendEntries(entries, next) {
  const list = byId("entry-list");
  list.append(...entries.map(readEntry));
  byId("entries-empty").hidden = list.children.length > 0;
  byId("entries-empty").textContent = state.context.role === "reader" ? "No entries have been shared here yet." : "This context has no entries yet.";
  state.next = next;
  // Pages arrive newest first. Replace the immutable array to refresh
  // membership indexes and re-bind citations to the new snapshot.
  homeData = { ...homeData, records: entries.map(homeRecord).reverse().concat(homeData.records) };
  renderCoverage();
  byId("load-more").hidden = next == null;
}

async function loadPage() {
  if (document.hidden) { pauseHome(); return; }
  const version = ++pageVersion;
  ++panelVersion;
  const prior = state.context;
  const same = prior && prior.id === selectedId();
  const viewer = state.user?.id;
  const local = same && homeData ? {
    projects: homeData.projects, projectEvidenceOverrides: homeData.projectEvidenceOverrides, continuity: homeData.continuity,
  } : null;
  discardContext();
  byId("retry").hidden = true;
  try {
    const [me, {contexts}] = await Promise.all([api("me"), api("contexts")]);
    if (pageVersion !== version || document.hidden) return;
    if (state.user && me.user?.id !== state.user.id) {
      clearPrivateState();
      return loadPage();
    }
    state.user = me.user;
    state.csrf = me.csrf;
    state.contexts = contexts;
    renderAccount();
    let id = selectedId();
    if (!id && contexts.length) {
      id = contexts[0].id;
      history.replaceState(null, "", contextHash(id));
    }
    renderSidebar(id);
    if (!id) {
      state.context = null;
      if (me.user?.owner) welcome("Build your first context", "Create a private context, then add entries yourself or connect a source.", "New context", () => showDialog("create-dialog"));
      else if (me.user) welcome("Your contexts", "Your server owner can grant you access to a context.");
      else welcome("Sign in to Server", "Sign in with your personal access token to open the contexts shared with you.", "Sign in", () => showDialog("login-dialog"));
      return;
    }
    const detail = await api(contextPath(id));
    if (pageVersion !== version || document.hidden) return;
    if (detail.context.id !== id || selectedId() !== id) return;
    // A second tab could have changed the cookie between the two requests.
    if (detail.viewer_id !== (me.user?.id ?? null)) {
      clearPrivateState();
      welcome("Sign-in changed", "Reopen this context to confirm access.", "Check access", loadPage);
      return;
    }
    const changed = !same || viewer !== me.user?.id || prior.role !== detail.context.role || prior.published !== detail.context.published;
    if (changed) {
      clearPersonalForms();
      state.view = "home";
    }
    state.context = detail.context;
    homeData = { records: [], projects: [], ...(!changed && local ? local : {}) };
    byId("workspace").hidden = false;
    byId("welcome").hidden = true;
    byId("context-name").textContent = state.context.name;
    document.title = state.context.name + " · bymyself.ai Server";
    byId("context-level").textContent = label(state.context.level);
    byId("context-visibility").textContent = state.context.published ? "Public" : "Restricted";
    byId("context-description").textContent = state.context.description || "";
    byId("context-role").textContent = state.user ? "Your access · " + label(state.context.role) : "Public reader";
    byId("export").href = "/api/" + contextPath(id) + "/export";
    const owner = state.context.role === "owner";
    byId("entries-title").textContent = state.context.entry_count + (state.context.entry_count === 1 ? " entry" : " entries");
    byId("entry-compose").hidden = !["owner", "contributor"].includes(state.context.role);
    for (const tab of document.querySelectorAll("[data-view]")) tab.hidden = !owner && !["home","entries"].includes(tab.dataset.view);
    byId("entry-list").replaceChildren();
    appendEntries(detail.entries, detail.next_before);
    await showView(state.view);
  } catch (error) {
    if (pageVersion !== version || document.hidden) return;
    discardContext();
    const restricted = [401,403,404].includes(error.status);
    welcome(restricted ? "Context unavailable" : "Server unavailable", restricted ? "Check the link and sign in with an account that has access." : error.message,
      restricted && !state.user ? "Sign in" : "", () => showDialog("login-dialog"));
    byId("retry").hidden = restricted;
  }
}

function clearPersonalForms() {
  byId("entry-form").reset();
  byId("entry-compose").open = false;
  byId("source-form").reset();
  byId("grant-form").reset();
}

async function showView(view) {
  const version = ++panelVersion;
  const ctx = state.context;
  if (!showable() || !views.includes(view)) return;
  if (ctx.role !== "owner" && !["home","entries"].includes(view)) return;
  if (view !== "home") home.clear();
  state.view = view;
  if (view === "home" && !homeData) return loadPage();
  for (const name of views) byId(name + "-panel").hidden = name !== view;
  for (const tab of document.querySelectorAll("[data-view]")) tab.setAttribute("aria-pressed", String(tab.dataset.view === view));
  if (view === "home") return home.open();
  if (view === "entries") return;
  const base = contextPath(ctx.id);
  try {
    if (view === "sources") {
      byId("source-list").replaceChildren();
      byId("sources-empty").hidden = true;
      const {sources} = await api(base + "/sources");
      if (panelVersion === version) renderSources(ctx, sources);
    } else {
      byId("grant-list").replaceChildren();
      byId("grant-person").replaceChildren();
      byId("public-controls").hidden = true;
      const [{users}, {grants}] = await Promise.all([api("users"), api(base + "/grants")]);
      if (panelVersion === version) renderSharing(ctx, users, grants);
    }
  } catch (error) {
    if (panelVersion === version) notify(error.message, true);
  }
}

function renderSources(ctx, sources) {
  const list = byId("source-list");
  list.replaceChildren();
  byId("sources-empty").hidden = sources.length > 0;
  for (const source of sources) {
    const item = node("li");
    const top = node("div", undefined, "item-top");
    top.append(node("strong", source.name), node("span", kindName(source.kind) + (source.active ? "" : " · Revoked"), "entry-meta"));
    item.append(top, node("p", source.origin, "muted"));
    if (source.active) {
      const details = node("details");
      details.append(node("summary", "Connection instructions"));
      if (source.kind === "jsonl" || source.kind === "rss") {
        const input = source.kind === "rss" ? "--url https://example.org/feed.xml" : "--file events.jsonl";
        details.append(node("p", "Run on the server host. Enter this source’s token at the prompt. Omit --once to keep collecting."));
        details.append(node("pre", "python3 bymyself-server.pyz connect " + source.kind + " --source " + source.id + " " + input + " --once"));
        if (source.kind === "jsonl") details.append(node("p", "Use one JSON object per line with external_id and text. You can also include a title."));
      } else {
        const endpoint = location.origin + "/api/ingest/" + encodeURIComponent(source.id);
        details.append(node("p", "Configure your producer to POST JSON to this endpoint. Use a stable external_id for each event so retries keep a single entry."));
        details.append(node("pre", endpoint), node("pre", 'Authorization: Bearer <source-token>\nContent-Type: application/json\n\n{"external_id":"event-001","title":"Meeting notes","text":"Reviewed minutes from the meeting."}'));
      }
      const actions = node("div", undefined, "item-actions");
      actions.append(button("Rotate token", async () => {
        if (!await confirmChange("Rotate source token?", "The current token for “" + source.name + "” will stop working. Update the producer with the new token.", "Rotate token")) return;
        const auth = authVersion;
        const result = await create(contextPath(ctx.id) + "/sources/" + encodeURIComponent(source.id) + "/rotate", {});
        if (auth === authVersion) showCredential("New token for " + source.name, "Save this token now and update the producer. It can submit entries only to “" + ctx.name + "”.", result.token);
      }), button("Revoke source", async () => {
        if (!await confirmChange("Revoke source?", "“" + source.name + "” will lose permission to submit entries. Entries already collected remain in this context.", "Revoke source")) return;
        await remove(contextPath(ctx.id) + "/sources/" + encodeURIComponent(source.id));
        if (state.context?.id === ctx.id && state.view === "sources") await showView("sources");
      }));
      item.append(details, actions);
    }
    list.append(item);
  }
}

function kindName(kind) {
  return ({rss:"RSS / Atom", jsonl:"JSONL file", connector:"Connector", webhook:"Webhook", manual:"Manual"})[kind] || label(kind);
}

function renderSharing(ctx, users, grants) {
  byId("context-level-choice").value = ctx.level;
  byId("sharing-summary").textContent = ctx.published
    ? "Anyone who can reach this server can read and export this context. Named contributors can also add entries."
    : "This context is restricted to its owner and the people you grant access to.";
  const members = users.filter(user => !user.owner);
  const select = byId("grant-person");
  select.replaceChildren(new Option(members.length ? "Choose a person" : "Create a person first", ""));
  for (const user of members) select.add(new Option(user.name, user.id));
  select.disabled = !members.length;
  byId("grant-button").disabled = !members.length;
  select.onchange = () => {
    const grant = grants.find(item => item.user_id === select.value);
    byId("grant-form").elements.role.value = grant?.role || "reader";
  };
  const list = byId("grant-list");
  list.replaceChildren();
  const owner = node("li");
  const line = node("div", undefined, "item-top");
  line.append(node("strong", state.user.name), node("span", "Owner", "entry-meta"));
  owner.append(line);
  list.append(owner);
  for (const grant of grants) {
    const item = node("li");
    const top = node("div", undefined, "item-top");
    const revoke = button("Remove grant", async () => {
      const message = "Remove " + grant.name + "’s " + grant.role + " grant for “" + ctx.name + "”?" +
        (ctx.published ? " This context will remain publicly readable." : "");
      if (!await confirmChange("Remove access grant?", message, "Remove grant")) return;
      await remove(contextPath(ctx.id) + "/grants/" + encodeURIComponent(grant.user_id));
      if (state.context?.id === ctx.id && state.view === "sharing") await showView("sharing");
    });
    top.append(node("strong", grant.name), node("span", label(grant.role), "entry-meta"), revoke);
    item.append(top);
    list.append(item);
  }
  byId("public-controls").hidden = ctx.level !== "open";
  byId("public-summary").textContent = ctx.published
    ? "Published contexts appear to everyone who can reach this server. Making this context private keeps named grants in place. People may retain copies they already exported."
    : "Publishing lists this context and makes all its current and future entries readable and exportable without signing in.";
  byId("publish-button").textContent = ctx.published ? "End public access" : "Publish context";
}

async function openPeople() {
  const dialog = byId("people-dialog");
  const list = byId("people-list");
  list.replaceChildren();
  showDialog("people-dialog");
  try {
    const {users} = await api("users");
    if (!dialog.open) return;
    renderPeople(users);
  } catch (error) {
    dialog.querySelector(".dialog-status").textContent = error.message;
  }
}

function renderPeople(users) {
  const list = byId("people-list");
  list.replaceChildren();
  for (const user of users) {
    const item = node("li");
    const top = node("div", undefined, "item-top");
    top.append(node("strong", user.name));
    if (user.owner) top.append(node("span", "Owner", "entry-meta"));
    else top.append(button("Revoke sign-in", async () => {
      if (!await confirmChange("Revoke person’s sign-in?", "“" + user.name + "” will lose their token, sessions and named grants across this server.", "Revoke sign-in")) return;
      await remove("users/" + encodeURIComponent(user.id));
      const {users: remaining} = await api("users");
      renderPeople(remaining);
      if (state.context && state.view === "sharing") await showView("sharing");
    }));
    item.append(top);
    list.append(item);
  }
}

for (const option of byId("create-form").elements.level.options) byId("context-level-choice").add(option.cloneNode(true));

document.querySelector(".skip").addEventListener("click", event => {
  event.preventDefault();
  byId("main").focus();
});
for (const closer of document.querySelectorAll("[data-close]")) closer.addEventListener("click", () => closer.closest("dialog").close());
for (const dialog of document.querySelectorAll("dialog")) {
  dialog.addEventListener("close", () => {
    dialog.querySelector("form")?.reset();
    if (dialog.id === "secret-dialog") {
      byId("new-token").value = "";
      byId("secret-title").textContent = "";
      byId("secret-message").textContent = "";
    }
    if (dialog.id === "people-dialog") byId("people-list").replaceChildren();
    if (dialog.id === "delete-dialog") { deleting = null; byId("delete-name").textContent = ""; }
  });
}

byId("login-button").addEventListener("click", () => showDialog("login-dialog"));
byId("create-context").addEventListener("click", () => showDialog("create-dialog"));
byId("people-button").addEventListener("click", openPeople);
byId("manage-people").addEventListener("click", openPeople);
byId("retry").addEventListener("click", loadPage);
for (const tab of document.querySelectorAll("[data-view]")) tab.addEventListener("click", () => {
  notify();
  void showView(tab.dataset.view);
});
for (const id of ["refresh", "home-refresh"]) {
  byId(id).addEventListener("click", event => void action(event.currentTarget, loadPage));
}
byId("copy-link").addEventListener("click", event => void action(event.currentTarget, async () => {
  const link = location.origin + "/" + contextHash(state.context.id);
  try {
    await navigator.clipboard.writeText(link);
    notify("Context link copied. The context’s access settings still apply.");
  } catch {
    window.prompt("Copy this context link. The context’s access settings still apply.", link);
  }
}));
byId("copy-token").addEventListener("click", async () => {
  const input = byId("new-token");
  const status = byId("secret-dialog").querySelector(".dialog-status");
  try {
    await navigator.clipboard.writeText(input.value);
    status.textContent = "Token copied.";
  } catch {
    input.focus();
    input.select();
    status.textContent = "Token selected. Use your browser’s Copy command.";
  }
});

onForm("login-form", async (data, form) => {
  await create("login", {token: data.token.trim()});
  ++authVersion;
  form.reset();
  byId("login-dialog").close();
  await loadPage();
});
byId("logout-button").addEventListener("click", event => void action(event.currentTarget, async () => {
  ++pageVersion;
  ++panelVersion;
  discardContext();
  await create("logout", {});
  clearPrivateState();
  history.replaceState(null, "", "/");
  await loadPage();
}));
onForm("create-form", async data => {
  const {context} = await create("contexts", data);
  byId("create-dialog").close();
  location.hash = contextHash(context.id);
});
onForm("entry-form", async (data, form) => {
  const id = state.context.id;
  await create(contextPath(id) + "/entries", data);
  if (state.context?.id === id) {
    form.reset();
    byId("entry-compose").open = false;
    await loadPage();
    notify("Entry saved.");
  }
});
onForm("source-form", async (data, form) => {
  const ctx = state.context;
  const auth = authVersion;
  const {source, token} = await create(contextPath(ctx.id) + "/sources", {...data, authorized: data.authorized === "on"});
  if (auth !== authVersion) return;
  form.reset();
  showCredential("Token for " + source.name, "Save this token now. It gives the producer permission to add entries to “" + ctx.name + "”. Connection instructions are under Sources.", token);
  if (state.context?.id === ctx.id && state.view === "sources") await showView("sources");
});
onForm("person-form", async (data, form) => {
  const auth = authVersion;
  const {user, token} = await create("users", data);
  if (auth !== authVersion) return;
  form.reset();
  byId("people-dialog").close();
  showCredential("Sign-in token for " + user.name, "Give this personal token privately to " + user.name + ". It is shown once. Choose their access in the context’s Sharing section.", token);
  if (state.context && state.view === "sharing") await showView("sharing");
});
byId("delete-context").addEventListener("click", () => {
  deleting = state.context;
  byId("delete-name").textContent = deleting.name;
  showDialog("delete-dialog");
});
onForm("delete-form", async data => {
  const ctx = deleting;
  if (!ctx || data.confirm_name !== ctx.name) throw new Error("Type the complete name exactly as shown.");
  await create(contextPath(ctx.id) + "/delete", data);
  byId("delete-dialog").close();
  history.replaceState(null, "", "/");
  await loadPage();
  notify("Context deleted.");
});
onForm("level-form", async data => {
  const ctx = state.context;
  if (ctx.level === data.level) return;
  if (ctx.published && !await confirmChange("Change level and end public access?", "Only named people with access will be able to open this context. Previously exported copies stay with their recipients.", "Change level")) {
    byId("context-level-choice").value = ctx.level;
    return;
  }
  await api(contextPath(ctx.id) + "/level", {method: "PATCH", body: {level: data.level}});
  await loadPage();
  notify("Context level updated.");
});
onForm("grant-form", async data => {
  const ctx = state.context;
  await create(contextPath(ctx.id) + "/grants", data);
  if (state.context?.id === ctx.id && state.view === "sharing") {
    await showView("sharing");
    notify("Access saved for this context.");
  }
});
byId("publish-button").addEventListener("click", event => void action(event.currentTarget, async () => {
  const ctx = state.context;
  const published = !ctx.published;
  const message = published
    ? "Anyone who can reach this server will be able to find, read and export every current and future entry in “" + ctx.name + "”."
    : "This context will be removed from public access. Named grants and previously exported copies remain.";
  if (!await confirmChange(published ? "Publish this context?" : "End public access?", message, published ? "Publish" : "End public access")) return;
  await api(contextPath(ctx.id), {method: "PATCH", body: {published}});
  await loadPage();
  notify(published ? "Public access is on." : "Public access ended.");
}));
async function moreEntries() {
  if (!showable() || state.next == null) return;
  if (!homeData) {
    const prior = state.context.id;
    await loadPage();
    if (!showable() || prior !== state.context.id || !homeData || state.next == null) return;
  }
  const version = pageVersion;
  const ctx = state.context;
  const before = state.next;
  let detail;
  try {
    detail = await api(contextPath(ctx.id) + "?before=" + encodeURIComponent(before));
  } catch (error) {
    if (version !== pageVersion) return;
    if ([401,403,404].includes(error.status)) {
      ++pageVersion;
      discardContext();
      welcome("Context unavailable", "Check that you still have permission to open this context.",
        "Check access", loadPage);
    }
    throw error;
  }
  if (version !== pageVersion || ctx !== state.context || state.next !== before || !homeData || !showable()) return;
  if (detail.context.id !== ctx.id || detail.viewer_id !== (state.user?.id ?? null) ||
      detail.context.role !== ctx.role || detail.context.published !== ctx.published) {
    discardContext();
    await loadPage();
    return;
  }
  state.context = detail.context;
  byId("entries-title").textContent = state.context.entry_count + (state.context.entry_count === 1 ? " entry" : " entries");
  appendEntries(detail.entries, detail.next_before);
  if (state.view === "home") await home.open();
}
for (const id of ["home-more", "load-more"]) {
  byId(id).addEventListener("click", event => void action(event.currentTarget, moreEntries));
}

document.addEventListener("visibilitychange", () => { if (document.hidden) pauseHome(); });

window.addEventListener("hashchange", () => {
  notify();
  void loadPage();
});
window.addEventListener("pagehide", clearPrivateState);
window.addEventListener("pageshow", event => {
  if (event.persisted) void loadPage();
});
void loadPage();
