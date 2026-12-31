"use strict";

const { app, BrowserWindow, dialog, ipcMain, Menu, session } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { aiHistories } = require("./ai-histories.cjs");

const { guest, verifyBoundary } = require("./offline-boundary.cjs");
const windows = process.platform === "win32";
const guardOnly = process.argv.includes("--verify-windows-guard");
if (!verifyBoundary()) {
  if (windows) {
    if (!guardOnly) dialog.showErrorBox("Offline workspace unavailable",
      "Open bymyself.ai with the supplied Windows Sandbox launcher. The vault stays closed.");
    process.exit(73);
  }
  process.stderr.write("bymyself.ai requires the offline launcher. The vault stays closed.\n");
  process.exit(1);
}
if (guardOnly) process.exit(windows ? 0 : 1);

const verifying = process.argv.includes("--verify-local-inference");
const verificationFolder = verifying ? fs.mkdtempSync(path.join(os.tmpdir(), "bymyself-smoke-")) : null;
const reportPath = verifying ? process.env.BYMYSELF_SMOKE_LOG : undefined;
const page = path.join(__dirname, "app.html");
const pageURL = pathToFileURL(page).href;
const vaultFilename = "index.html";
const exportFilenames = new Set([vaultFilename, "data.json", "listing.json", "share.bymyself.json"]);
const fixtureText = "Synthetic desktop fixture. Implement the Swift compiler and review the Git repository unit tests.";
const fixtureRollout = "rollout-local-inference-smoke.jsonl";
// Keep the existing profile so upgrades retain local settings.
const profile = verificationFolder ?? path.join(app.getPath("appData"), "BYMYSELF.ai");
app.enableSandbox();
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-component-update");
app.commandLine.appendSwitch("disable-breakpad");
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND");
app.commandLine.appendSwitch("force-webrtc-ip-handling-policy", "disable_non_proxied_udp");
fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
app.setPath("userData", profile);
app.setPath("sessionData", profile);
if (windows && !verifying) app.setPath("downloads", guest.output);
let mainWindow;

function localResource(url) {
  return url === pageURL || url === "about:blank" || url === "about:srcdoc" || url.startsWith("blob:");
}

function fromApp(event, window) {
  return event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame &&
    event.senderFrame?.url === pageURL;
}

function handleAIHistories(window) {
  // A sandbox session sees only the dedicated input tree. Never discover
  // host folders through inherited overrides. Verification uses fictional files.
  const localRoot = verifying ? verificationFolder : windows ? guest.input : null;
  const folders = localRoot ? { documents: path.join(localRoot, "Documents"),
    desktop: path.join(localRoot, "Desktop") } :
    { documents: app.getPath("documents"), desktop: app.getPath("desktop") };
  const histories = aiHistories(localRoot ?? os.homedir(), localRoot ? {} : process.env, folders);
  let detection;
  let active;
  const cancel = () => {
    const prior = active;
    active = null;
    prior?.files.return().catch(() => {});
  };
  const handle = (action, callback) => ipcMain.handle("bymyself:histories:" + action, (event, value) => {
    if (!fromApp(event, window)) throw new Error("Invalid AI source request.");
    return callback(value);
  });
  handle("discover", refresh => {
    if (refresh === true || !detection) detection = histories.discover();
    return detection;
  });
  handle("start", request => {
    const files = histories.start(request);
    cancel();
    active = { token: randomUUID(), files, pending: false };
    return active.token;
  });
  handle("next", async token => {
    const current = active;
    if (!current || token !== current.token || current.pending) return null;
    current.pending = true;
    try {
      const { value, done } = await current.files.next();
      if (active !== current) return null;
      if (done) active = null;
      return value ?? null;
    } finally {
      current.pending = false;
    }
  });
  handle("cancel", token => { if (active && token === active.token) cancel(); });
  window.webContents.on("did-start-navigation", event => {
    if (event.isMainFrame && !event.isSameDocument) cancel();
  });
  window.once("closed", cancel);
}

function createWindow(localSession, onSave) {
  const window = new BrowserWindow({
    title: "bymyself.ai",
    icon: path.join(__dirname, "icon.png"),
    width: 1140,
    height: 820,
    minWidth: 380,
    minHeight: 440,
    show: !verifying,
    webPreferences: {
      session: localSession,
      preload: path.join(__dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      devTools: false,
      spellcheck: false,
      backgroundThrottling: !verifying,
    },
  });
  const { webContents } = window;
  webContents.on("page-title-updated", event => event.preventDefault());
  webContents.on("will-navigate", event => event.preventDefault());
  webContents.on("will-redirect", event => event.preventDefault());
  webContents.on("will-frame-navigate", event => {
    if (event.isMainFrame || !["about:blank", "about:srcdoc"].includes(event.url)) {
      event.preventDefault();
    }
  });
  webContents.on("will-attach-webview", event => event.preventDefault());
  webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  localSession.on("will-download", (event, item, origin) => {
    const filename = item.getFilename();
    if (origin !== webContents || !item.getURL().startsWith("blob:") || !exportFilenames.has(filename)) {
      event.preventDefault();
      return;
    }
    if (onSave) {
      item.setSavePath(path.join(verificationFolder, filename));
      item.once("done", (_event, state) => onSave(state));
      return;
    }
    item.setSaveDialogOptions({
      title: filename === vaultFilename ? "Save encrypted bymyself.ai vault" : "Save local bymyself.ai export",
      defaultPath: windows ? path.join(guest.output, filename) : filename,
    });
  });
  return window;
}

function configureSession(localSession) {
  localSession.enableNetworkEmulation({ offline: true });
  localSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !localResource(details.url) });
  });
  localSession.setPermissionCheckHandler(() => false);
  localSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  localSession.setDevicePermissionHandler(() => false);
  localSession.setSpellCheckerEnabled(false);
}

