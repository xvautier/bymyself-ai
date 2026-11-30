"use strict";

const { contextBridge, ipcRenderer } = require("electron");

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld("bymyselfAIHistories", {
    discover: refresh => ipcRenderer.invoke("bymyself:histories:discover", refresh),
    start: request => ipcRenderer.invoke("bymyself:histories:start", request),
    next: token => ipcRenderer.invoke("bymyself:histories:next", token),
    cancel: token => ipcRenderer.invoke("bymyself:histories:cancel", token),
  });
}

window.addEventListener("DOMContentLoaded", () => {
  const button = document.getElementById("donation");
  if (!button) return;
  let timer;
  let requestPending = false;

  async function refresh() {
    clearTimeout(timer);
    try {
      const delay = await ipcRenderer.invoke("bymyself:donation-hidden-until") - Date.now();
      button.hidden = delay > 0;
      button.disabled = requestPending;
      if (delay > 0) timer = setTimeout(refresh, Math.min(delay, 2_147_000_000));
    } catch {
      button.hidden = true;
    }
  }

  button.addEventListener("click", async event => {
    if (!event.isTrusted || requestPending) return;
    requestPending = button.disabled = true;
    try {
      await ipcRenderer.invoke("bymyself:request-donation");
    } catch {
      button.hidden = true;
    } finally {
      requestPending = false;
      await refresh();
    }
  });
  window.addEventListener("focus", refresh);
  refresh();
});

window.addEventListener("DOMContentLoaded", async () => {
  if (!process.isMainFrame) return;
  const notice = document.getElementById("update-notice");
  const button = document.getElementById("update-app");
  const message = document.getElementById("update-version");
  if (!notice || !button || !message) return;
  const version = await ipcRenderer.invoke("bymyself:update-available").catch(() => null);
  if (!version) return;
  const availability = "Version " + version + " is available.";
  notice.hidden = false;
  message.textContent = availability;
  button.addEventListener("click", async event => {
    if (!event.isTrusted || button.disabled) return;
    button.disabled = true;
    try {
      await ipcRenderer.invoke("bymyself:open-update");
      message.textContent = availability;
    } catch {
      message.textContent = "Could not open the update page. Try again.";
    } finally {
      button.disabled = false;
    }
  });
});
