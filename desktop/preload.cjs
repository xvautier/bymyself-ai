"use strict";

const { ipcRenderer } = require("electron");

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
