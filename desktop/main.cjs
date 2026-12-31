"use strict";

const { app, BrowserWindow, dialog, ipcMain, Menu, session } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { aiHistories } = require("./ai-histories.cjs");

if (process.platform === "win32") {
  dialog.showErrorBox("Windows build unavailable",
    "This version needs an operating-system network boundary that has not yet been verified on Windows. The vault stays closed.");
  process.exit(1);
}

if (process.platform !== "linux") {
  process.stderr.write("This Electron vault requires the Linux kernel filter. Use the native app on macOS.\n");
  process.exit(1);
}
const launcher = path.join(path.dirname(process.execPath), "bymyself");
const filterCheck = require("node:child_process").spawnSync(launcher, ["--check-inherited-filter"], {
  stdio: ["ignore", "ignore", "inherit"], timeout: 5000,
});
if (filterCheck.status !== 0) {
  process.stderr.write("bymyself.ai requires the offline launcher. The vault stays closed.\n");
  process.exit(1);
}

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
let mainWindow;

function localResource(url) {
  return url === pageURL || url === "about:blank" || url === "about:srcdoc" || url.startsWith("blob:");
}

function fromApp(event, window) {
  return event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame &&
    event.senderFrame?.url === pageURL;
}

function handleAIHistories(window) {
  const folders = verifying ? { documents: path.join(verificationFolder, "Documents"),
    desktop: path.join(verificationFolder, "Desktop") } :
    { documents: app.getPath("documents"), desktop: app.getPath("desktop") };
  const histories = aiHistories(verificationFolder ?? os.homedir(), verifying ? {} : process.env, folders);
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
      defaultPath: filename,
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

  await waitFor(() => !byId("authenticate").hidden, "the local vault form");
  if (savedVault) {
    byId("action").value = "open";
    byId("action").dispatchEvent(new Event("change"));
    const files = new DataTransfer();
    files.items.add(new File([savedVault], "index.html", { type: "text/html" }));
    byId("vault-file").files = files.files;
    byId("passphrase").value = passphrase;
    byId("authenticate").requestSubmit();
    await waitFor(() => !byId("workspace").hidden, "opening the saved vault");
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
    byId("lock").click();
    if (dialog.open || dialog.textContent) throw new Error("Lock must clear the project brief and source.");
    return;
  }

  byId("explore-sample").click();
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
  byId("passphrase").value = byId("confirm").value = passphrase;
  byId("authenticate").requestSubmit();
  await waitFor(() => !byId("workspace").hidden && !byId("import").disabled, "fresh vault creation");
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

  // The hidden verification window cannot interact with native dialogs.
  // Test the same export blob while routing its save destination to the temporary profile.
  Object.defineProperty(window, "showSaveFilePicker", { value: undefined, configurable: true });
  byId("save").click();
  return { localInference: true, inferenceOffByDefault: true, networkBlocked, automaticHistoriesVerified: true,
    liveClassificationVerified: true, sampleLibraryVerified: true, libraryProjectVerified: true,
    liveResultsBeforeCompletion: liveCount, processedRecords, inputTokens };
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
  await window.webContents.executeJavaScript(`${verification}(${argumentsJSON}, ${JSON.stringify(savedVault)})`, true);
  return { ...result, encryptedExport: true, brandingVerified: true, projectBriefVerified: true, projectDiscoveryVerified: true };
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
    writeReport({ ...result, kernelSocketsBlocked: process.platform === "linux" });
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
