"use strict";

const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const guest = Object.freeze({
  runtime: "C:\\Bymyself\\App",
  input: "C:\\Bymyself\\Input",
  output: "C:\\Bymyself\\Output",
});

// The guest script independently checks Windows Sandbox identity, hardware,
// adapters and routes. An environment flag or Chromium setting alone never suffices.
function verifyWindows(execPath, env, user, interfaces, spawn) {
  if (execPath.toLowerCase() !== path.win32.join(guest.runtime, "bymyself-runtime.exe").toLowerCase() ||
      env.BYMYSELF_SANDBOX !== "1" || env.BYMYSELF_INPUT_DIRECTORY !== guest.input ||
      env.BYMYSELF_OUTPUT_DIRECTORY !== guest.output || user.toLowerCase() !== "wdagutilityaccount" ||
      Object.values(interfaces).flat().some(iface => !iface.internal)) return false;
  const check = spawn("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-File",
      path.win32.join(guest.runtime, "windows-guest.ps1"), "-CheckOnly"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 30000 });
  return check.status === 0 && !check.error && check.stdout?.trim() === "BYMYSELF_SANDBOX_OK";
}

function verifyBoundary() {
  try {
    if (process.arch !== "x64") return false;
    if (process.platform === "win32") {
      return verifyWindows(process.execPath, process.env, os.userInfo().username, os.networkInterfaces(), spawnSync);
    }
    if (process.platform !== "linux") return false;
    const launcher = path.join(path.dirname(process.execPath), "bymyself");
    return spawnSync(launcher, ["--check-inherited-filter"], {
      stdio: ["ignore", "ignore", "inherit"], timeout: 5000,
    }).status === 0;
  } catch {
    return false;
  }
}

module.exports = { guest, verifyBoundary, verifyWindows };
