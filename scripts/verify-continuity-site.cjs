"use strict";

// Run with an installed Playwright and optional BYMYSELF_TEST_CHROMIUM path.
// A disposable offline browser loads files from the site directory only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const site = path.resolve(__dirname, "..", "site");
const home = pathToFileURL(path.join(site, "index.html")).href;
const review = JSON.parse(fs.readFileSync(path.join(site, "releases.json"), "utf8"));
const allowed = new Set(["icon.png", "styles.css", "app.js", "index.html", "trust.html"]
  .map(file => pathToFileURL(path.join(site, file)).href));
const passages = [
  "We decided to ship the mobile app on Friday.",
  "We moved the mobile release to Monday because offline sync failed on older phones.",
  "Offline sync passed on the new phone. The older phone still needs a second test.",
  "Who will retest offline sync on the older phone?"
];

async function layout(page) {
  const { width, clipped, wrapped } = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const clipped = [...document.querySelectorAll("body *")].filter(el => {
      if (!el.getClientRects().length || el.closest("svg,.sr,.skip")) return false;
      const { left, right } = el.getBoundingClientRect();
      return left < -1 || right > width + 1 || el.clientWidth && el.scrollWidth > el.clientWidth + 2;
    }).map(el => el.id || el.className || el.tagName);
    const logo = document.querySelector(".bar .brand").getBoundingClientRect();
    const cta = document.querySelector(".bar .button").getBoundingClientRect();
    return { width, clipped, wrapped: cta.top > logo.bottom };
  });
  assert.deepEqual(clipped, [], "Clipping at " + width + "px: " + clipped.join(", "));
  assert.equal(wrapped, false, "Download wrapped below the logo at " + width + "px");
}

async function checkLinks(page) {
  const found = await page.evaluate(() => {
    const ids = [...document.querySelectorAll("[id]")].map(el => el.id);
    const missing = [];
    for (const el of document.querySelectorAll("a, [aria-controls], [aria-labelledby], use")) {
      const href = el.getAttribute("href");
      const target = href?.startsWith("#") ? href.slice(1) : el.getAttribute("aria-controls") || el.getAttribute("aria-labelledby");
      if (target && !ids.includes(target)) missing.push(target);
    }
    return { duplicates:ids.filter((id, i) => ids.indexOf(id) !== i), missing };
  });
  assert.deepEqual(found, {duplicates:[], missing:[]});
}

async function checkRelease(page) {
  const entries = {...review.platforms, portable:review.portable, source:review.source};
  const available = Object.keys(entries).filter(key => entries[key].status === "available");
  assert.equal(await page.locator("#primary").innerText(), "Download " + review.review.version + " beta");
  assert.match(await page.locator(".actions a[href='#project-briefs']").innerText(), /preview/i);
  assert.equal(await page.locator(".package").count(), available.length);
  assert.equal(await page.locator("a[href*='/releases/download/']").count(), available.length);
  assert.equal(await page.locator("#notes").getAttribute("href"), review.review.releaseNotes);
  for (const platform of available) {
    const item = entries[platform];
    const row = page.locator(".package[data-platform=" + platform + "]");
    assert.equal(await row.getAttribute("id"), "download-" + platform + "-" + item.version);
    assert.equal(await row.locator("a").getAttribute("href"), item.url);
    assert.equal(await row.locator("details code").textContent(), item.sha256);
    await row.locator("summary").click();
    await row.getByRole("button", {name:"Copy checksum"}).click();
    assert.deepEqual(await page.evaluate(() => window.testCopies.splice(0)), [item.sha256]);
    await row.locator("summary").click();
  }
  assert.match(await page.locator("#downloads").innerText(), /in development/);
}

async function checkSupport(page) {
  await page.getByRole("link", {name:"Get help"}).click();
  await page.waitForURL("**/trust.html#support");
  await page.locator("#support").waitFor({state:"visible"});
  const repo = review.review.repository;
  assert.equal(await page.locator(".gh").getAttribute("href"), repo + "/tree/v" + review.review.version);
  for (const path of ["issues", "discussions", "security/advisories/new"]) {
    assert.equal(await page.locator('a[href="' + repo + '/' + path + '"]').count(), 1);
  }
  assert.match(await page.locator("main").innerText(), /passphrases, credentials/);
  await page.getByRole("link", {name:"Choose a download"}).click();
  await page.waitForURL(home + "#downloads");
}

