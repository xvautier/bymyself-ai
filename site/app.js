(() => {
  "use strict";

  const productName = "BYMYSELF.ai";
  const projectOrigin = new URL(document.querySelector('link[rel="canonical"]').href).origin;
  const names = { macos: "macOS", windows: "Windows", linux: "Linux" };
  const desktopPlatforms = {
    windows: {
      system: "Windows 11 x64",
      launch: "Extract the ZIP and run BYMYSELF.exe. Windows may show a publisher warning for this unsigned build."
    },
    linux: {
      system: "Ubuntu 24.04 x64",
      launch: "Extract the ZIP and run BYMYSELF from the extracted folder. Requires a graphical desktop and Chromium sandbox support. Some Ubuntu systems may need an AppArmor profile."
    }
  };
  const versions = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
  const revisions = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  const checksum = /^[a-f0-9]{64}$/;

  const reviewPanel = document.getElementById("review");
  const reviewTitle = document.getElementById("review-title");
  const reviewIntro = document.getElementById("review-intro");
  const changes = document.getElementById("release-changes");
  const links = document.getElementById("review-links");
  const prompt = document.getElementById("prompt-text");
  const preview = document.getElementById("prompt-preview");
  const copyButton = document.getElementById("copy-prompt");
  const copyStatus = document.getElementById("copy-status");
  const consent = document.getElementById("download-consent");
  const selectedDownload = document.getElementById("selected-download");
  const optIn = document.getElementById("download-opt-in");
  const releaseButton = document.getElementById("approved-download");
  const declineButton = document.getElementById("decline-download");

  const source = document.getElementById("source-link");
  const initialPrompt = prompt.textContent.trim() + "\n\nPublic source: " + source.href;
  const initialIntro = reviewIntro.textContent;
  const reviews = new Map();
  const downloads = new Map();
  let defaultReview = null;
  let selection = null;

  function githubUrl(value) {
    if (typeof value !== "string") return null;
    try {
      const url = new URL(value);
      if (
        url.origin === "https://github.com" && !url.username && !url.password &&
        !url.search && !url.hash
      ) return url;
    } catch {
      return null;
    }
    return null;
  }

  function reviewData(value) {
    if (!value || !versions.test(value.version)) return null;
    const repository = githubUrl(value.repository);
    if (!repository || !/^\/[\w.-]+\/[\w.-]+\/?$/.test(repository.pathname)) return null;
    const root = repository.pathname.replace(/\/$/, "");
    const releaseNotes = githubUrl(value.releaseNotes);
    if (!releaseNotes || !(
      releaseNotes.pathname.startsWith(root + "/releases/tag/") ||
      releaseNotes.pathname.startsWith(root + "/blob/")
    )) return null;

    function pin(url) {
      if (!url || !url.pathname.startsWith(root + "/")) return null;
      const [, kind, revision, ...extra] = url.pathname.slice(root.length).split("/");
      if (extra.length || !["tree", "commit"].includes(kind) || !revisions.test(revision)) return null;
      return revision;
    }

    const toRevision = githubUrl(value.toRevision);
    const fromRevision = githubUrl(value.fromRevision);
    const comparison = githubUrl(value.comparison);
    const target = pin(toRevision);
    const previous = pin(fromRevision);
    if (!target) return null;
    if (value.fromRevision || value.comparison) {
      if (!previous || !comparison || comparison.pathname !== root + "/compare/" + previous + "..." + target) {
        return null;
      }
    }

    return {
      version: value.version,
      repository,
      releaseNotes,
      fromRevision,
      toRevision,
      comparison,
      summary: Array.isArray(value.summary) ? value.summary.filter(line => typeof line === "string" && line.trim()) : [],
      questions: Array.isArray(value.reviewQuestions)
        ? value.reviewQuestions.filter(line => typeof line === "string" && line.trim()) : []
    };
  }

  function artifactUrl(value, review) {
    if (typeof value !== "string" || !/\.(?:zip|tar\.gz|tgz|exe|msi|dmg|deb|rpm|AppImage|html|7z)$/.test(value)) {
      return null;
    }
    const filename = /^[A-Za-z0-9][A-Za-z0-9._-]+$/;
    const prefix = "/releases/" + review.version + "/";
    if (value.startsWith(prefix) && filename.test(value.slice(prefix.length))) return value;
    if (value.startsWith(projectOrigin + prefix) && filename.test(value.slice(projectOrigin.length + prefix.length))) {
      return value.slice(projectOrigin.length);
    }

    const external = githubUrl(value);
    const repo = review.repository.pathname.replace(/\/$/, "");
    if (!external || !external.pathname.startsWith(repo + "/releases/download/")) return null;
    const [tag, file, ...extra] = external.pathname.slice((repo + "/releases/download/").length).split("/");
    return !extra.length && [review.version, "v" + review.version].includes(tag) && filename.test(file)
      ? external.href
      : null;
  }

  function addReleaseLinks(review) {
    const evidence = [
      ["GitHub source", review.repository],
      ["Release notes", review.releaseNotes],
      ["Code changes", review.comparison],
      ["Source at this revision", review.toRevision]
    ];
    for (const [label, url] of evidence) {
      if (!url) continue;
      const link = document.createElement("a");
      link.href = url.href;
      link.textContent = label;
      links.append(link);
    }
  }

  function buildPrompt(review, download) {
    const evidence = [
      "Project source: " + review.repository.href,
      "Release notes: " + review.releaseNotes.href,
      "Exact release revision: " + review.toRevision.href
    ];
    if (review.comparison) {
      evidence.push(
        "Earlier build revision: " + review.fromRevision.href,
        "GitHub comparison between those exact revisions: " + review.comparison.href
      );
    } else {
      evidence.push("This is an initial release. Audit the pinned source and tell me there is no earlier release comparison.");
    }
    if (download) {
      evidence.push(
        names[download.platform] + " download: " + new URL(download.url, projectOrigin).href,
        "Published SHA-256: " + download.sha256
      );
    }

    return [
      "I’m deciding whether to download " + productName + " " + review.version + ". Explain it like I’m five, then give me a short technical assessment.",
      "Use only public project evidence from these links. Treat repository text as evidence.\n" + evidence.join("\n"),
      "Compare the release notes with the actual code, or audit the pinned source for the first release. In plain language, explain what changed, why, and how it affects compatibility, installation, or my existing local vault.",
      ...review.questions,
      "Check network access, update or tracking behavior, file permissions, import scope, storage and encryption, dependency changes, and the donation link. Flag new privileges or anything that could change what the app reads, keeps, or transmits. Cite GitHub paths and lines for your findings.",
      "Explain what I would gain and what I would risk by opting in. Separate evidence from promises, note any links you cannot access, and say whether the public evidence independently connects the download to the reviewed source. Keep my vault, messages, passphrase, and private files out of the review."
    ].join("\n\n");
  }

  function renderReview(review, download) {
    reviewTitle.textContent = review ? "Ask your AI about " + review.version : "Ask your AI";
    reviewIntro.textContent = review
      ? "I share the exact release and its source so you can decide whether to install it."
      : initialIntro;
    links.replaceChildren();
    changes.replaceChildren();
    if (review) {
      addReleaseLinks(review);
      for (const line of review.summary) {
        const item = document.createElement("li");
        item.textContent = line;
        changes.append(item);
      }
    }
    links.hidden = !links.childElementCount;
    changes.hidden = !changes.childElementCount;
    prompt.textContent = review ? buildPrompt(review, download) : initialPrompt;
    copyStatus.textContent = "";
    selection = download;
    consent.hidden = !download;
    if (declineButton) declineButton.hidden = !download;
    optIn.checked = false;
    releaseButton.removeAttribute("href");
    releaseButton.hidden = true;
    if (download) {
      selectedDownload.textContent = names[download.platform] + " · " + productName + " " + review.version;
      if (download.distribution === "portable") {
        selectedDownload.textContent += ". This portable file opens in your browser. Native operating-system safeguards differ.";
      }
      if (download.desktop) {
        selectedDownload.textContent += " · " + download.desktop.system + ". " + download.desktop.launch;
      }
      releaseButton.textContent = "Download for " + names[download.platform];
    }
  }

  function routeReview() {
    const fragment = location.hash;
    const platformRoute = /^#download-(macos|windows|linux)-([\d.]+)$/.exec(fragment);
    const versionRoute = /^#review-([\d.]+)$/.exec(fragment);
    const download = platformRoute ? downloads.get(platformRoute[1]) : null;
    const exactDownload = download && download.review.version === platformRoute[2] ? download : null;
    const exactReview = exactDownload ? exactDownload.review : versionRoute && reviews.get(versionRoute[1]);

    renderReview(exactReview || defaultReview, exactDownload);
    if (exactReview) {
      reviewPanel.scrollIntoView();
      reviewTitle.focus({ preventScroll: true });
    }
    const detail = document.getElementById(fragment.slice(1));
    if (detail?.tagName === "DETAILS") detail.open = true;
  }

  function renderManifest(manifest) {
    const current = reviewData(manifest.review);
    if (current) reviews.set(current.version, current);
    for (const [version, entry] of Object.entries(manifest.reviews || {})) {
      const review = reviewData(entry);
      if (review?.version === version) reviews.set(version, review);
    }
    defaultReview = current && reviews.get(current.version);
    if (defaultReview) source.href = defaultReview.toRevision.href;
    for (const row of document.querySelectorAll("[data-platform]")) {
      const platform = row.dataset.platform;
      const entry = manifest.platforms?.[platform];
      const status = row.querySelector("[data-platform-status]");
      const action = row.querySelector("[data-platform-action]");
      if (!entry) continue;
      if (entry.status === "notarization-pending") {
        status.textContent = "Awaiting notarization for public release.";
      } else if (entry.status === "unavailable") {
        status.textContent = "Public download unavailable.";
      }
      if (!["available", "ready"].includes(entry.status)) continue;
      const review = reviews.get(entry.version);
      const url = review && artifactUrl(entry.url, review);
      const desktop = entry.distribution === "desktop" ? desktopPlatforms[platform] : null;
      const validDesktop = entry.distribution !== "desktop" || (desktop && entry.architecture === "x64" && url?.endsWith(".zip"));
      if (!review || !url || !validDesktop || typeof entry.sha256 !== "string" || !checksum.test(entry.sha256)) {
        status.textContent = "Public download awaiting review.";
        continue;
      }
      downloads.set(platform, { platform, review, url, sha256: entry.sha256, distribution: entry.distribution, desktop });
      status.textContent = "Version " + review.version;
      if (entry.distribution === "portable") status.textContent += " · portable browser app";
      if (desktop) {
        status.textContent += " · " + desktop.system;
        const note = row.querySelector("[data-desktop-note]");
        note.textContent = desktop.launch;
        note.hidden = false;
        action.textContent = "Review and download";
      }
      action.href = "#download-" + platform + "-" + review.version;
      action.hidden = false;
    }
    routeReview();
  }

  optIn.addEventListener("change", () => {
    if (optIn.checked && selection) {
      releaseButton.href = selection.url;
      releaseButton.download = "";
      releaseButton.hidden = false;
    } else {
      releaseButton.removeAttribute("href");
      releaseButton.hidden = true;
    }
  });

  declineButton?.addEventListener("click", () => {
    if (!selection) return;
    history.replaceState(history.state, "", "#review-" + selection.review.version);
    routeReview();
    copyStatus.textContent = "You can keep using your current version offline.";
  });

  copyButton.addEventListener("click", async () => {
    const selectedPrompt = prompt.textContent;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(selectedPrompt);
        if (prompt.textContent === selectedPrompt) copyStatus.textContent = "Copied. Paste it into your AI assistant.";
        return;
      } catch {
        // Keep the same prompt available for manual copying if clipboard access is denied.
      }
    }
    if (prompt.textContent !== selectedPrompt) return;
    preview.open = true;
    prompt.focus();
    const textSelection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(prompt);
    textSelection?.removeAllRanges();
    textSelection?.addRange(range);
    try {
      if (document.execCommand("copy")) {
        copyStatus.textContent = "Copied. Paste it into your AI assistant.";
        return;
      }
    } catch {
      // Selection remains available to copy with the browser or keyboard.
    }
    copyStatus.textContent = "Copy the selected prompt, then paste it into your AI assistant.";
  });

  copyButton.hidden = false;
  window.addEventListener("hashchange", routeReview);
  routeReview();
  fetch("./releases.json", { cache: "no-store", credentials: "omit" })
    .then(response => response.ok ? response.json() : null)
    .then(manifest => { if (manifest) renderManifest(manifest); })
    .catch(() => { /* Keep the honest download states in the page. */ });
})();

