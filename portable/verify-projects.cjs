"use strict";

// Run with local Playwright: node portable/verify-projects.cjs portable.html renderer.html
// BYMYSELF_TEST_CHROMIUM selects a browser. BYMYSELF_TEST_NARRATIVE_MODEL opts into real CPU generation.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const model = process.env.BYMYSELF_TEST_NARRATIVE_MODEL;
const first = "We decided to water the garden on Tuesday and Friday mornings.";
const repeat = first.slice(0, -1) + "!";
const revised = "We switched the watering schedule to Monday and Thursday mornings because the gate is locked on Tuesdays.";
const practice = "I installed drip irrigation in the Cafe\u0301 planters 🌱.";
const second = "I repaired the drip irrigation lines in the school greenhouse.";
const outside = "I repaired drip irrigation beside the private cottage.";
const prefix = "> " + practice + "\n\n" + "💧".repeat(2000) + "\n\n- ";
const user = (text, day) => ({ role: "user", text, timestamp: day ? new Date(Date.UTC(2026, 5, day)).toISOString() : null });
const reply = text => ({ role: "assistant", text });
const garden = [
  user(first, 1), reply("We should check soil moisture before the first shift."), user(repeat, 2),
  user(prefix + practice + "\n<img src=invalid>", 3), user("Check the garden tank before each shift."),
];
const greenhouse = [user(second, 5), reply("Consistent soil moisture protects young seedlings.")];

const file = (name, messages) => ({ name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(messages)) });
const project = (page, name) => page.locator("#projects-list > li").filter({ hasText: name });
const evidence = (page, name) => page.locator("#project-evidence-entries > li").filter({ hasText: name });

async function prepare(page, password) {
  await page.fill("#passphrase", password);
  await page.fill("#confirm", password);
  await page.click("#authenticate-button");
  await page.selectOption("#source-kind", "genericFolder");
  await page.setInputFiles("#transcripts", [
    file("garden.json", garden), file("school.json", greenhouse), file("excluded.json", [user(outside, 7)]),
  ]);
  await page.click("#import");
  await page.locator("#status").filter({ hasText: "Imported 8 interactions" }).waitFor();
  await page.click("#projects-tab");
  for (const [name, files] of [["Community beds", ["garden.json", "excluded.json"]], ["School garden", ["school.json"]]]) {
    await page.fill("#project-name", name);
    await page.fill("#project-description", "Volunteer activities in " + name);
    await page.click("#project-save");
    await project(page, name).getByText("Manage conversations").click();
    for (const filename of files) {
      const row = evidence(page, filename);
      await row.getByText("Include", { exact: true }).click();
      await row.getByText("Remove", { exact: true }).waitFor();
    }
  }
  const card = project(page, "Community beds");
  await card.locator(".build-brief").click();
  assert.match(await page.textContent(".brief-stats"), /First brief.*6 messages/);
  assert.match(await page.textContent("#brief-dialog"), /private cottage/);
  await page.click(".brief-close");

  // Remove a whole conversation, then append one message to an already included file.
  await card.getByText("Manage conversations").click();
  await evidence(page, "excluded.json").getByText("Remove", { exact: true }).click();
  await card.getByText("1 included conversation", { exact: true }).waitFor();
  await page.click("#dataset-tab");
  await page.setInputFiles("#transcripts", file("garden.json", [...garden, user(revised, 4)]));
  await page.click("#import");
  await page.locator("#status").filter({ hasText: /Imported 1 interaction\. 5 already/ }).waitFor();
  await page.click("#projects-tab");
  await card.locator(".build-brief").click();
  assert.match(await page.textContent(".brief-stats"), /5 reused.*1 new.*0 changed.*1 removed/);
  await page.click(".brief-close");
}

