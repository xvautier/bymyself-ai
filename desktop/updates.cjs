"use strict";

const origin = "https://bymyself.ai";
const releasesURL = origin + "/releases.json";
const repository = "/xvautier/bymyself-ai";
const versionPattern = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/;
const checksumPattern = /^[a-f0-9]{64}$/;
const revisionPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const maximumManifest = 512 * 1024;

function isNewer(candidate, installed) {
  if (typeof candidate !== "string" || typeof installed !== "string" ||
      !versionPattern.test(candidate) || !versionPattern.test(installed)) return false;
  const next = candidate.split(".").map(Number);
  const current = installed.split(".").map(Number);
  const firstDifference = next.findIndex((part, index) => part !== current[index]);
  return firstDifference !== -1 && next[firstDifference] > current[firstDifference];
}

function githubPath(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.origin === "https://github.com" && !url.username && !url.password && !url.search && !url.hash) {
      return url.pathname;
    }
  } catch {
    return null;
  }
  return null;
}

function isDesktopArchive(value, version, platform) {
  if (typeof value !== "string" || !value.endsWith(".zip")) return false;
  const filename = "bymyself.ai-" + platform + "-x64.zip";
  const prefix = "/releases/" + version + "/";
  for (const allowed of [prefix, origin + prefix]) {
    if (value.startsWith(allowed) && value.slice(allowed.length).toLowerCase() === filename) return true;
  }
  const path = githubPath(value);
  return [version, "v" + version].some(tag => {
    const allowed = repository + "/releases/download/" + tag + "/";
    return path?.startsWith(allowed) && path.slice(allowed.length).toLowerCase() === filename;
  });
}

function pinnedRevision(value) {
  const path = githubPath(value);
  if (!path?.startsWith(repository + "/")) return null;
  const [type, revision, ...rest] = path.slice(repository.length + 1).split("/");
  return !rest.length && ["tree", "commit"].includes(type) && revisionPattern.test(revision) ? revision : null;
}

function isReleaseReview(review, version) {
  if (review?.version !== version || githubPath(review.repository)?.replace(/\/$/, "") !== repository) return false;
  const notes = githubPath(review.releaseNotes);
  const target = pinnedRevision(review.toRevision);
  if (!target || ![repository + "/releases/tag/", repository + "/blob/"].some(prefix => notes?.startsWith(prefix))) {
    return false;
  }
  if (!review.fromRevision && !review.comparison) return true;
  const previous = pinnedRevision(review.fromRevision);
  return previous !== null && githubPath(review.comparison) === repository + "/compare/" + previous + "..." + target;
}

function selectUpdate(manifest, installed, os, arch) {
  const platform = os === "win32" ? "windows" : os === "linux" ? "linux" : null;
  if (!platform || arch !== "x64") return null;
  const offer = manifest?.platforms?.[platform];
  if (!["available", "ready"].includes(offer?.status) || offer.distribution !== "desktop" ||
      offer.architecture !== arch || !isNewer(offer.version, installed) ||
      typeof offer.sha256 !== "string" || !checksumPattern.test(offer.sha256) ||
      !isDesktopArchive(offer.url, offer.version, platform)) return null;
  if (![manifest.review, manifest.reviews?.[offer.version]].some(review => isReleaseReview(review, offer.version))) {
    return null;
  }
  return { version: offer.version, reviewURL: origin + "/#download-" + platform + "-" + offer.version };
}

async function checkForUpdate(installed, os, arch, request = fetch) {
  if (!["win32", "linux"].includes(os) || arch !== "x64") return null;
  try {
    const response = await request(releasesURL, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status !== 200 || !response.body) return null;
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maximumManifest) return null;
      chunks.push(chunk);
    }
    const body = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
    return selectUpdate(JSON.parse(body), installed, os, arch);
  } catch {
    return null;
  }
}

module.exports = { checkForUpdate, selectUpdate };
