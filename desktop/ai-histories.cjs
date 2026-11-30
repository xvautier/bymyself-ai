"use strict";

const { constants } = require("node:fs");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const providers = Object.freeze({
  codex: { override: "CODEX_HOME", roots: [["sessions"], ["archived_sessions"]],
    home: ".codex", depth: 6, matches: parts => /^rollout-.*\.jsonl$/i.test(parts.at(-1)) },
  claudeCode: { override: "CLAUDE_CONFIG_DIR", roots: [["projects"]],
    home: ".claude", depth: 2, matches: parts => parts.length === 2 && /^(?!agent-).+\.jsonl$/i.test(parts[1]) },
  geminiCLI: { override: "GEMINI_CLI_HOME", roots: [[".gemini", "tmp"]], depth: 3,
    matches: parts => parts.length === 3 && parts[1] === "chats" && /^session-.*\.jsonl?$/i.test(parts[2]) },
  githubCopilotCLI: { override: "COPILOT_HOME", roots: [["session-state"]],
    home: ".copilot", depth: 2, matches: parts => parts.length === 2 && parts[1] === "events.jsonl" },
  antigravity: { roots: ["antigravity", "antigravity-cli", "antigravity-ide"].map(app => [".gemini", app, "brain"]),
    depth: 4, matches: parts => parts.length === 4 && parts.slice(1).join("/") === ".system_generated/logs/transcript.jsonl" },
});
const contextFolders = Object.freeze({ documents: "Documents", desktop: "Desktop" });
const contextFiles = { depth: 7, matches: parts => /\.(?:txt|md|markdown|json|jsonl)$/i.test(parts.at(-1)) };
const perFile = 32 * 1024 * 1024;
const perImport = 256 * 1024 * 1024;
const maxFiles = 4000;
const maxEntries = 50000;
const fingerprintsLimit = 50000;
const decode = new TextDecoder("utf-8", { fatal: true });

function localAbsolute(folder) {
  return typeof folder === "string" && path.isAbsolute(folder) && !path.parse(folder).root.startsWith("\\\\");
}

function within(base, candidate) {
  const relative = path.relative(base, candidate);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

async function* rootsFor(provider, home, env) {
  const override = provider.override && env[provider.override];
  const base = override || home;
  if (!localAbsolute(base)) return;
  const canonicalBase = await fs.realpath(base).catch(() => null);
  if (!localAbsolute(canonicalBase)) return;
  const parent = provider.home && !override ? path.join(canonicalBase, provider.home) : canonicalBase;
  for (const components of provider.roots) {
    const folder = path.join(parent, ...components);
    const root = await fs.realpath(folder).catch(() => null);
    if (root === null || path.relative(folder, root) !== "" || !within(canonicalBase, root)) continue;
    const info = await fs.lstat(root).catch(() => null);
    if (info?.isDirectory()) yield { path: root, device: info.dev };
  }
}

async function localContextRoot(folder, home) {
  if (!localAbsolute(folder) || !localAbsolute(home)) return null;
  const canonicalHome = await fs.realpath(home).catch(() => null);
  if (!canonicalHome) return null;
  const relative = path.relative(home, folder);
  if (!relative || !within(home, folder) ||
      relative.split(path.sep).some(part => /^(?:onedrive\b.*|cloudstorage|mobile documents|dropbox\b.*|google drive\b.*)$/i.test(part))) return null;
  const expected = path.join(canonicalHome, relative);
  const root = await fs.realpath(expected).catch(() => null);
  if (root === null || path.relative(expected, root) !== "") return null;
  const [info, homeInfo] = await Promise.all([fs.lstat(root), fs.stat(canonicalHome)]).catch(() => []);
  return info?.isDirectory() && info.dev === homeInfo?.dev ? { path: root, device: info.dev } : null;
}

function allowedDirectory(kind, parts) {
  if (kind === "geminiCLI" && parts.length === 2) return parts[1] === "chats";
  if (kind === "antigravity") {
    const expected = [".system_generated", "logs"][parts.length - 2];
    return expected === undefined || parts.at(-1) === expected;
  }
  return true;
}

async function* candidates(kind, root, budget, parts = []) {
  const provider = providers[kind] ?? contextFiles;
  const folder = path.join(root.path, ...parts);
  const resolved = await fs.realpath(folder).catch(() => null);
  const info = await fs.lstat(folder).catch(() => null);
  if (resolved === null || path.relative(folder, resolved) !== "" || !info?.isDirectory() || info.dev !== root.device) return;
  const entries = await fs.opendir(folder).catch(() => null);
  if (!entries) return;
  for await (const entry of entries) {
    if (budget.remaining-- <= 0) return;
    if (entry.name.startsWith(".") && !(kind === "antigravity" && entry.name === ".system_generated")) continue;
    if (entry.name.includes("\\")) continue;
    const relative = [...parts, entry.name];
    if (entry.isDirectory() && relative.length < provider.depth && allowedDirectory(kind, relative)) {
      yield* candidates(kind, root, budget, relative);
    } else if (entry.isFile() && provider.matches(relative)) {
      if (kind === "geminiCLI" && entry.name.endsWith(".json")) {
        const newer = await fs.lstat(path.join(folder, entry.name + "l")).catch(() => null);
        if (newer?.isFile() && newer.dev === root.device && newer.size > 0 && newer.size <= perFile) continue;
      }
      yield relative;
    }
  }
}

async function transcriptInfo(kind, root, parts) {
  const file = path.join(root.path, ...parts);
  const resolved = await fs.realpath(file);
  const expected = await fs.lstat(file);
  if (path.relative(file, resolved) !== "" || !expected.isFile() || expected.dev !== root.device ||
      expected.size > perFile) return null;
  const fingerprint = createHash("sha256").update(JSON.stringify([kind, file, expected.dev, expected.ino,
    expected.size, expected.mtimeMs, expected.ctimeMs])).digest("hex");
  return { file, expected, fingerprint };
}

async function readTranscript({ file, expected }) {
  const extraFlags = process.platform === "win32" ? 0 : (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await fs.open(file, constants.O_RDONLY | extraFlags);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.dev !== expected.dev || info.ino !== expected.ino || info.size !== expected.size ||
        info.mtimeMs !== expected.mtimeMs || info.ctimeMs !== expected.ctimeMs ||
        path.relative(file, await fs.realpath(file)) !== "") return null;
    const data = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return offset === data.length ? decode.decode(data) : null;
  } finally {
    await handle.close();
  }
}

