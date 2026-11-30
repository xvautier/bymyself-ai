"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { aiHistories } = require("./ai-histories.cjs");

test("discovers opted-in provider roots and skips files outside their conversation layouts", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "bymyself-histories-"));
  try {
    const home = await fs.realpath(temp);
    const write = async (relative, text) => {
      const file = path.join(home, relative);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, text);
    };
    await write("codex-alt/sessions/2026/11/29/rollout-demo.jsonl", "active Codex");
    await write("codex-alt/archived_sessions/rollout-old.jsonl", "archived Codex");
    await write(".codex/sessions/rollout-ignored.jsonl", "default Codex");
    await write(".claude/projects/project/session.jsonl", "Claude");
    await write(".claude/projects/project/agent-excluded.jsonl", "excluded Claude agent");
    await write(".claude/projects/project/session/subagents/agent-example.jsonl", "Claude subagent");
    await write(".gemini/tmp/project/chats/session-demo.json", "legacy Gemini");
    await write(".gemini/tmp/project/chats/session-demo.jsonl", "current Gemini");
    await write(".gemini/tmp/project/checkpoints/session-demo.json", "Gemini checkpoint");
    await write(".copilot/session-state/session/events.jsonl", "Copilot");
    await write(".copilot/session-state/session/workspace.yaml", "Copilot YAML");
    await write(".gemini/antigravity/brain/thread/.system_generated/logs/transcript.jsonl", "Antigravity");
    await write(".gemini/antigravity/brain/thread/extra/.system_generated/logs/transcript.jsonl", "nested Antigravity");
    await write("Documents/project/notes.md", "Approved text file");
    await write("Documents/.private.json", "Hidden file");
    await write("Documents/project/assets.zip", "Unsupported asset");
    await write("OneDrive/Desktop/private.md", "Cloud folder");
    if (process.platform !== "win32") {
      await fs.symlink(path.join(home, ".claude/projects/project/session.jsonl"),
        path.join(home, "codex-alt/sessions/rollout-linked.jsonl"));
    }

    const histories = aiHistories(home, { CODEX_HOME: path.join(home, "codex-alt") }, {
      documents: path.join(home, "Documents"), desktop: path.join(home, "OneDrive", "Desktop"),
    });
    const detected = await histories.discover();
    assert.deepEqual(detected, {
      codex: [path.join(home, "codex-alt", "sessions"), path.join(home, "codex-alt", "archived_sessions")],
      claudeCode: [path.join(home, ".claude", "projects")],
      geminiCLI: [path.join(home, ".gemini", "tmp")],
      githubCopilotCLI: [path.join(home, ".copilot", "session-state")],
      antigravity: [path.join(home, ".gemini", "antigravity", "brain")],
      documents: [path.join(home, "Documents")], desktop: [],
    });
    assert.throws(() => histories.start({ kinds: [home] }), /supported AI source/);
    const kinds = Object.keys(detected).filter(kind => !["desktop", "documents"].includes(kind));
    const first = [];
    for await (const entry of histories.start({ kinds, approvedPaths: detected })) first.push(entry);
    assert.deepEqual(first.pop(), { unchanged: 0, limit: null });
    assert.deepEqual(first.map(({ text }) => text).sort(), [
      "Antigravity", "Claude", "Copilot", "active Codex", "archived Codex", "current Gemini",
    ]);
    assert.ok(first.some(({ relativePath }) => relativePath === "sessions/2026/11/29/rollout-demo.jsonl"));
    assert.ok(first.some(({ relativePath }) => relativePath === "archived_sessions/rollout-old.jsonl"));
    assert.ok(first.some(({ relativePath }) => relativePath === "antigravity/thread/.system_generated/logs/transcript.jsonl"));

    // A provider's newly created archive is eligible only after its path has been reviewed.
    const approvedPaths = { codex: [detected.codex[0]] };
    const limited = [];
    for await (const entry of histories.start({ kinds: ["codex"], approvedPaths })) {
      if (entry.text) limited.push(entry.text);
    }
    assert.deepEqual(limited, ["active Codex"]);
    assert.throws(() => histories.start({ kinds: ["codex"] }), /Review the selected source folders/);

    const folders = [];
    for await (const entry of histories.start({ kinds: ["documents", "desktop"], approvedPaths: detected })) folders.push(entry);
    assert.equal(folders.length, 2);
    assert.equal(folders[0].kind, "fullImport");
    assert.equal(folders[0].folderName, "Documents");
    assert.equal(folders[0].relativePath, "project/notes.md");
    assert.equal(folders[0].text, "Approved text file");

    await write(".copilot/session-state/session/events.jsonl", "updated Copilot");
    const fingerprints = first.map(file => file.fingerprint);
    const refreshed = [];
    for await (const entry of histories.start({ kinds, approvedPaths: detected, fingerprints })) refreshed.push(entry);
    assert.equal(refreshed[0].text, "updated Copilot");
    assert.deepEqual(refreshed.slice(1), [{ unchanged: 5, limit: null }]);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});
