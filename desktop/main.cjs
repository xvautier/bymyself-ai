"use strict";

const { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { aiHistories } = require("./ai-histories.cjs");
const { checkForUpdate } = require("./updates.cjs");

const verifying = process.argv.includes("--verify-local-inference");
const verificationFolder = verifying ? fs.mkdtempSync(path.join(os.tmpdir(), "bymyself-smoke-")) : null;
const reportPath = verifying ? process.env.BYMYSELF_SMOKE_LOG : undefined;
const page = path.join(__dirname, "app.html");
const pageURL = pathToFileURL(page).href;
const vaultFilename = "index.html";
const exportFilenames = new Set([vaultFilename, "data.json", "listing.json"]);
const fixtureText = "Synthetic desktop fixture. Implement the Swift compiler and review the Git repository unit tests.";
const fixtureRollout = "rollout-local-inference-smoke.jsonl";
// Keep the existing profile so upgrades retain local settings.
const profile = verificationFolder ?? path.join(
  (process.platform === "win32" && process.env.LOCALAPPDATA) || app.getPath("appData"),
  "BYMYSELF.ai",
);
const donationURL = "https://ko-fi.com/xavierv";
const donationReminder = path.join(profile, "donation-hidden-until");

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

function monthAfter(date) {
  const next = new Date(date);
  const day = next.getDate();
  next.setDate(1);
  next.setMonth(next.getMonth() + 1);
  const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  next.setDate(Math.min(day, lastDay));
  return next.getTime();
}

function donationHiddenUntil() {
  try {
    const until = Number(fs.readFileSync(donationReminder, "utf8"));
    return Number.isSafeInteger(until) && until > 0 ? until : 0;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return 0;
  }
}

function postponeDonation(date) {
  const pending = path.join(profile, "donation-" + randomUUID() + ".tmp");
  try {
    fs.writeFileSync(pending, String(monthAfter(date)), { mode: 0o600, flag: "wx" });
    fs.renameSync(pending, donationReminder);
  } finally {
    fs.rmSync(pending, { force: true });
  }
}

async function requestDonation(window, confirm, open) {
  if (donationHiddenUntil() > Date.now()) return;
  const { response } = await confirm(window, {
    type: "info",
    title: "Open Ko-fi in your browser?",
    message: "Open Ko-fi in your default browser?",
    detail: "Ko-fi is an external website. Your vault stays in bymyself.ai. This button will hide for one month when you continue.",
    buttons: ["Cancel", "Open Ko-fi"],
    cancelId: 0,
    defaultId: 0,
    noLink: true,
  });
  if (response !== 1 ||
      window.isDestroyed() || donationHiddenUntil() > Date.now()) return;
  postponeDonation(new Date());
  await open(donationURL);
}

function fromApp(event, window) {
  return event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame &&
    event.senderFrame?.url === pageURL;
}

function handleDonation(window) {
  let prompting = false;
  ipcMain.handle("bymyself:donation-hidden-until", event => {
    if (!fromApp(event, window)) throw new Error("Invalid donation request.");
    return donationHiddenUntil();
  });
  ipcMain.handle("bymyself:request-donation", async event => {
    if (!fromApp(event, window)) throw new Error("Invalid donation request.");
    if (prompting || verifying) return;
    prompting = true;
    try {
      await requestDonation(window, (owner, warning) => dialog.showMessageBox(owner, warning),
        url => shell.openExternal(url));
    } catch {
      if (!window.isDestroyed()) {
        dialog.showErrorBox("Could not open Ko-fi", "bymyself.ai could not open the donation page in your browser.");
      }
    } finally {
      prompting = false;
    }
  });
}

function handleUpdates(
  window,
  update = checkForUpdate(app.getVersion(), process.platform, process.arch),
  open = url => shell.openExternal(url),
) {
  let opening = false;
  ipcMain.handle("bymyself:update-available", async event => {
    if (!fromApp(event, window)) throw new Error("Invalid update request.");
    return (await update)?.version ?? null;
  });
  ipcMain.handle("bymyself:open-update", async event => {
    if (!fromApp(event, window)) throw new Error("Invalid update request.");
    const result = await update;
    if (!result || opening || window.isDestroyed()) return;
    opening = true;
    try {
      await open(result.reviewURL);
    } finally {
      opening = false;
    }
  });
}

function handleAIHistories(window) {
  const folders = verifying ? { documents: path.join(verificationFolder, "Documents"),
    desktop: path.join(verificationFolder, "Desktop") } :
    { documents: app.getPath("documents"), desktop: app.getPath("desktop") };
  const histories = aiHistories(verificationFolder ?? os.homedir(), verifying ? {} : process.env, folders);
  let detection = histories.discover();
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
  const networkBlocked = await fetch("https://bymyself.ai/health").then(() => false, () => true);
  if (!networkBlocked) throw new Error("The local desktop page could reach the network.");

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
    byId("inference-log-tab").click();
    if (!byId("inference-log-entries").textContent.includes("Engineering")) {
      throw new Error("The reopened vault lost its local inference log.");
    }
    return;
  }

  byId("passphrase").value = byId("confirm").value = passphrase;
  byId("authenticate").requestSubmit();
  await waitFor(() => !byId("workspace").hidden && !byId("import").disabled, "fresh vault creation");
  byId("local-inference-tab").click();
  if (byId("inference-state").textContent !== "Local inference is off." ||
      byId("enable-inference").hidden) throw new Error("Local inference must start off in a fresh vault.");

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

  byId("local-inference-tab").click();
  byId("enable-inference").click();
  await waitFor(() => byId("inference-progress").textContent.startsWith("Tags ready."), "local inference");
  if (!byId("inference-dialog").open || byId("inference-map-frame").getAttribute("sandbox") !== "allow-scripts") {
    throw new Error("The app did not open the sandboxed local inference map.");
  }
  if (!byId("inference-map-frame").srcdoc.includes("<title>bymyself.ai · Data Map</title>")) {
    throw new Error("The local data map must display the lowercase product name.");
  }
  byId("close-inference-map").click();
  byId("inference-log-tab").click();
  const processedRecords = Number(byId("inference-log-count").textContent);
  const inputTokens = Number(byId("inference-log-tokens").textContent);
  if (processedRecords !== 1 || inputTokens <= 0 || !byId("inference-log-entries").textContent.includes("Engineering")) {
    throw new Error("The packaged classifier did not log the expected Engineering tag.");
  }

  // The hidden verification window cannot interact with native dialogs.
  // Test the same export blob while routing its save destination to the temporary profile.
  Object.defineProperty(window, "showSaveFilePicker", { value: undefined, configurable: true });
  byId("save").click();
  return { localInference: true, inferenceOffByDefault: true, networkBlocked, automaticHistoriesVerified: true,
    processedRecords, inputTokens };
}