async function exercise(page) {
  const $ = id => page.locator("#" + id);
  const click = id => $(id).click();
  const source = async id => {
    await page.getByRole("button", {name:"Source " + id, exact:true}).click();
    assert.equal(await page.locator("#passages mark:visible").innerText(), passages[id - 1]);
    assert.equal(await page.locator(".cite[aria-pressed=true]:visible").count(), 1);
  };
  await source(1);
  await source(2);
  await click("review-note");
  assert.match(await $("evidence").innerText(), /outside project/i);
  assert.equal(await $("scope").innerText(), "2 sources included");
  await click("exclude-qa");
  await $("home-tab").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await $("ask-tab").getAttribute("aria-selected"), "true");
  await page.getByRole("button",{name:"Did sync pass?"}).click();
  assert.match(await $("conversation").innerText(), /no later test result/);
  await click("ask-review");
  await layout(page);
  await click("include-qa");
  assert.equal(await $("scope").innerText(), "3 sources included");
  assert.match(await $("conversation").innerText(), /Yes on the new phone/);
  await source(3);
  await page.getByRole("button", {name:"Who will retest it?"}).click();
  assert.match(await $("conversation").innerText(), /assignment open/);
  await source(4);
  await click("previous-question");
  assert.match(await $("conversation").innerText(), /Yes on the new phone/);
  await page.getByRole("button", {name:"Did we ship?"}).click();
  assert.match(await $("conversation").innerText(), /no release confirmation/);
  await layout(page);
  await page.getByRole("button",{ name:"Review a handoff" }).click();
  const checks = page.locator(".selection input");
  const results = page.locator('input[value="tests"]');
  assert.ok(await $("copy-handoff").isDisabled());
  assert.doesNotMatch(await $("draft-text").innerText(), /passed/);
  await $("approval").check();
  assert.ok(await $("copy-handoff").isEnabled());
  await results.check();
  assert.equal(await $("approval").isChecked(), false);
  assert.ok(await $("copy-handoff").isDisabled());
  assert.match(await $("draft-text").innerText(), /passed/);
  assert.deepEqual(await page.evaluate(() => window.testCopies), []);
  await $("approval").check();
  const approved = await $("draft-text").innerText();
  await click("copy-handoff");
  assert.deepEqual(await page.evaluate(() => window.testCopies), [approved]);
  assert.ok(await $("copy-handoff").isDisabled());
  await layout(page);
  await $("approval").check();
  await click("home-tab");
  await click("review-note"); // Remove note
  await click("handoff-tab");
  assert.ok(await $("copy-handoff").isDisabled());
  assert.ok(await results.isDisabled());
  assert.ok(!await results.isChecked());
  assert.doesNotMatch(await $("draft-text").innerText(), /passed/);
  for (const box of await checks.all()) if (await box.isEnabled()) await box.uncheck();
  assert.ok(await $("approval").isDisabled());
  assert.ok(await $("copy-handoff").isDisabled());
  await click("restart");
  assert.ok(await $("project-home").isVisible());
  assert.ok(await page.locator('input[value="plan"]').isChecked());
  await $("home-tab").focus();
  await page.keyboard.press("End");
  assert.equal(await $("handoff-tab").getAttribute("aria-selected"), "true");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await $("ask-tab").getAttribute("aria-selected"), "true");
  await page.keyboard.press("Home");
  assert.equal(await $("home-tab").getAttribute("aria-selected"), "true");
  await page.getByRole("link",{name:"Read the privacy guide"}).click();
  await page.waitForURL("**/trust.html");
  await checkLinks(page);
  await layout(page);
  await page.getByRole("link",{name:"Try the fictional example"}).click();
  await page.waitForURL(home + "#project-briefs");
}

async function main() {
  const browser = await chromium.launch({executablePath:process.env.BYMYSELF_TEST_CHROMIUM});
  try {
    const context = await browser.newContext({offline:true, reducedMotion:"reduce", serviceWorkers:"block"});
    const errors = [];
    await context.addInitScript(() => {
      window.testCopies = [];
      Object.defineProperty(navigator,"clipboard",{ value:{ writeText: async value => { window.testCopies.push(value); } } });
    });
    context.on("request", request => {
      if (!allowed.has(request.url().split("#")[0])) errors.push("Unexpected resource " + request.url());
    });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(4000);
    await page.goto(home);
    await checkLinks(page);
    await checkRelease(page);
    await checkSupport(page);
    for (const width of [1440,1024,981,801,800,768,560,390,320]) {
      await page.setViewportSize({width,height:810});
      await layout(page);
      if (width === 1440 || width === 390 || width === 320 || width === 801) {
        await exercise(page);
      }
    }
    assert.deepEqual(errors, []);
    console.log("PASS offline Orchard demo, scope, citations, follow-ups, handoff review, release hashes, keyboard and responsive layout");
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
