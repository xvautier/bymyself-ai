"use strict";

const { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");

const verifying = process.argv.includes("--verify-local-inference");
const verificationFolder = verifying ? fs.mkdtempSync(path.join(os.tmpdir(), "bymyself-smoke-")) : null;
const reportPath = verifying ? process.env.BYMYSELF_SMOKE_LOG : undefined;
const page = path.join(__dirname, "app.html");
const pageURL = pathToFileURL(page).href;
const vaultFilename = "index.html";
const exportFilenames = new Set([vaultFilename, "data.json", "listing.json"]);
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

function handleDonation(window) {
  const fromApp = event => event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame && event.senderFrame.url === pageURL;
  let prompting = false;
  ipcMain.handle("bymyself:donation-hidden-until", event => {
    if (!fromApp(event)) throw new Error("Invalid donation request.");
    return donationHiddenUntil();
  });
  ipcMain.handle("bymyself:request-donation", async event => {
    if (!fromApp(event)) throw new Error("Invalid donation request.");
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

async function runPageVerification(passphrase, savedVault) {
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
    await waitFor(() => !byId("workspace").hidden, "opening the saved v2 vault");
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
  byId("source-kind").value = "genericFolder";
  const files = new DataTransfer();
  files.items.add(new File(
    ["Synthetic desktop fixture. Implement the Swift compiler and review the Git repository unit tests."],
    "local-inference-smoke.txt",
    { type: "text/plain" },
  ));
  byId("transcripts").files = files.files;
  byId("importer").requestSubmit();
  await waitFor(() => byId("status").textContent.includes("Imported 1 interaction."), "local transcript import");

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
  return { localInference: true, inferenceOffByDefault: true, networkBlocked, processedRecords, inputTokens };
}

async function verifyWindow(window, download) {
  const passphrase = "bymyself desktop smoke fixture only";
  let timeout;
  const verification = `(${runPageVerification.toString()})`;
  const result = await window.webContents.executeJavaScript(`${verification}(${JSON.stringify(passphrase)})`, true);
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
  if (!payload || JSON.parse(payload[1]).version !== 2 || savedVault.includes("Synthetic desktop fixture.") ||
      savedVault.includes(passphrase)) {
    throw new Error("The local export must contain an encrypted v2 vault.");
  }
  if (!savedVault.includes("<title>bymyself.ai · Your Professional Dataset</title>")) {
    throw new Error("The exported vault reader must display the lowercase product name.");
  }
  await window.loadFile(page);
  await window.webContents.executeJavaScript(`${verification}(${JSON.stringify(passphrase)}, ${JSON.stringify(savedVault)})`, true);
  return { ...result, encryptedExport: true, vaultEncryptionV2: true, brandingVerified: true };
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
    let onSave;
    const download = new Promise(resolve => { onSave = resolve; });
    const window = createWindow(localSession, onSave);
    handleDonation(window);
    await window.loadFile(page);
    if (app.getName() !== "bymyself.ai" || window.getTitle() !== "bymyself.ai") {
      throw new Error("The packaged app name and window title must use lowercase branding.");
    }
    await verifyDonation(window);
    writeReport({ ...await verifyWindow(window, download), donationVerified: true });
    window.destroy();
    app.exit(0);
    return;
  }
  mainWindow = createWindow(localSession);
  handleDonation(mainWindow);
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
