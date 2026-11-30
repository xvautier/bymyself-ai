"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { checkForUpdate, selectUpdate } = require("./updates.cjs");

const repository = "https://github.com/xvautier/bymyself-ai";
const version = "0.3.2";
const previous = "1".repeat(40);
const target = "2".repeat(40);
const offer = { version, status: "available", distribution: "desktop", architecture: "x64", sha256: "3".repeat(64) };
const manifest = {
  platforms: {
    windows: { ...offer, url: repository + "/releases/download/v0.3.2/bymyself.ai-Windows-x64.zip" },
    linux: { ...offer, url: "/releases/0.3.2/bymyself.ai-Linux-x64.zip" },
  },
  review: {
    repository,
    version,
    releaseNotes: repository + "/releases/tag/v" + version,
    fromRevision: repository + "/tree/" + previous,
    toRevision: repository + "/tree/" + target,
    comparison: repository + "/compare/" + previous + "..." + target,
  },
  reviews: {},
};

test("selects the released desktop build for each platform and compares version parts numerically", () => {
  assert.deepEqual(selectUpdate(manifest, "0.3.1", "win32", "x64"), {
    version: "0.3.2",
    reviewURL: "https://bymyself.ai/#download-windows-0.3.2",
  });
  assert.deepEqual(selectUpdate(manifest, "0.3.1", "linux", "x64"), {
    version: "0.3.2",
    reviewURL: "https://bymyself.ai/#download-linux-0.3.2",
  });
  assert.equal(selectUpdate(manifest, "0.3.2", "win32", "x64"), null);
  assert.equal(selectUpdate(manifest, "0.3.10", "win32", "x64"), null);
  assert.equal(selectUpdate(manifest, "0.03.1", "win32", "x64"), null);
});

test("requires an available x64 desktop archive with a matching official release review", () => {
  const published = structuredClone(manifest);
  published.reviews["0.3.2"] = published.review;
  published.review = { version: "0.4.0" };
  assert.equal(selectUpdate(published, "0.3.1", "linux", "x64")?.version, "0.3.2");
  assert.equal(selectUpdate(published, "0.3.1", "linux", "arm64"), null);
  assert.equal(selectUpdate(published, "0.3.1", "darwin", "x64"), null);
  for (const changes of [
    { status: "unavailable" },
    { distribution: "portable" },
    { architecture: "arm64" },
    { sha256: "missing" },
    { url: "https://example.org/releases/0.3.2/bymyself.ai-Linux-x64.zip" },
    { url: "/releases/0.3.2/bymyself.ai-Windows-x64.zip" },
  ]) {
    const invalid = structuredClone(published);
    Object.assign(invalid.platforms.linux, changes);
    assert.equal(selectUpdate(invalid, "0.3.1", "linux", "x64"), null);
  }
  published.reviews["0.3.2"].toRevision = "https://github.com/xvautier/bymyself-ai/tree/main";
  assert.equal(selectUpdate(published, "0.3.1", "linux", "x64"), null);
});

test("checks only the public manifest and silently handles failed or oversized responses", async () => {
  const update = await checkForUpdate("0.3.1", "win32", "x64", async (url, options) => {
    assert.equal(url, "https://bymyself.ai/releases.json");
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.body, undefined);
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json(manifest);
  });
  assert.equal(update?.version, "0.3.2");
  for (const failure of [
    () => { throw new Error("Offline"); },
    () => new Response("", { status: 503 }),
    () => new Response("{"),
    () => new Response(" ".repeat(512 * 1024 + 1)),
  ]) {
    assert.equal(await checkForUpdate("0.3.1", "win32", "x64", failure), null);
  }
});