// Only use the visible source controls. The second occurrence has distinct punctuation.
async function verifyBrief(page, reader) {
  if (reader) {
    await page.selectOption("#brief-project", { label: "Community beds" });
    await page.click("#build-brief");
  } else await project(page, "Community beds").locator(".build-brief").click();
  assert.match(await page.textContent(".brief-stats"), /6 messages reused/);
  assert.doesNotMatch(await page.textContent("#brief-dialog"), /private cottage|school greenhouse/);
  const sources = new Map();
  for (const link of await page.locator("#brief-dialog .brief-source").all()) {
    const label = await link.textContent();
    await link.click();
    const mark = page.locator("#brief-dialog mark");
    const text = await mark.textContent();
    assert.ok([...garden, user(revised)].some(message => message.text.includes(text)));
    assert.equal(await page.textContent(".brief-file"), "garden.json");
    sources.set(label, text);
    if (text === practice) {
      assert.equal(await mark.evaluate(el => el.previousSibling.textContent.length), prefix.length);
      assert.equal(await page.locator("#brief-dialog img").count(), 0);
      await page.getByRole("button", { name: "Earlier" }).click();
      assert.equal(await mark.count(), 0);
      await page.getByRole("button", { name: "Jump to quote" }).click();
      assert.equal(await mark.textContent(), text);
    }
    await page.click(".brief-back");
    assert.equal(await mark.count(), 0);
  }
  assert.ok([...sources.values()].includes(practice));
  await page.click(".brief-timeline");
  const rows = page.locator(".brief-track .brief-item");
  assert.equal(await rows.count(), 2);
  assert.equal(await rows.nth(1).getAttribute("data-change"), "true");
  assert.equal(await rows.nth(1).locator(".brief-excerpt").textContent(), revised);
  assert.equal(await page.locator(".brief-undated").count(), 1);
  const duplicates = rows.first().locator(".brief-source");
  assert.deepEqual((await duplicates.allTextContents()).map(label => sources.get(label)), [first, repeat]);
  await verifyNarrative(page, sources);
  await page.click(".brief-close");
  assert.equal(await page.textContent("#brief-dialog"), "");
}

async function verifyNarrative(page, sources) {
  await page.click(".brief-narrative");
  assert.ok(await page.isDisabled(".brief-generate"));
  const invalid = { name: "extensionless", mimeType: "application/octet-stream", buffer: Buffer.from("GGUF") };
  await page.setInputFiles(".brief-model", invalid);
  await page.click(".brief-generate");
  await page.locator(".brief-model-status[data-error]").waitFor();
  assert.equal(await page.locator(".brief-paragraph").count(), 0);
  // Cancel during the first asynchronous file read, even with a four-byte fixture.
  await page.setInputFiles(".brief-model", invalid);
  await page.evaluate(() => {
    document.querySelector(".brief-generate").click();
    document.querySelector(".brief-cancel").click();
  });
  assert.match(await page.textContent(".brief-model-status"), /canceled/i);
  if (!model) return;
  await page.setInputFiles(".brief-model", model);
  await page.click(".brief-generate");
  await page.locator(".brief-paragraph, .brief-model-status[data-error]").first().waitFor({ timeout: 600000 });
  const paragraphs = await page.locator(".brief-paragraph").count();
  assert.ok(paragraphs > 0, await page.textContent(".brief-model-status"));
  assert.equal(await page.locator(".brief-paragraph + .brief-references:has(.brief-source)").count(), paragraphs);
  for (const link of await page.locator(".brief-output .brief-source").all()) {
    const expected = sources.get(await link.textContent());
    await link.click();
    assert.equal(await page.textContent("#brief-dialog mark"), expected);
    await page.click(".brief-back");
  }
  await page.click(".brief-activity");
  const inspector = page.locator("#model-activity-dialog");
  assert.match(await inspector.locator(".ma-info").textContent(), /Completed/);
  assert.match(await inspector.locator(".ma-prompt").first().textContent(), /<\|im_start\|>system/);
  await inspector.locator(".ma-close").click();
  await page.click(".brief-unload");
  assert.equal(await page.textContent(".brief-output"), "");
}

async function verifyDiscovery(page) {
  await page.click("#discover-projects");
  const boxes = page.locator(".discovery-project");
  assert.equal(await boxes.count(), 2);
  await boxes.last().uncheck();
  assert.ok(await page.isDisabled(".discovery-run"));
  await boxes.last().check();
  assert.equal(await page.locator(".discovery-topic").count(), 0);
  await page.click(".discovery-run");
  await page.locator(".discovery-shared").waitFor();
  const counts = await page.textContent(".brief-stats");
  assert.match(counts, /\b2 projects\b/);
  assert.match(counts, /\b2 conversations\b/);
  assert.match(await page.textContent("#brief-dialog"), /soil moisture/);
  assert.doesNotMatch(await page.textContent("#brief-dialog"), /private cottage/);
  await page.click(".discovery-expertise");
  assert.doesNotMatch(await page.textContent("#brief-dialog"), /soil moisture/);
  await page.locator(".discovery-summary").filter({ hasText: "drip irrigation" }).click();
  for (const text of [practice, second]) {
    const row = page.locator(".discovery-example").filter({ hasText: text });
    await row.locator(".brief-source").click();
    assert.equal(await page.textContent("#brief-dialog mark"), text);
    if (text === practice) await page.click(".brief-back");
  }
}