function aiHistories(home, env, folders = {}) {
  const kinds = [...Object.keys(providers), ...Object.keys(contextFolders)];

  async function* availableRoots(kind) {
    if (Object.hasOwn(providers, kind)) {
      yield* rootsFor(providers[kind], home, env);
    } else {
      const root = await localContextRoot(folders[kind], home);
      if (root) yield root;
    }
  }

  async function discoverPaths(kind) {
    const paths = [];
    try {
      const budget = { remaining: maxEntries };
      for await (const root of availableRoots(kind)) {
        if (Object.hasOwn(contextFolders, kind)) paths.push(root.path);
        else {
          for await (const _ of candidates(kind, root, budget)) {
            paths.push(root.path);
            break;
          }
        }
      }
    } catch {
      return paths;
    }
    return paths;
  }

  async function* read(kinds, approvedPaths, fingerprints) {
    let bytesLeft = perImport;
    let filesLeft = maxFiles;
    let unchanged = 0;
    let entriesLimited = false;
    for (const kind of kinds) {
      const budget = { remaining: maxEntries };
      for await (const root of availableRoots(kind)) {
        if (!approvedPaths[kind].includes(root.path)) continue;
        const label = kind === "antigravity" ? path.basename(path.dirname(root.path)) : path.basename(root.path);
        const prefix = kind === "codex" || kind === "antigravity" ? [label] : [];
        for await (const parts of candidates(kind, root, budget)) {
          const file = await transcriptInfo(kind, root, parts).catch(() => null);
          if (file && fingerprints.has(file.fingerprint)) {
            unchanged += 1;
            continue;
          }
          const size = file?.expected.size ?? 0;
          if (filesLeft <= 0 || size > bytesLeft) {
            yield { unchanged, limit: "import" };
            return;
          }
          filesLeft -= 1;
          bytesLeft -= size;
          const text = file ? await readTranscript(file).catch(() => null) : null;
          const folderName = contextFolders[kind];
          yield { kind: folderName ? "fullImport" : kind, folderName,
            path: root.path, relativePath: [...prefix, ...parts].join("/"), text,
            fingerprint: text === null ? undefined : file.fingerprint };
        }
      }
      if (budget.remaining < 0) entriesLimited = true;
    }
    yield { unchanged, limit: entriesLimited ? "search" : null };
  }

  return {
    discover: () => Promise.all(kinds.map(async kind => [kind, await discoverPaths(kind)]))
      .then(results => Object.fromEntries(results)),
    start({ kinds: selected, approvedPaths, fingerprints = [] } = {}) {
      if (!Array.isArray(selected) || !selected.length || selected.length > kinds.length ||
          !selected.every(kind => kinds.includes(kind))) {
        throw new Error("Choose a supported AI source.");
      }
      if (!selected.every(kind => Array.isArray(approvedPaths?.[kind]) && approvedPaths[kind].every(localAbsolute))) {
        throw new Error("Review the selected source folders before importing.");
      }
      if (!Array.isArray(fingerprints) || fingerprints.length > fingerprintsLimit ||
          !fingerprints.every(value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value))) {
        throw new Error("The local AI history index is invalid.");
      }
      return read(new Set(selected), approvedPaths, new Set(fingerprints));
    },
  };
}

module.exports = { aiHistories };
