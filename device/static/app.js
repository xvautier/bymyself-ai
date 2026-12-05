"use strict";

const id = name => document.getElementById(name);
const connectionPanel = id("connection-panel");
const pairPanel = id("pair-panel");
const askPanel = id("ask-panel");
const installGuide = id("install-guide");
const pairForm = id("pair-form");
const askForm = id("ask-form");
const pairStatus = id("pair-status");
const askStatus = id("ask-status");
const thread = id("thread");
const newConversation = id("new-conversation");

let activeRequest = null;
let history = [];
let installPrompt = null;

class DeviceError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, { data, signal } = {}) {
  let response;
  try {
    const options = { cache: "no-store", credentials: "same-origin", mode: "same-origin", redirect: "error", signal };
    if (data !== undefined) {
      options.method = "POST";
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(data);
    }
    response = await fetch(path, options);
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new DeviceError("The device could not be reached. Connect only to the appliance’s dedicated offline network and try again.", 0);
  }

  if (response.status === 204 && path === "/api/logout") return null;
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof payload?.error === "string" ? payload.error : "The device could not complete the request. Try again.";
    throw new DeviceError(message, response.status);
  }
  if (!payload || typeof payload !== "object") {
    throw new DeviceError("This address did not return a Bymyself device response.", 0);
  }
  return payload;
}

function setConnection(state, label) {
  const element = id("connection");
  element.dataset.state = state;
  element.textContent = label;
}

function showPanel(panel) {
  for (const item of [connectionPanel, pairPanel, askPanel]) item.hidden = item !== panel;
  if (panel !== askPanel) showMember("");
}

function showMember(name) {
  const element = id("member");
  element.textContent = name ? "Member: " + name : "";
  element.hidden = !name;
}

function showDevice(device) {
  if (typeof device.name !== "string" || typeof device.paired !== "boolean") {
    throw new DeviceError("This address did not return a Bymyself device response.", 0);
  }
  id("device-name").textContent = device.name;
  const workProfile = device.profile === "work";
  id("profile").textContent = workProfile ? "Work from home" : "Household sharing";
  id("device-summary").textContent = workProfile
    ? "Use your home appliance for individual work over the dedicated offline network."
    : "Use this appliance with your household over the dedicated offline home network.";
  showPanel(device.paired ? askPanel : pairPanel);
  showMember(device.paired && typeof device.member === "string" ? device.member.trim() : "");
  setConnection("connected", device.paired ? "Paired on this device" : "Appliance found");
}

function showConnection(error, retry = true) {
  setConnection("unavailable", "Connection needed");
  id("connection-help").textContent = error;
  id("retry").hidden = !retry;
  showPanel(connectionPanel);
}

function clearWorkspace() {
  activeRequest?.abort();
  activeRequest = null;
  history = [];
  askForm.reset();
  id("ask").disabled = false;
  newConversation.disabled = true;
  thread.replaceChildren();
  thread.hidden = true;
  askStatus.textContent = "";
}

function appendMessage(role, label, content) {
  const item = document.createElement("li");
  const heading = document.createElement("h3");
  const body = document.createElement("p");
  item.className = "message " + role;
  heading.textContent = label;
  heading.tabIndex = -1;
  body.textContent = content;
  item.append(heading, body);
  thread.append(item);
  return heading;
}

function appendTurn(prompt, answer) {
  appendMessage("user", "You", prompt);
  const heading = appendMessage("assistant", "Bymyself", answer);
  const entries = [["user", prompt], ["assistant", answer]].map(([role, content]) => ({
    role, content: Array.from(content).slice(0, 1200).join("")
  }));
  history = [...history, ...entries].slice(-8);
  thread.hidden = false;
  heading.focus();
}