async function runPageVerification(passphrase, fixture, savedVault) {
  const byId = id => document.getElementById(id);
  const waitFor = async (predicate, description) => {
    const timeout = Date.now() + 15_000;
    while (!predicate()) {
      if (Date.now() > timeout) throw new Error("Timed out verifying " + description);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  };

  if (!crypto.subtle || typeof require !== "undefined" || typeof process !== "undefined") {
    throw new Error("The packaged page requires Web Crypto and a sandboxed renderer.");
  }
  if (document.title !== "bymyself.ai" || document.querySelector(".product p")?.textContent !== "bymyself.ai") {
    throw new Error("The window and workspace must display the lowercase product name.");
  }
  const networkBlocked = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), 3000);
    document.addEventListener("securitypolicyviolation", event => {
      if (event.effectiveDirective === "connect-src") {
        clearTimeout(timer);
        resolve(true);
      }
    }, { once: true });
    fetch("http://127.0.0.1:49492/").catch(() => {});
  });
  if (!networkBlocked) throw new Error("The renderer did not report its connect-src restriction.");

  const gardenName = "Community beds";
  const decision = "We decided to water the garden on Tuesday and Friday mornings.";
  const repeated = decision.slice(0, -1) + "!";
  const revised = "We switched the watering schedule to Monday and Thursday mornings because the gate is locked on Tuesdays.";
  const practice = "I installed drip irrigation in the Cafe\u0301 planters 🌱.";
  const prefix = "> " + practice + "\n\n" + "💧".repeat(2000) + "\n\n- ";
  const card = name => [...byId("projects-list").children].find(row => row.querySelector("strong").textContent === name);
  const buildGarden = async () => {
    card(gardenName).querySelector(".build-brief").click();
    await waitFor(() => byId("brief-dialog").querySelector(".brief-source"), "building a fixture project brief");
    return byId("brief-dialog");
  };

  // Exercise the packaged UI through its public controls. Only boolean
  // results leave this renderer, never queries, excerpts or reviewed text.
  const checkpoint = "Confirm garden access with the Monday volunteer.";
  const home = selector => byId("home-panel").querySelector(selector);
  const currentClaim = text => [...byId("home-panel").querySelectorAll(".ct-stream > .ct-evidence .ct-claim")]
    .find(row => row.querySelector(".ct-quote")?.textContent === text);
  const edit = (element, value) => {
    element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };
  async function expectHome() {
    await waitFor(() => home(".ct-content h2"), "opening project Home");
    if (byId("home-panel").hidden || byId("home-tab").getAttribute("aria-pressed") !== "true") {
      throw new Error("Home must be the first workspace after unlock.");
    }
  }
  async function selectGarden() {
    await expectHome();
    const project = [...byId("home-panel").querySelectorAll(".ct-project")]
      .find(row => row.querySelector("strong")?.textContent === gardenName);
    if (!project) throw new Error("The saved garden is missing from Home.");
    project.click();
    if (home(".ct-content h2").textContent !== gardenName || /private cottage|school greenhouse/.test(home(".ct-stream").textContent)) {
      throw new Error("Home must show only the chosen project's evidence.");
    }
  }
  async function ask(question) {
    const input = byId("ct-question");
    edit(input, question);
    input.form.requestSubmit();
    await waitFor(() => !input.disabled && home(".ct-answers .ct-prompt")?.textContent === question, "a local answer");
  }
  async function verifyHandoff(chosen, omitted) {
    // Test the explicit copy action in memory. Never touch the guest or host
    // clipboard, change a permission handler or grant clipboard access.
    const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const copies = [];
    const stub = { writeText: async text => { copies.push(text); } };
    Object.defineProperty(navigator, "clipboard", { value: stub, configurable: true });
    try {
      if (navigator.clipboard !== stub) throw new Error("Cannot isolate the handoff clipboard.");
      currentClaim(chosen).querySelector(".ct-pin").click();
      home(".ct-handoff-open").click();
      const dialog = document.querySelector(".ct-handoff[open]");
      const preview = byId("ct-preview");
      const approved = byId("ct-approved");
      const copy = dialog.querySelector(".ct-copy");
      if (dialog.querySelectorAll(".ct-choice input:checked").length !== 1 ||
          !preview.value.includes(chosen) || preview.value.includes(omitted) ||
          /sync\.jsonl|Hold the announcement|Check both phones/.test(preview.value) || approved.checked || !copy.disabled) {
        throw new Error("Only pinned evidence belongs in an unapproved handoff.");
      }
      approved.click();
      if (copy.disabled) throw new Error("Reviewing a valid draft must allow explicit copy.");
      edit(preview, preview.value + "\npassword=fixture-only");
      if (!approved.disabled || approved.checked || !copy.disabled ||
          preview.dispatchEvent(new Event("copy", { cancelable: true }))) {
        throw new Error("A sensitive edit must revoke approval and block direct copy.");
      }
      dialog.querySelector(".ct-mask").click();
      if (preview.value.includes("fixture-only") || !preview.value.includes(chosen) || !copy.disabled || approved.checked) {
        throw new Error("Masking must preserve the evidence and require fresh review.");
      }
      approved.click();
      edit(preview, preview.value + "\nConfirm before acting.");
      if (approved.checked || !copy.disabled || copies.length) throw new Error("An edit reused a stale approval.");
      const final = preview.value;
      approved.click();
      copy.click();
      await waitFor(() => copies.length && !approved.checked && copy.disabled, "copying a reviewed handoff");
      if (copies.length !== 1 || copies[0] !== final) throw new Error("Copy must contain only the approved text.");
      dialog.querySelector(".ct-close").click();
      if (byId("ct-preview")) throw new Error("Closing a draft must clear its text.");
    } finally {
      if (previous) Object.defineProperty(navigator, "clipboard", previous);
      else delete navigator.clipboard;
    }
  }
  async function verifySampleHome() {
    await expectHome();
    const original = "We decided to ship the mobile app on Friday.";
    const change = "We moved the mobile release to Monday because offline sync failed on older phones.";
    if (!home(".ct-content h2").textContent.includes("Orchard")) throw new Error("The recent sample project was not selected.");
    home(".ct-changes").click();
    await waitFor(() => home(".ct-answer") && !byId("ct-question").disabled, "finding changes since review");
    if (!currentClaim(change) || currentClaim(original)) throw new Error("Changes must exclude previously reviewed messages.");
    home(".ct-reset").click();
    const question = "Why did we move the release?";
    await ask(question);
    if (!currentClaim(change)) throw new Error("The answer is missing the release decision.");
    await ask("Why?");
    if (!currentClaim(change) || !currentClaim(original) || home(".ct-past h3")?.textContent !== question) {
      throw new Error("The follow-up lost the earlier question or decision history.");
    }
    currentClaim(change).querySelector(".ct-cite").click();
    const source = document.querySelector(".ct-source[open]");
    const mark = source?.querySelector(".ct-record pre mark");
    if (mark?.textContent !== change || !mark.previousSibling?.textContent.includes("Hold the announcement.")) {
      throw new Error("The Home citation must highlight the exact decision in context.");
    }
    source.querySelector(".ct-close").click();
    await verifyHandoff(change, original);
    const testing = "What still needs testing?";
    await ask(testing);
    if (home(".ct-stream").textContent.includes("second test")) throw new Error("Unreviewed evidence entered an answer.");
    const suggestion = () => [...byId("home-panel").querySelectorAll(".ct-idea")]
      .find(row => row.querySelector("strong").textContent.includes("Orchard"));
    if (!suggestion()) throw new Error("Missing the suggested QA conversation.");
    suggestion().querySelector(".ct-dismiss").click();
    await waitFor(() => home(".ct-restore") && !suggestion(), "dismissing a suggestion");
    home(".ct-restore").click();
    await waitFor(suggestion, "restoring a suggestion");
    suggestion().querySelector(".ct-inspect").click();
    const review = document.querySelector(".ct-review[open]");
    const accept = review.querySelector(".ct-accept");
    if (!accept.disabled || !byId("ct-project-name").readOnly || review.querySelector("input:checked")) {
      throw new Error("A suggested addition must wait for an explicit selection.");
    }
    review.querySelector(".ct-options input").click();
    accept.click();
    await waitFor(() => !review.open && home(".ct-alert")?.textContent.includes("Project updated"), "approving an addition");
    await ask(testing);
    if (suggestion() || !home(".ct-stream > .ct-evidence")?.textContent.includes("second test")) {
      throw new Error("Only reviewed additions should become searchable within this project.");
    }
    return { conversationalSearchVerified: true, continuityCitationVerified: true,
      reviewedHandoffVerified: true, suggestionReviewVerified: true };
  }

  await waitFor(() => !byId("authenticate").hidden, "the local vault form");
  if (savedVault) {
    if (savedVault.includes(checkpoint)) throw new Error("The next step was exported as plaintext.");
    byId("action").value = "open";
    byId("action").dispatchEvent(new Event("change"));
    const files = new DataTransfer();
    files.items.add(new File([savedVault], "index.html", { type: "text/html" }));
    byId("vault-file").files = files.files;
    byId("passphrase").value = passphrase;
    byId("authenticate").requestSubmit();
    await waitFor(() => !byId("workspace").hidden, "opening the saved vault");
    await selectGarden();
    if (!home(".ct-step")?.textContent.includes(checkpoint)) throw new Error("The saved next step was lost.");
    home(".ct-changes").click();
    await waitFor(() => home(".ct-answer")?.textContent.includes("No messages have changed"), "the reopened checkpoint");
    byId("dataset-tab").click();
    await waitFor(() => !byId("import-ai").disabled, "restoring the detected Codex selection");
    if (!byId("context-folders").querySelector('[value="desktop"]').checked ||
        byId("context-folders").querySelector('[value="documents"]').checked) {
      throw new Error("The reopened vault must remember only approved folders.");
    }
    if (!byId("results").textContent.includes("Synthetic desktop fixture.")) {
      throw new Error("The reopened vault lost the synthetic transcript.");
    }
    byId("classification-tab").click();
    if (!byId("inference-log-entries").textContent.includes("Engineering")) {
      throw new Error("The reopened vault lost its classification history.");
    }
    byId("projects-tab").click();
    if (!byId("projects-list").textContent.includes("1 included conversation")) {
      throw new Error("The reopened project lost the conversation added from Library.");
    }
    byId("projects-list").querySelector(".build-brief").click();
    const dialog = byId("brief-dialog");
    await waitFor(() => dialog.querySelector(".brief-source"), "a project brief from the reopened vault");
    if (!dialog.querySelector(".brief-stats").textContent.includes("1 message reused")) {
      throw new Error("The reopened vault must reuse its indexed message.");
    }
    dialog.querySelector(".brief-timeline").click();
    await waitFor(() => dialog.querySelector(".brief-source"), "the saved user direction");
    const excerpt = dialog.querySelector(".brief-excerpt").textContent;
    dialog.querySelector(".brief-source").click();
    await waitFor(() => dialog.querySelector("mark"), "the highlighted source");
    if (!fixture.text.includes(excerpt) || dialog.querySelector("mark").textContent !== excerpt) {
      throw new Error("The brief citation must highlight the exact saved passage.");
    }
    dialog.querySelector(".brief-close").click();
    await buildGarden();
    if (!dialog.querySelector(".brief-stats").textContent.includes("6 messages reused") ||
        /private cottage|school greenhouse/.test(dialog.textContent) ||
        Number(byId("inference-log-count").textContent) !== 121) {
      throw new Error("Saved project scope, index or classification count changed after reopening.");
    }
    const row = [...dialog.querySelectorAll(".brief-item")].find(item => item.textContent.includes(practice));
    row.querySelector(".brief-source").click();
    await waitFor(() => dialog.querySelector("mark"), "opening the original user report");
    const mark = dialog.querySelector("mark");
    if (mark.textContent !== practice || mark.previousSibling.textContent !== prefix) {
      throw new Error("The source must highlight the precise Unicode passage after the quoted copy.");
    }
    dialog.querySelector(".brief-back").click();
    dialog.querySelector(".brief-timeline").click();
    const changes = dialog.querySelectorAll(".brief-track .brief-item");
    if (changes.length !== 2 || changes[0].querySelectorAll(".brief-source").length !== 2 ||
        !changes[1].hasAttribute("data-change") || !dialog.querySelector(".brief-undated")) {
      throw new Error("The saved timeline lost a repeated decision, reversal or undated instruction.");
    }
    const links = dialog.querySelectorAll(".brief-track .brief-source");
    for (const [index, expected] of [decision, repeated, revised].entries()) {
      links[index].click();
      await waitFor(() => dialog.querySelector("mark"), "opening a decision source");
      if (dialog.querySelector("mark").textContent !== expected) throw new Error("Incorrect decision source.");
      dialog.querySelector(".brief-back").click();
    }
    dialog.querySelector(".brief-narrative").click();
    if (!dialog.querySelector(".brief-model") || !dialog.querySelector(".brief-generate").disabled) {
      throw new Error("Generation must wait for local model selection.");
    }
    return { readyForModel: true, checkpointReopenVerified: true };
  }

  byId("explore-sample").click();
  const sampleEvidence = await verifySampleHome();
  byId("dataset-tab").click();
  byId("sample-search").click();
  byId("results").querySelector("button").click();
  byId("read-conversation").click();
  if (!byId("project-conversation").open || !byId("project-conversation-messages").textContent.includes("Thursday") ||
      !byId("import-panel").hidden || !byId("add-to-project").hidden) {
    throw new Error("The sample must show fictional conversation context in a read-only library.");
  }
  byId("project-conversation-close").click();
  byId("sample-brief").click();
  await waitFor(() => document.querySelector(".brief-timeline"), "the sample decision timeline");
  document.querySelector(".brief-timeline").click();
  const events = document.querySelectorAll(".brief-track .brief-item");
  if (events.length !== 2 || events[0].querySelectorAll(".brief-source").length !== 2 ||
      !events[1].hasAttribute("data-change") || !document.querySelector(".brief-undated")) {
    throw new Error("Sample decisions must group repeats and preserve the later change and undated instruction.");
  }
  document.querySelector(".brief-narrative").click();
  const modelPicker = document.querySelector(".brief-model");
  const generate = document.querySelector(".brief-generate");
  if (!generate.disabled) throw new Error("Narrative generation must wait for an explicit selection.");
  const selection = new DataTransfer();
  selection.items.add(new File(["GGUF"], "invalid.gguf"));
  modelPicker.files = selection.files;
  modelPicker.dispatchEvent(new Event("change"));
  generate.click();
  await waitFor(() => document.querySelector(".brief-model-status[data-error]"), "rejecting incompatible weights");
  document.querySelector(".brief-highlights").click();
  if (!document.querySelector(".brief-source")) throw new Error("Highlights must remain available without a model.");
  document.querySelector(".brief-close").click();
  byId("sample-discovery").click();
  const discovery = byId("brief-dialog");
  if (discovery.querySelectorAll(".discovery-project:checked").length !== 3 ||
      discovery.querySelector(".discovery-topic")) throw new Error("Discovery must wait for explicit analysis.");
  discovery.querySelector(".discovery-run").click();
  await waitFor(() => discovery.querySelector(".discovery-expertise"), "cross-project discovery");
  if (!discovery.textContent.includes("soil moisture")) throw new Error("Missing shared knowledge.");
  discovery.querySelector(".discovery-expertise").click();
  if (discovery.textContent.includes("soil moisture") || !discovery.textContent.includes("drip irrigation")) {
    throw new Error("Expertise must distinguish personal work from discussion.");
  }
  discovery.querySelector(".discovery-summary").click();
  const quote = discovery.querySelector(".brief-excerpt").textContent;
  discovery.querySelector(".brief-source").click();
  await waitFor(() => discovery.querySelector("mark"), "opening a cross-project citation");
  if (discovery.querySelector("mark").textContent !== quote) throw new Error("Wrong discovery citation.");
  discovery.querySelector(".brief-close").click();
  byId("exit-sample").click();
  if (byId("home-panel").textContent || document.querySelector(".ct-dialog")) {
    throw new Error("Exiting the sample must clear its project evidence and drafts.");
  }
  byId("passphrase").value = byId("confirm").value = passphrase;
  byId("authenticate").requestSubmit();
  await waitFor(() => !byId("workspace").hidden && !byId("import").disabled, "fresh vault creation");
  await expectHome();
  if (!home(".ct-import") || home(".ct-step, .ct-claim, .ct-idea, #ct-question")) {
    throw new Error("A fresh vault must invite import without showing sample data.");
  }
  byId("classification-tab").click();
  if (byId("enable-inference").hidden || !byId("enable-inference").disabled ||
      !byId("classification-run").hidden || Number(byId("inference-log-count").textContent) !== 0) {
    throw new Error("Classification must wait for records and an explicit start.");
  }

  byId("dataset-tab").click();
  const codex = byId("ai-providers").querySelector('[value="codex"]');
  await waitFor(() => !codex.disabled, "detecting the local Codex history");
  const documents = byId("context-folders").querySelector('[value="documents"]');
  if (codex.checked || documents.checked || documents.disabled || !byId("import-ai").disabled ||
      byId("results").children.length || !codex.parentElement.textContent.includes("sessions") ||
      !documents.parentElement.textContent.includes("Documents")) {
    throw new Error("Detected histories must require selection before import.");
  }
  codex.click();
  byId("context-folders").querySelector('[value="desktop"]').click();
  byId("ai-histories").requestSubmit();
  await waitFor(() => byId("status").textContent.includes("Imported 1 interaction."), "automatic Codex import");
  byId("ai-histories").requestSubmit();
  await waitFor(() => byId("status").textContent.includes("1 unchanged file skipped."), "refresh deduplication");

  byId("source-kind").value = "codex";
  const files = new DataTransfer();
  files.items.add(new File(
    [fixture.contents], fixture.filename, { type: "application/jsonl" },
  ));
  byId("transcripts").files = files.files;
  byId("importer").requestSubmit();
  await waitFor(() => byId("status").textContent.includes("1 already in the vault."), "manual transcript import");

  const extraCount = 120;
  const batch = new DataTransfer();
  for (let index = 0; index < extraCount; index++) {
    const text = index % 2 === 0 ? fixture.text : "An unrelated violet finch sat on the alpine branch.";
    batch.items.add(new File([text], `classification-fixture-${index}.txt`, { type: "text/plain" }));
  }
  byId("source-kind").value = "genericFolder";
  byId("transcripts").files = batch.files;
  byId("importer").requestSubmit();
  await waitFor(() => byId("status").textContent.includes(`Imported ${extraCount} interactions.`),
    "importing a multi-batch classification fixture");

  byId("projects-tab").click();
  byId("project-name").value = "Swift compiler";
  byId("project-description").value = "Implement the Swift compiler and review the Git repository unit tests.";
  byId("project-form").requestSubmit();
  await waitFor(() => byId("projects-list").textContent.includes("0 included conversations"), "creating a manual project");

  byId("classification-tab").click();
  if (byId("inference-state").textContent !== "Classification is off.") {
    throw new Error("Importing records must leave classification off.");
  }
  const progress = byId("classification-progress");
  const pause = byId("pause-inference");
  const historyCount = byId("inference-log-count");
  const expectedCount = extraCount + 1;
  let liveCount = 0;
  const observer = new MutationObserver(() => {
    if (liveCount || pause.hidden || pause.textContent !== "Pause") return;
    const checked = progress.value;
    if (checked > 0 && checked < expectedCount && Number(historyCount.textContent) === checked &&
        byId("inference-log-entries").textContent.includes("Engineering")) {
      liveCount = checked;
      pause.click();
    }
  });
  observer.observe(byId("classification-panel"), { subtree: true, childList: true, attributes: true });
  try {
    byId("enable-inference").click();
    await waitFor(() => liveCount > 0 && pause.textContent === "Resume", "a live classification result and pause");
    await new Promise(resolve => setTimeout(resolve, 150));
    if (progress.value !== liveCount || Number(historyCount.textContent) !== liveCount) {
      throw new Error("Classification progress advanced while paused.");
    }
    pause.click();
  } finally {
    observer.disconnect();
  }
  await waitFor(() => byId("inference-progress").textContent.startsWith("Classification complete."), "local classification");
  if (byId("classification-panel").hidden || document.querySelector("iframe") ||
      progress.value !== expectedCount) {
    throw new Error("Classification must stay in the app window and show completed progress.");
  }
  const processedRecords = Number(byId("inference-log-count").textContent);
  const tokenText = byId("inference-log-tokens").textContent;
  const grouping = new Intl.NumberFormat().formatToParts(1000000).find(part => part.type === "group")?.value;
  const inputTokens = Number(grouping ? tokenText.replaceAll(grouping, "") : tokenText);
  if (processedRecords !== expectedCount || !Number.isSafeInteger(inputTokens) || inputTokens <= 0 ||
      !byId("inference-log-entries").textContent.includes("Engineering") ||
      !byId("inference-log-entries").textContent.includes("Unclassified") ||
      byId("inference-log-entries").textContent.includes("Previous project results")) {
    throw new Error("The packaged classifier did not log the expected Engineering tag.");
  }
  byId("projects-tab").click();
  if (!byId("projects-list").textContent.includes("0 included conversations")) {
    throw new Error("The packaged classifier must leave project membership manual.");
  }
  byId("dataset-tab").click();
  byId("results").querySelector("button").click();
  byId("add-to-project").open = true;
  byId("library-projects").querySelector("button").click();
  await waitFor(() => byId("detail-projects").textContent.includes("Swift compiler"), "filing a library conversation");

  byId("projects-tab").click();
  byId("projects-list").querySelector(".build-brief").click();
  await waitFor(() => document.querySelector(".brief-source"), "building the initial brief index");
  document.querySelector(".brief-close").click();

  // Import after classification so the original 121-record classifier check stays independent.
  const user = (text, day) => ({ role: "user", text, timestamp: day ? new Date(Date.UTC(2026, 5, day)).toISOString() : null });
  const garden = [
    user(decision, 1), { role: "assistant", text: "We should check soil moisture before the first shift." },
    user(repeated, 2), user(prefix + practice, 3), user("Check the garden tank before each shift."),
  ];
  async function importThreads(threads, expected) {
    byId("dataset-tab").click();
    const transfer = new DataTransfer();
    for (const [name, records] of Object.entries(threads)) {
      transfer.items.add(new File([JSON.stringify(records)], name, { type: "application/json" }));
    }
    byId("source-kind").value = "genericFolder";
    byId("transcripts").files = transfer.files;
    byId("importer").requestSubmit();
    await waitFor(() => byId("status").textContent.includes(expected) && !byId("import").disabled,
      "importing the project conversations");
    byId("projects-tab").click();
  }
  await importThreads({
    "garden.json": garden,
    "school.json": [user("I repaired the drip irrigation lines in the school greenhouse.", 5),
      { role: "assistant", text: "Consistent soil moisture protects young seedlings." }],
    "excluded.json": [user("I repaired drip irrigation beside the private cottage.", 7)],
  }, "Imported 8 interactions.");
  async function setMember(name, filename, include) {
    const button = (root, label) => [...root.querySelectorAll("button")].find(control => control.textContent === label);
    button(card(name), "Manage conversations").click();
    const query = byId("project-evidence-search");
    query.value = filename;
    query.dispatchEvent(new Event("input"));
    const evidence = byId("project-evidence-entries");
    if (evidence.children.length !== 1 || evidence.querySelector("strong").textContent !== filename) {
      throw new Error("The fixture conversation could not be located.");
    }
    button(evidence, include ? "Include" : "Remove").click();
    await waitFor(() => button(evidence, include ? "Remove" : "Include"), "saving project membership");
  }
  for (const [name, filenames] of [[gardenName, ["garden.json", "excluded.json"]], ["School garden", ["school.json"]]]) {
    byId("project-name").value = name;
    byId("project-description").value = "Volunteer activities in " + name;
    byId("project-form").requestSubmit();
    await waitFor(() => card(name), "creating a second project scope");
    for (const filename of filenames) await setMember(name, filename, true);
  }
  const gardenDialog = await buildGarden();
  if (!gardenDialog.querySelector(".brief-stats").textContent.includes("6 messages analyzed") ||
      !gardenDialog.textContent.includes("private cottage")) throw new Error("Incomplete initial garden index.");
  gardenDialog.querySelector(".brief-close").click();
  await setMember(gardenName, "excluded.json", false);
  await importThreads({ "garden.json": [...garden, user(revised, 4)] }, "Imported 1 interaction. 5 already");
  await buildGarden();
  if (!/5 reused.*1 new.*0 changed.*1 removed/.test(gardenDialog.querySelector(".brief-stats").textContent) ||
      gardenDialog.textContent.includes("private cottage")) throw new Error("Project index did not update incrementally.");
  gardenDialog.querySelector(".brief-close").click();

  byId("home-tab").click();
  await selectGarden();
  home(".ct-review-place").click();
  edit(byId("ct-next-step"), checkpoint);
  document.querySelector(".ct-review[open] .ct-save-place").click();
  await waitFor(() => home(".ct-step")?.textContent.includes(checkpoint) && !byId("save").disabled,
    "saving a confirmed next step");

  // The hidden verification window cannot interact with native dialogs.
  // Test the same export blob while routing its save destination to the temporary profile.
  Object.defineProperty(window, "showSaveFilePicker", { value: undefined, configurable: true });
  byId("save").click();
  return { ...sampleEvidence, continuityHomeVerified: true,
    localInference: true, inferenceOffByDefault: true, networkBlocked, automaticHistoriesVerified: true,
    liveClassificationVerified: true, sampleLibraryVerified: true, libraryProjectVerified: true,
    liveResultsBeforeCompletion: liveCount, processedRecords, inputTokens };
}