function seedVerificationSources() {
  const fixture = { filename: fixtureRollout, contents: JSON.stringify({ type: "event_msg",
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
  return { ...result, encryptedExport: true, brandingVerified: true };
}

async function verifyDonation(window) {
  function verifyButtonState(hidden) {
    return window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const start = Date.now();
      function check() {
        const button = document.getElementById("donation");
        if (button && !button.disabled && button.hidden === ${hidden}) resolve();
        else if (Date.now() - start >= 5000) reject(new Error("Unexpected donation button state."));
        else setTimeout(check, 40);
      }
      check();
    })`);
  }
  const januaryEnd = new Date(2026, 0, 31, 12);
  if (monthAfter(januaryEnd) !== new Date(2026, 1, 28, 12).getTime()) {
    throw new Error("Donation cooldown must use calendar months.");
  }
  await verifyButtonState(false);
  const opened = [];
  const open = async url => { opened.push(url); };
  await requestDonation(window, async (owner, warning) => {
    if (owner !== window || !warning.message.includes("default browser") ||
        !warning.detail.includes("external website") || warning.buttons[warning.defaultId] !== "Cancel") {
      throw new Error("Donation must warn about the browser before opening it.");
    }
    return { response: warning.cancelId };
  }, open);
  if (donationHiddenUntil() !== 0 || opened.length) {
    throw new Error("Canceling donation must leave the button available.");
  }
  await requestDonation(window, async (_owner, warning) => ({ response: warning.buttons.indexOf("Open Ko-fi") }), open);
  const until = donationHiddenUntil();
  if (opened.length !== 1 || opened[0] !== "https://ko-fi.com/xavierv" ||
      Math.abs(until - monthAfter(new Date())) > 5000) {
    throw new Error("Confirmed donation must use the fixed Ko-fi URL and persist one calendar month.");
  }
  await requestDonation(window, async () => {
    throw new Error("Donation cooldown must suppress the confirmation.");
  }, open);
  await window.loadFile(page);
  await verifyButtonState(true);
}

async function verifyUpdateNotice(window, version, reviewURL, opened) {
  const { webContents } = window;
  const point = await webContents.executeJavaScript(`(async () => {
    const notice = document.getElementById("update-notice");
    const button = document.getElementById("update-app");
    const deadline = Date.now() + 5000;
    while (notice.hidden && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    if (notice.hidden || !document.getElementById("workspace").hidden ||
        document.getElementById("update-version").textContent !== ${JSON.stringify("Version " + version + " is available.")} ||
        button.textContent !== "Update app") {
      throw new Error("The locked app must show the available version and its review action.");
    }
    button.click();
    if (button.disabled) throw new Error("A programmatic click must not open the release review.");
    const { left, top, width, height } = button.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2 };
  })()`);
  if (opened.length) throw new Error("The update notice opened a browser without a user click.");

  const debuggerSession = webContents.debugger;
  debuggerSession.attach("1.3");
  try {
    const click = { ...point, button: "left", clickCount: 1 };
    await debuggerSession.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", ...click });
    await debuggerSession.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", ...click });
  } finally {
    debuggerSession.detach();
  }
  const deadline = Date.now() + 5000;
  while (!opened.length && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  if (opened.length !== 1 || opened[0] !== reviewURL) {
    throw new Error("Clicking Update app must open the exact official review for this platform.");
  }
}

function writeReport(result) {
  const payload = JSON.stringify({ platform: process.platform, arch: process.arch, ...result }) + "\n";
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
    handleDonation(window);
    handleAIHistories(window);
    const version = "999.0.0";
    const targetOS = process.platform === "darwin" ? "win32" : process.platform;
    const architecture = process.platform === "darwin" ? "x64" : process.arch;
    const platform = targetOS === "linux" ? "linux" : "windows";
    const label = platform === "linux" ? "Linux" : "Windows";
    const repository = "https://github.com/xvautier/bymyself-ai";
    const manifest = { review: {
      version, repository, releaseNotes: repository + "/releases/tag/v" + version,
      toRevision: repository + "/tree/" + "b".repeat(40),
    }, platforms: { [platform]: {
      version, status: "available", distribution: "desktop", architecture, sha256: "a".repeat(64),
      url: `/releases/${version}/bymyself.ai-${label}-${architecture}.zip`,
    } } };
    const update = checkForUpdate(app.getVersion(), targetOS, architecture, async url => {
      if (url !== "https://bymyself.ai/releases.json") throw new Error("Unexpected public release manifest URL.");
      return Response.json(manifest);
    });
    const openedUpdates = [];
    handleUpdates(window, update, url => { openedUpdates.push(url); });
    await window.loadFile(page);
    if (app.getName() !== "bymyself.ai" || window.getTitle() !== "bymyself.ai") {
      throw new Error("The packaged app name and window title must use lowercase branding.");
    }
    await verifyUpdateNotice(window, version, `https://bymyself.ai/#download-${platform}-${version}`, openedUpdates);
    await verifyDonation(window);
    const result = await verifyWindow(window, download, fixture);
    if (openedUpdates.length !== 1) throw new Error("The update notice opened a browser without a user click.");
    writeReport({ ...result, donationVerified: true, updateNoticeVerified: true });
    window.destroy();
    app.exit(0);
    return;
  }
  mainWindow = createWindow(localSession);
  handleDonation(mainWindow);
  handleUpdates(mainWindow);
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
