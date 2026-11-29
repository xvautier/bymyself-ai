"use strict";

const { app, BrowserWindow, Menu, session } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const verifying = process.argv.includes("--verify-local-inference");
const verificationFolder = verifying ? fs.mkdtempSync(path.join(os.tmpdir(), "bymyself-smoke-")) : null;
const reportPath = verifying ? process.env.BYMYSELF_SMOKE_LOG : undefined;
const page = path.join(__dirname, "app.html");
const pageURL = pathToFileURL(page).href;
const vaultFilename = "index.html";
const exportFilenames = new Set([vaultFilename, "data.json", "listing.json"]);
const profile = verificationFolder ?? path.join(
  (process.platform === "win32" && process.env.LOCALAPPDATA) || app.getPath("appData"),
  "BYMYSELF.ai",
);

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

function createWindow(localSession, onSave) {
  const window = new BrowserWindow({
    title: "BYMYSELF.ai",
    icon: path.join(__dirname, "icon.png"),
    width: 1140,
    height: 820,
    minWidth: 380,
    minHeight: 440,
    show: !verifying,
    webPreferences: {
      session: localSession,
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
      title: filename === vaultFilename ? "Save encrypted BYMYSELF.ai vault" : "Save local BYMYSELF.ai export",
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

async function runPageVerification() {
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
  const networkBlocked = await fetch("https://bymyself.ai/health").then(() => false, () => true);
  if (!networkBlocked) throw new Error("The local desktop page could reach the network.");

  await waitFor(() => !byId("authenticate").hidden, "the local vault form");
  byId("passphrase").value = byId("confirm").value = "BYMYSELF desktop smoke fixture only";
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
  let timeout;
  const result = await window.webContents.executeJavaScript(`(${runPageVerification.toString()})()`, true);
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
  if (!savedVault.includes("vault-payload") || savedVault.includes("Synthetic desktop fixture.")) {
    throw new Error("The local export did not contain an encrypted vault.");
  }
  return { ...result, encryptedExport: true };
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
    await window.loadFile(page);
    writeReport(await verifyWindow(window, download));
    window.destroy();
    app.exit(0);
    return;
  }
  mainWindow = createWindow(localSession);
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