// Serialized into the sandbox after the main process selects the verification file.
// No model bytes, prompts, generated text or source passages are returned.
async function runNarrativeVerification() {
  const dialog = document.getElementById("brief-dialog");
  const find = selector => dialog.querySelector(selector);
  async function waitFor(predicate, label, limit = 15000) {
    const deadline = Date.now() + limit;
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error("Timed out verifying " + label);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  await waitFor(() => find(".brief-model")?.files.length === 1 && !find(".brief-generate").disabled,
    "local model selection");
  find(".brief-generate").click();
  await waitFor(() => find(".brief-paragraph, .brief-model-status[data-error]"), "offline narrative generation", 600000);
  const draft = [...dialog.querySelectorAll(".brief-paragraph")];
  if (!draft.length || draft.some(line => !line.textContent.trim() || !line.nextElementSibling?.querySelector(".brief-source")) ||
      find(".brief-model").files.length || dialog.textContent.includes("private cottage")) {
    throw new Error("The packaged model must produce cited text from the selected project and release the file.");
  }
  const generated = new Map();
  for (const link of dialog.querySelectorAll(".brief-output .brief-source")) {
    link.click();
    await waitFor(() => find("mark"), "opening a narrative source");
    if (find(".brief-file").textContent !== "garden.json" || !find("mark").textContent) {
      throw new Error("A narrative source was outside the selected project.");
    }
    generated.set(link.textContent, find("mark").textContent);
    find(".brief-back").click();
  }
  find(".brief-highlights").click();
  for (const [number, text] of generated) {
    const link = [...dialog.querySelectorAll(".brief-source")].find(button => button.textContent === number);
    if (!link) throw new Error("A generated citation does not match the project's evidence.");
    link.click();
    await waitFor(() => find("mark"), "cross-checking an original source");
    if (find("mark").textContent !== text) throw new Error("The same source number highlighted different passages.");
    find(".brief-back").click();
  }
  find(".brief-narrative").click();
  if (!generated.size || !find(".brief-paragraph")) throw new Error("The generated draft lost its sources.");
  find(".brief-unload").click();
  if (find(".brief-paragraph, .brief-source")) throw new Error("Clearing the draft must clear all generated citations.");
  find(".brief-close").click();

  document.getElementById("discover-projects").click();
  const project = name => [...dialog.querySelectorAll(".discovery-choice")]
    .find(label => label.textContent.includes(name)).querySelector("input");
  project("Swift compiler").click();
  project("School garden").click();
  if (!find(".discovery-run").disabled) throw new Error("Discovery must require at least two projects.");
  project("School garden").click();
  find(".discovery-run").click();
  await waitFor(() => find(".discovery-shared"), "finding shared topics after reopening");
  const counts = find(".brief-stats").textContent;
  if (!counts.includes("2 projects") || !counts.includes("2 conversations") ||
      !dialog.textContent.includes("soil moisture") || /Swift compiler|private cottage/.test(dialog.textContent)) {
    throw new Error("Discovery did not honor the selected projects and saved exclusions.");
  }
  find(".discovery-expertise").click();
  if (dialog.textContent.includes("soil moisture") || !find(".discovery-summary")?.textContent.includes("drip irrigation")) {
    throw new Error("Expertise must be supported by first-person reports from both projects.");
  }
  find(".discovery-summary").click();
  const reports = dialog.querySelectorAll(".discovery-example");
  if (reports.length !== 2) throw new Error("Missing cross-project evidence.");
  for (const [index, row] of reports.entries()) {
    const excerpt = row.querySelector(".brief-excerpt").textContent;
    row.querySelector(".brief-source").click();
    await waitFor(() => find("mark"), "opening a saved discovery source");
    if (find("mark").textContent !== excerpt) throw new Error("The saved discovery source highlight is incorrect.");
    if (index === 0) find(".brief-back").click();
  }
  document.getElementById("lock").click();
  if (dialog.open || dialog.childElementCount || !document.getElementById("workspace").hidden ||
      document.getElementById("home-panel").childElementCount || document.querySelector(".ct-dialog")) {
    throw new Error("Lock must clear project evidence and hide the vault.");
  }
  return true;
}

function seedVerificationSources() {
  const fixture = { filename: fixtureRollout, text: fixtureText, contents: JSON.stringify({ type: "event_msg",
    payload: { type: "user_message", message: fixtureText } }) + "\n" };
  const sessions = path.join(verificationFolder, ".codex", "sessions", "2026", "11", "29");
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, fixture.filename), fixture.contents);
  const documents = path.join(verificationFolder, "Documents");
  fs.mkdirSync(documents);
  fs.writeFileSync(path.join(documents, "draft.md"), "This draft stays out of the unapproved vault.");
  fs.mkdirSync(path.join(verificationFolder, "Desktop"));
  return fixture;
}