async function lock(page) {
  // Invoke the vault lock while a source is open inside a modal.
  await page.dispatchEvent("#lock", "click");
  assert.equal(await page.textContent("#brief-dialog"), "");
  assert.equal(await page.locator("#brief-dialog mark, .brief-source, .brief-paragraph").count(), 0);
  assert.ok(await page.isHidden("#lock"));
}

async function inspectClassification(page, reader) {
  if (!model) return;
  await page.click("#model-activity");
  const dialog = page.locator("#model-activity-dialog");
  await dialog.getByText("No Qwen calls yet", {exact:true}).waitFor();
  await dialog.locator(".ma-setup").click();
  const picker = reader ? "#reader-model" : "#classification-model";
  if (!reader) {
    assert.equal(await page.inputValue("#classification-engine"), "qwen");
  }
  await page.setInputFiles(picker, model);
  await page.click(reader ? "#reader-one" : "#classify-one");
  await page.click("#model-activity");
  await dialog.locator(".ma-prompt").waitFor({timeout:90000});
  const prompt = await dialog.locator(".ma-prompt").textContent();
  assert.match(prompt, /<\|im_start\|>system[\s\S]*Message: [\s\S]*<\|im_start\|>assistant/);
  assert.ok(!prompt.includes("Community beds"));
  await dialog.locator(".ma-info").filter({hasText:/Completed|Failed|Rejected/}).waitFor({timeout:90000});
  assert.match(await dialog.locator(".ma-info").textContent(), /Completed/);
  assert.match(await dialog.locator(".ma-response").textContent(), /\p{L}/u);
  assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  await dialog.locator(".ma-close").click();
  if (!reader) {
    await page.locator("#inference-log-entries li").filter({hasText:/Qwen/}).first().waitFor();
    assert.match(await page.textContent("#inference-state"), /8 of 9 messages remaining/);
    await page.click("#projects-tab");
  } else {
    assert.match(await page.textContent("#message-meta"), /Qwen \(session\)/);
  }
  console.log("PASS", reader ? "saved HTML reader" : "workspace", "local Qwen prompt and response");
}

async function verify(browser, filename, edition, folder) {
  const context = await browser.newContext({ offline: true, acceptDownloads: true, locale: "en-US" });
  const errors = [];
  context.on("request", request => {
    if (!/^(file|blob):/.test(request.url())) errors.push("Unexpected request " + request.url());
  });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  // Exercise the app's download path without a native save dialog.
  await page.addInitScript(() => Object.defineProperty(window, "showSaveFilePicker", { value: undefined }));
  const password = randomUUID();
  const saved = path.join(folder, edition + ".html");
  try {
    await page.goto(pathToFileURL(path.resolve(filename)).href);
    assert.equal(await page.title(), edition === "portable" ? "bymyself.ai portable" : "bymyself.ai");
    await prepare(page, password);
    await inspectClassification(page, false);
    await verifyBrief(page, false);
    const download = page.waitForEvent("download");
    await page.click("#save");
    await (await download).saveAs(saved);
    const html = await fs.readFile(saved, "utf8");
    assert.match(html, /<template id="vault-payload">\{[^<]+"box":/);
    for (const secret of [password, practice, revised, outside, "Community beds"]) assert.ok(!html.includes(secret));
    await verifyDiscovery(page);
    await lock(page);

    await page.setViewportSize({ width: 375, height: 740 });
    await page.goto(pathToFileURL(saved).href);
    await page.fill("#passphrase", "wrong test password");
    await page.click("#unlock-button");
    await page.locator("#unlock-status").filter({ hasText: /incorrect/ }).waitFor();
    await page.fill("#passphrase", password);
    await page.click("#unlock-button");
    await inspectClassification(page, true);
    await verifyBrief(page, true);
    await verifyDiscovery(page);
    await lock(page);
    assert.equal(await page.locator("#model-activity-dialog").count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS", edition, "and encrypted reader, offline. Real narrative model", model ? "verified." : "skipped.");
  } finally {
    await context.close();
  }
}

async function main() {
  if (process.argv.length !== 4) throw new Error("Usage: node portable/verify-projects.cjs PORTABLE_HTML DESKTOP_RENDERER_HTML");
  const browser = await chromium.launch({ executablePath: process.env.BYMYSELF_TEST_CHROMIUM });
  const folder = await fs.mkdtemp(path.join(tmpdir(), "bymyself-projects-"));
  try {
    await verify(browser, process.argv[2], "portable", folder);
    await verify(browser, process.argv[3], "desktop", folder);
  } finally {
    await browser.close();
    await fs.rm(folder, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
