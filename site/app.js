"use strict";

const one = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];

function selectSource(id) {
  all("[data-passage]").forEach(article => { article.hidden = article.dataset.passage !== id; });
  all("[data-source]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.source === id));
    button.setAttribute("aria-controls", "evidence");
  });
}

all("[data-source]").forEach(button => button.addEventListener("click", () => selectSource(button.dataset.source)));
all("[data-view]").forEach(button => button.addEventListener("click", () => {
  all("[data-view]").forEach(tab => tab.setAttribute("aria-pressed", String(tab === button)));
  all(".view").forEach(view => { view.hidden = view.id !== button.dataset.view; });
  selectSource(button.dataset.view === "timeline" ? "1" : button.dataset.view === "related" ? "3" : "2");
}));
selectSource("2");

const repository = "https://github.com/xvautier/bymyself-ai";
const editions = {
  macos: ["macOS", "macOS 14 or later. Unzip and move the app to Applications. Apple Silicon tested, Intel tested through Rosetta.", "macOS"],
  linux: ["Linux · x64", "Ubuntu 24.04 with Python 3, libseccomp2 and Chromium sandbox support. Extract with permissions intact and run ./bymyself.", "Linux-x64"],
  windows: ["Windows · x64", "Requires Windows 11 with Windows Sandbox. Follow the included instructions to choose separate input and output folders.", "Windows-x64"],
  portable: ["Portable · Windows & more", "Browser edition for Windows, Linux and macOS. Extract the ZIP and open BYMYSELF.ai.html locally in a browser that supports Web Crypto.", "portable"],
  source: ["Source code", "The exact source for this release, including build instructions and tests.", "source"]
};

function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function downloadRow(key, info, version) {
  const [name, description, suffix] = editions[key];
  const expected = repository + "/releases/download/v" + version + "/bymyself.ai-" + suffix + ".zip";
  if (info.version !== version || info.url !== expected || !/^[a-f0-9]{64}$/.test(info.sha256)) {
    throw new Error("Unexpected download metadata");
  }
  const row = element("article", "", "package");
  row.id = "download-" + key + "-" + version;
  const content = element("div");
  const link = element("a", "ZIP", "download");
  link.href = expected;
  link.setAttribute("aria-label", "Download " + name + " " + version + " ZIP");
  link.prepend(one("#primary svg").cloneNode(true));
  const details = element("details");
  const summary = element("summary", "SHA-256");
  const checksum = element("code", info.sha256);
  details.append(summary, checksum);
  if (navigator.clipboard && window.isSecureContext) {
    const copy = element("button", "Copy checksum", "copy");
    copy.type = "button";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(info.sha256);
        copy.textContent = "Copied";
      } catch {
        copy.textContent = "Select the checksum above to copy";
      }
      setTimeout(() => { copy.textContent = "Copy checksum"; }, 3000);
    });
    details.append(copy);
  }
  content.append(element("h3", name), element("p", description), details);
  row.append(content, link);
  return row;
}

function showDownloads(manifest) {
  const version = manifest.review.version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid version");
  const rows = document.createDocumentFragment();
  const entries = { ...manifest.platforms, portable: manifest.portable, source: manifest.source };
  for (const key of Object.keys(editions)) {
    if (entries[key]?.status === "available") rows.append(downloadRow(key, entries[key], version));
  }
  if (!rows.childElementCount) throw new Error("No verified editions");
  if (entries.portable && entries.windows?.status !== "available") {
    const note = element("p", "On Windows, use the portable edition. The native Windows app still needs Windows Sandbox verification.", "platform-note");
    if (entries.linux?.status !== "available") note.textContent = "On Windows and Linux, use the portable edition. The native apps are still in testing.";
    rows.append(note);
  }
  one("#release").textContent = "Version " + version + " beta";
  one("#notes").href = repository + "/releases/tag/v" + version;
  one("#packages").replaceChildren(rows);
  const hash = location.hash.slice(1);
  if (hash.startsWith("download-")) (document.getElementById(hash) || one("#downloads")).scrollIntoView();
  else if (["download", "software", "updates", "release", "vault"].includes(hash)) one("#downloads").scrollIntoView();
  else if (["sample", "demo"].includes(hash)) one("#project-briefs").scrollIntoView();
}

fetch("/releases.json", { credentials: "omit", cache: "no-cache" })
  .then(response => {
    if (!response.ok) throw new Error("Release manifest unavailable");
    return response.json();
  })
  .then(showDownloads)
  .catch(() => { one("#release").textContent = "Downloads on GitHub"; });