async function verifyWindow(window, download, fixture) {
  if (!verifying || !process.env.BYMYSELF_TEST_NARRATIVE_MODEL) {
    throw new Error("Set BYMYSELF_TEST_NARRATIVE_MODEL to a pre-staged local Qwen2.5 1.5B Instruct Q4_K_M file.");
  }
  const modelPath = path.resolve(process.env.BYMYSELF_TEST_NARRATIVE_MODEL);
  try {
    if (!fs.statSync(modelPath).isFile()) throw new Error();
    fs.accessSync(modelPath, fs.constants.R_OK);
  } catch {
    throw new Error("BYMYSELF_TEST_NARRATIVE_MODEL must identify a readable local model file.");
  }
  const passphrase = "bymyself desktop smoke fixture only";
  let timeout;
  const verification = `(${runPageVerification.toString()})`;
  const argumentsJSON = `${JSON.stringify(passphrase)}, ${JSON.stringify(fixture)}`;
  const result = await window.webContents.executeJavaScript(`${verification}(${argumentsJSON})`, true);
  try {
    const completion = await Promise.race([
      download,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("The local export did not complete.")), 15_000);
      }),
    ]);
    if (completion !== "completed") throw new Error("The local export did not save successfully.");
  } finally {
    clearTimeout(timeout);
  }
  const savedVault = fs.readFileSync(path.join(verificationFolder, vaultFilename), "utf8");
  const payload = /<template id="vault-payload">([^<]+)<\/template>/.exec(savedVault);
  if (!payload || JSON.parse(payload[1]).version !== 1 || savedVault.includes("Synthetic desktop fixture.") ||
      savedVault.includes(passphrase)) {
    throw new Error("The local export did not contain an encrypted vault.");
  }
  if (!savedVault.includes("<title>bymyself.ai · Your Professional Dataset</title>")) {
    throw new Error("The exported vault reader must display the lowercase product name.");
  }
  await window.loadFile(page);
  const { webContents } = window;
  const ready = await webContents.executeJavaScript(`${verification}(${argumentsJSON}, ${JSON.stringify(savedVault)})`, true);
  if (ready?.checkpointReopenVerified !== true || result?.continuityHomeVerified !== true ||
      result.conversationalSearchVerified !== true || result.continuityCitationVerified !== true ||
      result.suggestionReviewVerified !== true || result.reviewedHandoffVerified !== true) {
    throw new Error("Missing project continuity acceptance evidence.");
  }
  const client = webContents.debugger;
  if (!ready?.readyForModel || webContents.getURL() !== pageURL || client.isAttached()) {
    throw new Error("The isolated verification window is not ready for the model file.");
  }
  // Use only this window's in-process inspector. It selects a disk-backed File
  // just as the picker does, without a remote debugging port or preload bridge.
  let attached = false;
  try {
    client.attach("1.3");
    attached = true;
    const { root } = await client.sendCommand("DOM.getDocument", { depth: 0 });
    const { nodeId } = await client.sendCommand("DOM.querySelector", {
      nodeId: root.nodeId, selector: '#brief-dialog[open] input.brief-model[type="file"]',
    });
    if (!nodeId || webContents.getURL() !== pageURL) throw new Error();
    await client.sendCommand("DOM.setFileInputFiles", { nodeId, files: [modelPath] });
  } catch {
    throw new Error("The packaged verification window could not select the local model file.");
  } finally {
    if (attached && client.isAttached()) client.detach();
  }
  const verified = await webContents.executeJavaScript(`(${runNarrativeVerification.toString()})()`, true);
  if (verified !== true) throw new Error("The packaged project verification did not complete.");
  return { ...result, encryptedExport: true, brandingVerified: true, projectBriefVerified: true,
    checkpointReopenVerified: ready.checkpointReopenVerified, projectContinuityVerified: true,
    projectDiscoveryVerified: true, projectPhasesVerified: [1, 2, 3, 4, 5] };
}