async function connect() {
  if (!window.isSecureContext) {
    installGuide.hidden = true;
    showConnection("Open the secure HTTPS address supplied by the appliance owner.", false);
    return;
  }
  id("retry").disabled = true;
  setConnection("checking", "Checking connection");
  try {
    const device = await request("/api/device");
    showDevice(device);
  } catch (error) {
    showConnection(error.message);
  } finally {
    id("retry").disabled = false;
  }
}

id("retry").addEventListener("click", connect);

pairForm.addEventListener("submit", async event => {
  event.preventDefault();
  const code = id("code").value.trim();
  if (!code) {
    pairStatus.textContent = "Enter the pairing code from the appliance owner.";
    id("code").focus();
    return;
  }
  id("pair").disabled = true;
  pairForm.reset();
  pairStatus.textContent = "Pairing this device…";
  try {
    const device = await request("/api/pair", { data: { code } });
    if (device.paired !== true) {
      throw new DeviceError("The appliance did not finish pairing this device. Try again.", 0);
    }
    pairStatus.textContent = "";
    showDevice(device);
    id("ask-title").focus();
  } catch (error) {
    pairStatus.textContent = error.message;
    id("code").focus();
  } finally {
    id("pair").disabled = false;
  }
});

askForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (activeRequest) return;
  const input = id("prompt");
  const draft = input.value;
  const prompt = draft.trim();
  if (!prompt) {
    askStatus.textContent = "Enter a prompt.";
    id("prompt").focus();
    return;
  }
  const controller = new AbortController();
  activeRequest = controller;
  id("ask").disabled = true;
  newConversation.disabled = false;
  askStatus.textContent = "The appliance is working on your request…";
  try {
    const data = history.length ? { prompt, history } : { prompt };
    const response = await request("/api/ask", { data, signal: controller.signal });
    if (activeRequest !== controller) return;
    if (typeof response.answer !== "string" || !response.answer.trim()) {
      throw new DeviceError("The appliance returned an empty response. Try again.", 0);
    }
    askStatus.textContent = "";
    if (input.value === draft) askForm.reset();
    appendTurn(prompt, response.answer);
  } catch (error) {
    if (activeRequest !== controller) return;
    if (error.status === 401) {
      clearWorkspace();
      showPanel(pairPanel);
      setConnection("connected", "Pairing needed");
      pairStatus.textContent = "This pairing has ended. Ask the appliance owner for a new code.";
      id("pair-title").focus();
    } else {
      askStatus.textContent = error.message;
    }
  } finally {
    if (activeRequest === controller) {
      activeRequest = null;
      id("ask").disabled = false;
      newConversation.disabled = thread.hidden;
    }
  }
});

newConversation.addEventListener("click", () => {
  clearWorkspace();
  id("prompt").focus();
});

id("logout").addEventListener("click", async () => {
  clearWorkspace();
  id("logout").disabled = true;
  id("ask").disabled = true;
  id("prompt").disabled = true;
  askStatus.textContent = "Disconnecting…";
  try {
    await request("/api/logout", { data: {} });
    showPanel(pairPanel);
    setConnection("connected", "Appliance found");
    pairStatus.textContent = "This device is disconnected.";
    id("pair-title").focus();
  } catch {
    askStatus.textContent = "Could not confirm disconnection. Rejoin the appliance network and try again.";
  } finally {
    id("logout").disabled = false;
    id("ask").disabled = false;
    id("prompt").disabled = false;
  }
});

window.addEventListener("pagehide", () => {
  clearWorkspace();
  showMember("");
  pairForm.reset();
});

window.addEventListener("pageshow", event => {
  if (event.persisted) {
    showPanel(null);
    connect();
  }
});

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
  id("install").hidden = false;
});

id("install").addEventListener("click", async () => {
  const prompt = installPrompt;
  installPrompt = null;
  id("install").hidden = true;
  if (prompt) {
    try {
      await prompt.prompt();
    } catch {
      // The browser's menu instructions remain available.
    }
  }
});

if (window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone) {
  installGuide.hidden = true;
}
connect();