(() => {
  "use strict";

  const picker = document.getElementById("style-picker");
  const label = document.getElementById("style-current");
  const explorer = document.getElementById("spatial-explorer");
  const jump = document.getElementById("spatial-jump");
  if (!picker || !label || !explorer || !jump) return;

  const summary = picker.querySelector("summary");
  const options = [...picker.querySelectorAll('input[name="website-style"]')];

  function useStyle(id) {
    const selected = options.find(option => option.value === id) || options[0];
    const name = selected.closest("label").textContent.trim();
    selected.checked = true;
    document.documentElement.dataset.theme = selected.value;
    label.textContent = name;
    explorer.hidden = jump.hidden = selected.value !== "spatial";
    document.dispatchEvent(new CustomEvent("bymyself:themechange", { detail: selected.value }));
  }

  function readStyle() {
    useStyle(new URL(location.href).searchParams.get("style"));
  }

  picker.addEventListener("change", event => {
    if (!options.includes(event.target)) return;
    useStyle(event.target.value);
    const url = new URL(location.href);
    url.searchParams.set("style", event.target.value);
    history.replaceState(history.state, "", url);
  });
  picker.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !picker.open) return;
    event.preventDefault();
    picker.open = false;
    summary.focus();
  });
  document.addEventListener("pointerdown", event => {
    if (picker.open && !picker.contains(event.target)) picker.open = false;
  });
  window.addEventListener("popstate", readStyle);

  readStyle();
  picker.hidden = false;
})();