function writeReport(result) {
  const payload = JSON.stringify({ platform: process.platform, arch: process.arch, runtimeVersions: process.versions, ...result }) + "\n";
  if (reportPath) fs.writeFileSync(path.resolve(reportPath), payload, { flag: "wx" });
  else process.stdout.write(payload);
}

async function start() {
  Menu.setApplicationMenu(null);
  const localSession = session.fromPartition("bymyself-offline", { cache: false });
  configureSession(localSession);
  if (verifying) {
    const fixture = seedVerificationSources();
    let onSave;
    const download = new Promise(resolve => { onSave = resolve; });
    const window = createWindow(localSession, onSave);
    handleAIHistories(window);
    await window.loadFile(page);
    if (app.getName() !== "bymyself.ai" || window.getTitle() !== "bymyself.ai") {
      throw new Error("The packaged app name and window title must use lowercase branding.");
    }
    const result = await verifyWindow(window, download, fixture);
    writeReport({ ...result, packageVersion: app.getVersion(),
      kernelSocketsBlocked: process.platform === "linux", windowsSandboxVerified: windows });
    window.destroy();
    app.exit(0);
    return;
  }
  mainWindow = createWindow(localSession);
  handleAIHistories(mainWindow);
  mainWindow.once("closed", () => { mainWindow = null; });
  await mainWindow.loadFile(page);
}

if (verificationFolder) {
  app.on("quit", () => {
    try {
      fs.rmSync(verificationFolder, { recursive: true, force: true, maxRetries: 2 });
    } catch (error) {
      // Chromium can briefly retain file handles while Windows finishes shutdown.
      if (!["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code)) console.error(error);
    }
  });
}
app.on("window-all-closed", () => { if (!verifying) app.quit(); });
app.whenReady().then(start).catch(error => {
  if (verifying) {
    try {
      writeReport({ localInference: false, error: error.message });
    } catch (reportError) {
      console.error(reportError);
    }
  }
  console.error(error);
  app.exit(1);
});
