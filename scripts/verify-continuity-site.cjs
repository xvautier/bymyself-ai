"use strict";

// Run with an installed Playwright and optional BYMYSELF_TEST_CHROMIUM path.
// A disposable offline browser loads files from the site directory only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const site = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, "..", "site");
const servers = {"0.9.0":"0.2.0","0.10.0":"0.3.0"};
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
  const serverVersion=servers[review.review.version];
  assert.ok(serverVersion, "Unsupported version");
  const available = Object.keys(entries).filter(key => entries[key].status === "available");
  assert.ok(await page.locator(".package p code").evaluateAll(nodes=>nodes.every(el=>getComputedStyle(el).display==="inline")));
  assert.equal(await page.locator("#primary").innerText(), "Download " + review.review.version + " beta");
  assert.match(await page.locator(".actions a[href='#project-briefs']").innerText(), /demo/i);
  assert.equal(await page.locator("#packages .package").count(), available.length);
  assert.equal(await page.locator("a[href*='/releases/download/']").count(), available.length + 1);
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
  if (serverVersion) {
    assert.doesNotMatch(await page.locator("main").innerText(), /in development|0\.8\.1|preview/i);
    const server = page.locator('[id="download-server-'+serverVersion+'"]');
    assert.equal(await server.getAttribute("data-commit"), review.review.toRevision.split("/").at(-1));
    assert.equal(await server.locator(".download").getAttribute("href"),
      review.review.repository + "/releases/download/server-v"+serverVersion+"/bymyself-server.pyz");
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

// Follow the public labels a user with existing chats sees. The app’s
// downloadable file and the saved reader have different save controls.
async function checkGuide(page) {
  const current = page.locator(".journey:visible");
  const task = id => page.locator('.journey-nav a[href="#' + id + '"]');
  const edition = page.locator("#guide-edition");
  const anchor = async id => {
    await page.waitForURL(home + "#" + id);
    await page.locator("#" + id + ":visible").waitFor();
    assert.equal(await current.count(),1);
    assert.equal(await task(id).getAttribute("aria-current"),"step");
    assert.equal(await current.locator(".steps li").count(),3);
    const nav = await task(id).boundingBox();
    assert.ok(nav.y>=0 && nav.y+nav.height<=page.viewportSize().height, "Guide switch is outside viewport");
    await layout(page);
  };

  await page.locator(".returning").click();
  await anchor("find-related");
  for (const key of ["portable","linux","mac"]) {
    const mac = key==="mac";
    await edition.selectOption(key);
    await task("first-project").click();
    await anchor("first-project");
    const steps = await current.innerText();
    assert.match(steps,/All conversations/);
    assert.match(steps,/New project from chat/);
    assert.match(steps,/Start project from results/);
    assert.match(steps,/Add to project/);
    assert.equal(steps.includes("Check saved copy"), !mac);
    assert.match(steps,/whole conversation/);
    assert.equal(steps.includes("Save encrypted vault"), !mac);
    await page.locator("#search-tips summary").click();
    assert.equal(await page.locator(".search-examples code:visible").count(),3);
    assert.match(await page.locator("#record-guide").innerText(),/Hide review histories/);
    assert.match(await page.locator("#record-examples").innerText(),/role:user history:hide/);
    await layout(page);
    await page.locator("#search-tips summary").click();
    if ((key==="portable" && page.viewportSize().width===390) || (mac && page.viewportSize().width===1440))
      await screenshot(page,"imported-"+key+"-"+page.viewportSize().width,".process");
    await task("find-related").click();
    await anchor("find-related");
    const matchSteps=await current.innerText();
    assert.match(matchSteps,/Find related chats/);
    assert.match(matchSteps,/whole conversation/);
    assert.match(matchSteps,mac?/Scan with Qwen/:/Scan conversations/);
    assert.match(matchSteps,mac?/Save review/:/Apply choices/);
    const mode=name=>page.locator('input[name=example-mode][value="'+name+'"]');
    await mode("assisted").check();
    assert.match(await page.locator("#mode-results").innerText(),/you decide/);
    await mode("assisted").press("ArrowRight");
    assert.ok(await mode("automatic").isChecked());
    assert.match(await page.locator("#mode-results").innerText(),/multiple records/);
    assert.equal(await page.locator("#mode-results p:visible").count(),1);
    await layout(page);
    await mode("manual").check();
    assert.match(await page.locator("#mode-results").innerText(),/without calling a model/);
    await mode("assisted").check();
    await page.locator("#match-settings summary").click();
    assert.match(await current.innerText(),/Check chats without a keyword match too/);
    await layout(page);
    if (mac && [1440,320].includes(page.viewportSize().width))
      await screenshot(page,"project-matching-"+page.viewportSize().width,".process");
    await page.locator("#match-settings summary").click();
    await task("resume-work").focus();
    await page.keyboard.press("Enter");
    await anchor("resume-work");
    await page.locator("#bookmark-guide summary").click();
    assert.match(await page.locator("#bookmark-guide").innerText(),/Return to a passage/);
    await layout(page);
    await page.locator("#bookmark-guide summary").click();
    const resume = await current.innerText();
    assert.match(resume,mac?/Save checkpoint/:/Save your place/);
    assert.equal(resume.includes("Open a saved vault"), !mac);
    assert.equal(resume.includes("BYMYSELF.ai.html"), key==="portable");
    assert.ok(!resume.includes("undefined"));
    await task("prepare-handoff").click();
    await anchor("prepare-handoff");
    assert.match(await current.innerText(),mac?/Preview handoff/:/Mask details/);
    assert.match(await current.innerText(),mac?/Copy handoff/:/Copy reviewed text/);
    await task("model-activity").click();
    await anchor("model-activity");
    assert.match(await current.innerText(),mac?/Try one/:/Classify one/);
    await task("new-vault").click();
    await anchor("new-vault");
    const start = await current.innerText();
    assert.match(start,mac?/Review Local Sources/:key==="linux"?/Import selected sources/:/Import files/);
    assert.equal(start.includes("Import selected sources"),key==="linux");
    const guide = page.locator("#save-guide");
    const href = await guide.getAttribute("href");
    assert.ok(href.startsWith("data:text/plain;charset=utf-8,"));
    if (page.viewportSize().width===1440) {
      const downloadEvent = page.waitForEvent("download");
      await guide.click();
      const download = await downloadEvent;
      assert.equal(download.suggestedFilename(), "bymyself-guide-"+key+".txt");
      const contents = [];
      for await (const chunk of await download.createReadStream()) contents.push(chunk);
      await download.delete();
      const body = Buffer.concat(contents).toString("utf8");
      assert.equal(body,decodeURIComponent(href.slice(href.indexOf(",")+1)));
      assert.ok(body.includes(review.review.version));
      assert.match(body,/Find related chats/);
      assert.match(body,/Open a saved vault/);
      assert.match(body,/Model Activity/);
      assert.match(body,/Comparing repeated labels/);
      assert.doesNotMatch(body,/local preview|local build|Ask & verify|23 & 24/);
      for(const phrase of ["Assisted","Automatic","Manual","multiple records","Check chats without a keyword match too",
        "Start project from results","New project from chat","Return to a passage","role:user history:hide","history:only",
        "Classification → Current topics","Edit topics"]) assert.ok(body.includes(phrase),phrase);
      assert.equal(body.includes("Use less CPU"),mac);
      assert.equal(body.includes("Scan with Qwen"),mac);
      assert.equal(body.includes("Apply choices"),!mac);
      assert.match(body,mac?/Copy handoff/:/Copy reviewed text/);
      assert.ok(body.includes(modelDigest));
      assert.ok(!body.includes("Qwen2.5-1.5B-Instruct-Q4_K_M.ggufSHA"));
      assert.equal((body.match(/^1\. /gm)||[]).length,6);
      assert.equal(body.includes("Review Local Sources"), mac);
      assert.equal(body.includes("Import selected sources"), key==="linux");
      assert.equal(body.includes("BYMYSELF.ai.html"), key==="portable");
      assert.doesNotMatch(body,/undefined|\[object Object\]|<script|https?:\/\//);
    }
  }
  await page.locator("#saved-reader summary").click();
  await layout(page);
  assert.match(await page.locator("#saved-reader p").innerText(), /changes clear on lock/);
  await page.locator("#saved-reader summary").click();
  await page.locator("#platforms [value=windows]").click();
  await page.locator("#edition-guide").click();
  await anchor("new-vault");
  assert.equal(await edition.inputValue(),"portable");
  await edition.selectOption("mac");
  await page.locator("#edition-guide").click();
  await anchor("new-vault");
  assert.equal(await edition.inputValue(),"portable");
  await page.locator("#platforms [value=all]").click();
  await page.locator("#new-vault .journey-tip a").click();
  await anchor("resume-work");
  await page.goBack();
  await anchor("new-vault");
  await page.goto(home+"#first-project");
  await anchor("first-project");
  await checkTrace(page);
  await page.goBack();
  await anchor("first-project");
  await page.locator('.journey-tip a[href="#suggestion"]').click();
  await page.locator("#review-actions:visible").waitFor();
  assert.match(await page.locator("#evidence").innerText(), /outside project/i);
  assert.match(await page.locator("#scope").innerText(), /2 sources included/);
  await page.locator("#exclude-qa").click();
  await page.locator("#restart").click();
  await page.goto(home+"#model-activity");
  await anchor("model-activity");
  await page.goto(home);
}

async function checkCopies(page) {
  const edition=page.locator("#guide-edition");
  const section=page.locator("#get-started");
  const guide=page.locator("#save-guide");
  const current=page.locator(".journey:visible");
  const textFile=async name=>{
    const ready=page.waitForEvent("download");
    await guide.press("Enter");
    const download=await ready;
    assert.equal(download.suggestedFilename(),"bymyself-guide-"+name+".txt");
    const chunks=[];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    await download.delete();
    return Buffer.concat(chunks).toString("utf8");
  };
  await page.goto(home+"#first-project");
  await page.locator("#first-project:visible").waitFor();
  assert.deepEqual(await edition.locator("option").evaluateAll(nodes=>nodes.map(n=>n.value)),["mac","portable","linux","read-only"]);
  assert.ok((await page.locator("#guide-copy").innerText()).includes(review.review.version));
  assert.equal(await page.locator(".journey-nav a").count(),6);
  if(page.viewportSize().width<=560) {
    const rows=await page.locator(".journey-nav a").evaluateAll(nodes=>new Set(nodes.map(n=>Math.round(n.getBoundingClientRect().top))).size);
    assert.equal(rows,3,"Keep the six tasks in three rows on phones.");
  }
  await edition.focus();
  await edition.selectOption("read-only");
  await page.waitForURL(home+"#read-only");
  await page.locator("#read-only:visible").waitFor();
  assert.equal(await current.count(),1);
  assert.equal(await page.locator(".journey-nav:visible,#saved-reader:visible").count(),0);
  assert.equal(await page.locator("#read-only .steps li").count(),3);
  assert.match(await current.innerText(),/Ask & verify/);
  assert.match(await current.innerText(),/Overview → Current topics/);
  assert.match(await current.innerText(),/role:user history:hide/);
  assert.match(await current.innerText(),/Lock Vault/);
  assert.doesNotMatch(await current.innerText(),/Save encrypted vault|Add to project|Review handoff|Install model|Refresh sources/);
  await layout(page);
  if ([320,1440].includes(page.viewportSize().width)) {
    await screenshot(page,"review-guide-"+page.viewportSize().width,".process");
    const body=await textFile("read-only");
    assert.match(body,/Unlock read-only/);
    assert.match(body,/Ask & verify/);
    assert.match(body,/role:user history:hide/);
    assert.match(body,/Overview → Current topics/);
    assert.match(body,/Build 25/);
    assert.match(body,/Project matches/);
    assert.match(body,/Qwen/);
    assert.match(body,/Nothing is saved/);
    assert.match(body,/Try a fictional review/);
    assert.match(body,/timestamp belongs to the review/);
    assert.match(body,/Lock Vault/);
    assert.doesNotMatch(body,/Add to project|Install model|Save encrypted vault|Try one|Copy handoff|Review handoff|Privacy|undefined|https?:\/\//);
  }
  await page.locator("#read-only a.how-in-app").press("Enter");
  await page.locator("#trace-plan[open]").waitFor();
  await page.goBack();
  await page.waitForURL(home+"#read-only");
  await page.locator("#read-only:visible").waitFor();
  assert.equal(await edition.inputValue(),"read-only");
  await edition.focus();
  await edition.selectOption("portable");
  await page.waitForURL(home+"#first-project");
  assert.ok(await edition.evaluate(node=>document.activeElement===node));
  assert.match(await current.innerText(),/Add to project/);
  assert.match(await current.innerText(),/New project from chat/);
  await edition.selectOption("mac");
  await page.locator("#search-tips summary").click();
  await page.locator('#search-tips a[href="#read-only"]').press("Enter");
  await page.waitForURL(home+"#read-only");
  await page.locator("#read-only:visible").waitFor();
  await page.reload();
  await page.locator(".guide-ready").waitFor();
  assert.equal(await edition.inputValue(),"read-only");
  assert.equal(await current.getAttribute("id"),"read-only");
  await page.locator("#platforms [value=windows]").click();
  await page.locator("#edition-guide").click();
  await page.waitForURL(home+"#new-vault");
  assert.equal(await edition.inputValue(),"portable");
  assert.equal(await guide.getAttribute("download"),"bymyself-guide-portable.txt");
  await page.locator("#platforms [value=all]").click();
  await page.goto(home);
}

// A review can have the same role as the original author. Practice filtering
// the dataset without admitting a third source into the project or the draft.
async function checkTrace(page) {
  const role = page.locator("#trace-role");
  const type = page.locator("#trace-record");
  const hits = page.locator("#trace-hits li:visible");
  const citation = page.locator("#passages mark:visible");
  const link = page.locator('.journey-tip a[href="#trace-plan"]');
  await link.press("Enter");
  await page.waitForURL(home+"#trace-plan");
  await page.locator("#trace-plan[open]").waitFor();
  assert.ok(await page.locator("#trace-plan summary:focus").count());
  assert.equal(await hits.count(),3);
  assert.deepEqual(await page.locator("#trace-hits mark").allTextContents(),["Friday","Friday","Friday"]);
  assert.equal(await hits.last().locator("p").innerText(),passages[0]);
  assert.ok((await hits.first().innerText()).includes(passages[0]));
  await page.keyboard.press("Tab");
  assert.ok(await role.evaluate(el=>el===document.activeElement));
  await page.keyboard.press("u");
  assert.equal(await role.inputValue(),"user");
  assert.equal(await hits.count(),2);
  assert.match(await hits.first().innerText(),/review history/);
  await page.keyboard.press("Tab");
  assert.ok(await type.evaluate(el=>el===document.activeElement));
  await page.keyboard.press("h");
  assert.equal(await hits.count(),1);
  assert.equal(await hits.first().locator("p").innerText(),passages[0]);
  assert.equal(await page.locator("#trace-query").innerText(),"role:user history:hide “Friday”");
  await layout(page);
  if ([320,1440].includes(page.viewportSize().width))
    await screenshot(page,"original-"+page.viewportSize().width,"#trace-plan");
  await page.locator("#changes").click();
  for (const id of [1,2]) {
    const button = page.locator('[data-original="'+id+'"]');
    await button.press("Enter");
    assert.equal(await citation.innerText(),passages[id-1]);
    assert.equal(await page.locator("#evidence:focus").count(),1);
    assert.equal(await page.locator("#scope").innerText(),"2 sources included");
    assert.match(await page.locator("#source-return").innerText(),/Back to the search/);
    if (id === 2) await page.locator("#trace-plan summary").press("Enter");
    await page.locator("#source-return").press("Enter");
    assert.ok(await button.evaluate(el=>el===document.activeElement));
    assert.equal(await hits.count(),1);
  }
  assert.ok(await page.locator("[data-before-review]").isVisible());
  await type.selectOption("only");
  assert.equal(await hits.count(),1);
  assert.match(await hits.first().innerText(),/review history/);
  await role.selectOption("assistant");
  assert.match(await page.locator("#trace-status").innerText(),/No matching messages/);
  assert.equal(await hits.count(),0);
  await layout(page);
  await type.selectOption("hide");
  assert.equal(await hits.count(),1);
  assert.match(await hits.first().innerText(),/Assistant/);
  await page.locator("#trace-reset").click();
  assert.equal(await hits.count(),3);
  await layout(page);
  await role.selectOption("user");
  await page.locator("#handoff-tab").click();
  assert.ok(!await page.locator("#trace-plan").isVisible());
  assert.doesNotMatch(await page.locator("#draft-text").innerText(),/Friday|review history/);
  await page.locator("#restart").click();
  assert.ok(!await role.isVisible());
  assert.equal(await role.inputValue(),"any");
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
  await page.getByRole("button",{name:"Find “offline sync”"}).click();
  assert.match(await $("conversation").innerText(),/outside this project/);
  await source(2);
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
  await page.getByRole("button",{name:"Find “offline sync”"}).click();
  assert.equal(await page.locator("#conversation .cite:visible").count(),3);
  await source(4);
  assert.equal(await page.getByRole("button",{name:"Did sync pass?"}).count(),1);
  await click("previous-question");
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

async function checkStaticGuide(browser) {
  const context = await browser.newContext({offline:true,javaScriptEnabled:false,reducedMotion:"reduce",serviceWorkers:"block"});
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  try {
    await page.goto(home+"#first-project");
    assert.equal(await page.locator(".journey:visible").count(),6);
    assert.ok(!await page.locator("#guide-edition").isVisible());
    assert.ok(!await page.locator("#save-guide").isVisible());
    assert.ok(await page.locator("#first-project").isVisible());
    assert.match(await page.locator("#first-project").innerText(),/New project from chat/);
    assert.equal(await page.locator("#mode-results p:visible").count(),3);
    assert.match(await page.locator("#find-related").innerText(),/Apply choices/);
    assert.doesNotMatch(await page.locator("#first-project").innerText(),/New Project/);
    assert.equal(await page.locator("a.download:visible").count(),3+Object.values(review.platforms).filter(x=>x.status==="available").length);
    await page.setViewportSize({width:320, height:800});
    await page.goto(home+"#read-only");
    assert.equal(await page.locator(".journey:visible").count(),1);
    assert.match(await page.locator("#read-only").innerText(),/Lock Vault/);
    await layout(page);
    await page.goto(home+"#first-project");
    await page.locator("#trace-plan summary").press("Enter");
    assert.deepEqual(await page.locator("#passages mark:visible").allTextContents(),passages.slice(0,2));
    assert.equal(await page.locator("#trace-hits li:visible").count(),3);
    assert.equal(await page.locator(".sample button:visible,.sample select:visible").count(),0);
    assert.match(await page.locator("#trace-plan").innerText(),/first decision/);
    await layout(page);
  } finally {
    await context.close();
  }
}

// Test the deployed routes and the actual header policy using only local
// files. The offline context intercepts every URL, including unexpected ones.
async function checkTouchAndHeaders(browser) {
  const context = await browser.newContext({
    offline:true, reducedMotion:"reduce", serviceWorkers:"block", isMobile:true, hasTouch:true,
    viewport:{width:360,height:735}
  });
  try {
    const policy = fs.readFileSync(path.join(__dirname,"../Caddyfile.site"),"utf8")
      .match(/Content-Security-Policy "([^"]+)"/)[1];
    const domain = "https://guide.invalid";
    const contents = new Map([["/","index.html"],["/trust","trust.html"],["/styles.css","styles.css"],
      ["/icon.png","icon.png"],["/app.js","app.js"]]);
    const errors = [];
    await context.route("**/*", async route=>{
      const url = new URL(route.request().url());
      const name = contents.get(url.pathname);
      if (url.origin!==domain || !name || route.request().method()!=="GET") {
        errors.push("Unexpected request " + url.origin + url.pathname);
        return route.abort();
      }
      return route.fulfill({path:path.join(site,name),headers:{"Content-Security-Policy":policy}});
    });
    const page = await context.newPage();
    page.on("pageerror",error=>errors.push(error.message));
    page.on("console",msg=>{ if (msg.type()==="error") errors.push(msg.text()); });
    page.setDefaultTimeout(5000);
    await page.goto(domain + "/#first-project");
    await page.locator(".guide-ready").waitFor();
    await page.locator("#first-project:visible").waitFor();
    await page.selectOption("#guide-edition","read-only");
    await page.locator("#read-only:visible").waitFor();
    await page.locator("#read-only .how-in-app").tap();
    await page.locator("#trace-plan[open]").waitFor();
    await page.goBack();
    await page.locator("#read-only:visible").waitFor();
    await page.selectOption("#guide-edition","linux");
    await page.locator("#first-project:visible").waitFor();
    await page.locator('.journey-nav a[href="#find-related"]').tap();
    await page.locator('#find-related:visible').waitFor();
    await page.locator('[name=example-mode][value=automatic]').tap();
    assert.match(await page.locator('#mode-results').innerText(),/multiple records/);
    await layout(page);
    await page.locator('.journey-nav a[href="#first-project"]').tap();
    await page.locator('.journey-tip a[href="#trace-plan"]').tap();
    await page.locator("#trace-plan[open]").waitFor();
    await screenshot(page,"trace-touch","#trace-plan");
    await page.selectOption("#trace-role","user");
    await page.selectOption("#trace-record","hide");
    await page.locator('[data-original="2"]').tap();
    assert.equal(await page.locator("#passages mark:visible").innerText(),passages[1]);
    await page.locator("#source-return").tap();
    await layout(page);
    await page.locator("#trace-reset").tap();
    await page.locator("#restart").tap();
    await page.goBack();
    await page.locator("#first-project:visible").waitFor();
    await page.locator('.journey-nav a[href="#prepare-handoff"]').tap();
    await page.locator("#prepare-handoff:visible").waitFor();
    await page.locator("#saved-reader summary").tap();
    await layout(page);
    await screenshot(page,"guide-touch",".process");
    const ready = page.waitForEvent("download");
    await page.locator("#save-guide").tap();
    const download = await ready;
    assert.equal(download.suggestedFilename(),"bymyself-guide-linux.txt");
    await download.delete();
    await page.locator('#prepare-handoff a[href="#handoff"]').tap();
    await page.locator("#handoff:visible").waitFor();
    await page.locator("#show-draft").tap();
    await page.locator("#show-selection").tap();
    await page.locator("#handoff .how-in-app").tap();
    await page.locator("#prepare-handoff:visible").waitFor();
    await page.locator('.journey-nav a[href="#model-activity"]').tap();
    await page.locator('#model-activity a[href="/trust#models"]').tap();
    await page.waitForURL(domain+"/trust#models");
    await page.locator(".model-download summary").tap();
    await layout(page);
    await page.locator('a[href="/#first-project"]').tap();
    await page.waitForURL(domain+"/#first-project");
    await page.locator("#first-project:visible").waitFor();
    await layout(page);
    assert.deepEqual(errors,[]);
  } finally {
    await context.close();
  }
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
      await checkCopies(page);
      if (width === 1440 || width === 390 || width === 320 || width === 801) {
        await checkGuide(page);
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
    await checkStaticGuide(browser);
    await checkTouchAndHeaders(browser);
    console.log("PASS local touch and header checks, four edition guides, manual and AI project matching and offline export, project routes, reader recovery, Orchard demo, role and review filters, changes, citations, follow-ups, exact reviewed handoff, model setup, editions, support and responsive layout");
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
