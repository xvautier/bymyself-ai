"use strict";

// Run with an installed Playwright and optional BYMYSELF_TEST_CHROMIUM path.
// A disposable offline browser loads files from the site directory only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const site = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, "..", "site");
const current = "0.9.0";
const screens = process.env.BYMYSELF_SITE_SCREENSHOTS;
const modelDigest = "183715c435899236895da3869489cc30ac241476b4971a20285b1a462818a5b4";
async function screenshot(page, name, selector) {
  if (!screens) return;
  const target = selector ? page.locator(selector) : page;
  await target.screenshot({path:path.join(screens, name + ".png"),animations:"disabled"});
}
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
  assert.ok(await page.locator(".package p code").evaluateAll(nodes=>nodes.every(el=>getComputedStyle(el).display==="inline")));
  assert.equal(await page.locator("#primary").innerText(), "Download " + review.review.version + " beta");
  assert.match(await page.locator(".actions a[href='#project-briefs']").innerText(), /demo/i);
  assert.equal(await page.locator("#packages .package").count(), available.length);
  assert.equal(await page.locator("a[href*='/releases/download/']").count(), available.length + Number(review.review.version === current));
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
  if (review.review.version === current) {
    assert.doesNotMatch(await page.locator("main").innerText(), /in development|0\.8\.1|preview/i);
    const server = page.locator("#download-server-0\\.2\\.0");
    assert.equal(await server.getAttribute("data-commit"), review.review.toRevision.split("/").at(-1));
    assert.equal(await server.locator(".download").getAttribute("href"),
      review.review.repository + "/releases/download/server-v0.2.0/bymyself-server.pyz");
    assert.match(await server.locator("details code").textContent(), /^[0-9a-f]{64}$/u);
  }
  for (const name of ["windows","macos","linux","all"]) {
    await page.locator('#platforms [value="'+name+'"]').click();
    const cards = await page.locator("#packages .package:visible").evaluateAll(rows=>rows.map(row=>row.dataset.platform));
    const expected = name === "all" ? available : available.filter(key=>[name,"portable"].includes(key));
    assert.deepEqual(cards.sort(), expected.sort());
    assert.equal(await page.locator("#platforms [aria-pressed=true]").count(), 1);
  }
  await page.locator(".upgrade summary").click();
  await layout(page);
  await page.locator(".upgrade summary").click();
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
  const model = page.locator("#qwen-download");
  assert.equal(await model.getAttribute("href"), "https://registry.ollama.ai/v2/library/qwen2.5/blobs/sha256:" + modelDigest);
  assert.ok(!await model.isVisible());
  await page.locator(".model-download summary").click();
  assert.ok(await model.isVisible());
  await page.locator(".model-digest summary").click();
  await page.locator(".model-digest .copy").click();
  assert.deepEqual(await page.evaluate(() => window.testCopies.splice(0)),[modelDigest]);
  await layout(page);
  await screenshot(page, "model", ".model-download");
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
  await click("source-return");
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.source),"1");
  await click("changes");
  assert.ok(!await page.locator("[data-before-review]").isVisible());
  assert.equal(await $("changes").getAttribute("aria-pressed"),"true");
  await click("changes");
  assert.ok(await page.locator("[data-before-review]").isVisible());
  await source(2);
  await click("review-note");
  assert.match(await $("evidence").innerText(), /outside project/i);
  assert.equal(await $("scope").innerText(), "2 sources included");
  await click("exclude-qa");
  await $("home-tab").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await $("ask-tab").getAttribute("aria-selected"), "true");
  await page.getByRole("button",{name:"What was the previous plan?"}).click();
  assert.match(await $("conversation").innerText(), /Friday/);
  await source(1);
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
  await $("approval").check();
  await page.locator("input[value=risk]").check();
  assert.ok(!await $("approval").isChecked() && await $("copy-handoff").isDisabled());
  await page.locator("input[value=next]").check();
  assert.match(await $("draft-text").innerText(), /both phones/);
  assert.match(await $("draft-text").innerText(), /main risks/);
  await page.locator("#handoff-sources summary").click();
  const chosen = await $("source-list").innerText();
  for (const text of [passages[1],passages[2],"Check both phones before announcing the release."]) assert.ok(chosen.includes(text));
  assert.ok(!chosen.includes(passages[0]) && !chosen.includes(passages[3]));
  assert.match(await $("draft-count").innerText(), /4 details/);
  if (await $("show-draft").isVisible()) {
    await click("show-draft");
    assert.equal(await page.evaluate(()=>document.activeElement.id),"draft-text");
    await click("show-selection");
    assert.equal(await page.evaluate(()=>document.activeElement.value),"plan");
  }
  await layout(page);
  if (page.viewportSize().width===1440 || page.viewportSize().width===320)
    await screenshot(page,"handoff-"+page.viewportSize().width,".sample");
  await page.locator("#handoff-sources summary").click();
  await $("approval").check();
  await $("draft-text").evaluate(el=>{ el.textContent += " Changed during review."; });
  await click("copy-handoff");
  assert.ok(await $("copy-handoff").isDisabled() && !await $("approval").isChecked());
  assert.doesNotMatch(await $("draft-text").innerText(),/Changed during review/);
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
  assert.ok(await page.locator('input[name="include"][value="plan"]').isChecked());
  assert.ok(await page.locator('input[name="request"][value="plan"]').isChecked());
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
        await page.evaluate(()=>window.scrollTo(0,0));
        if (width===1440 || width===390 || width===320) {
          await screenshot(page,"hero-"+width);
          await screenshot(page,"orchard-"+width,".sample");
          await screenshot(page,"downloads-"+width,".downloads");
          await screenshot(page,"start-"+width,".process");
          await screenshot(page,"server-"+width,".server");
        }
        await exercise(page);
      }
    }
    await page.locator("#platforms [value=windows]").click();
    await page.goto(home+"#download-source-"+review.review.version);
    await page.locator("#packages [data-platform=source]").waitFor();
    await page.goto(home+"#handoff");
    await page.locator("#handoff:visible").waitFor();
    await page.locator("#approval").check();
    await page.evaluate(()=>{ navigator.clipboard.writeText=async()=>{throw new Error("Denied");}; });
    await page.locator("#copy-handoff").click();
    assert.match(await page.locator("#copy-result").innerText(), /Copy command/);
    assert.equal(await page.evaluate(()=>getSelection().toString()), await page.locator("#draft-text").textContent());
    assert.deepEqual(errors, []);
    console.log("PASS offline Orchard demo, changes, citations, follow-ups, exact reviewed handoff, model setup, editions, support and responsive layout");
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
