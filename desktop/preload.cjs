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
