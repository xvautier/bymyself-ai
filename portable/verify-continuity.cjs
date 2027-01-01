"use strict";

// Exercise the shipped single-file UI with fictional data only.
// Usage: node portable/verify-continuity.cjs portable.html desktop.html
const assert = require("node:assert/strict");
const { randomUUID, webcrypto } = require("node:crypto");
const vm = require("node:vm");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const question = "Why did we move the release?";
const original = "We decided to ship the mobile app on Friday.";
const revision = "We moved the mobile release to Monday because offline sync failed on older phones.";
const project = "Tamarind offline launch";
const anchor = "Confirm neighborhood devices with Zoë next week.";
const newEvidence = "We moved the Tamarind release to Wednesday because Café 🛰️ testing failed.";
const outside = "Unselected juniper token 7138";
const first = "We decided to release Tamarind on Friday because the store is closed on Thursday.";
const name = "launch-log.json";
const user = (text, day) => ({ role: "user", text, timestamp: new Date(Date.UTC(2026, 4, day)).toISOString() });
const file = (filename, rows) => ({
  name: filename, mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(rows.map(row => ({ ...row, cwd: "/Users/fixture/private/Tamarind" })))),
});
const log = [
  ...Array.from({length: 32}, (_,i) => ({role: "assistant", text: "Log entry " + i + ". <img src=invalid>"})),
  user(first, 1),
];

async function geometry(page, label) {
  const overflow = await page.evaluate(() => {
    const nodes = [document.documentElement, ...document.querySelectorAll("#home-panel, .ct-content, .ct-cite, dialog[open].ct-dialog")];
    return nodes.filter(x => x.clientWidth && x.scrollWidth > x.clientWidth + 2)
      .map(x => [x.className || x.id || x.tagName, x.scrollWidth, x.clientWidth]);
  });
  assert.deepEqual(overflow, [], label + " overflows");
  for (const button of await page.locator(".ct-ask button:visible").all()) {
    assert.equal(await button.evaluate(el=>{
      const range=document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    }),1,label+" wraps the Ask control");
  }
}

const current = page => page.locator(".ct-stream > .ct-evidence");
const item = (page, text) => current(page).locator(".ct-claim").filter({ hasText: text }).first();
const projectButton = (page, title) => page.locator(".ct-project").filter({hasText: title});
const handoffChoice = (page, text) => page.locator(".ct-handoff .ct-choice")
  .filter({hasText: text}).locator('input[type="checkbox"]');
const writes = page => page.evaluate(() => window.fixtureCopies.slice());

async function ask(page, value) {
  await page.fill("#ct-question",value);
  await page.press("#ct-question","Enter");
  await page.locator(".ct-answers .ct-prompt").filter({ hasText:value }).waitFor();
  await page.locator("#ct-question:enabled").waitFor();
}

async function checkQuote(page, text, pages = false) {
  const row = item(page, text);
  await row.locator(".ct-cite").first().click();
  const dialog = page.locator(".ct-source[open]");
  await dialog.waitFor();
  assert.equal(await dialog.locator("mark").textContent(),text);
  assert.ok((await dialog.locator("pre").allTextContents()).some(message => message.includes(text)));
  assert.equal(await dialog.locator("img").count(),0);
  await geometry(page,"citation");
  if (pages) {
    await dialog.getByRole("button",{name:"Earlier"}).click();
    assert.equal(await dialog.locator("mark").count(),0);
    await dialog.getByRole("button",{name:"Jump to passage"}).click();
    assert.equal(await dialog.locator("mark").textContent(),text);
  }
  await dialog.locator(".ct-close").click();
  assert.equal(await page.locator("dialog.ct-source").count(),0);
}

async function checkpoint(page, text) {
  await page.click(".ct-review-place");
  await page.fill("#ct-next-step",text);
  await page.click(".ct-save-place");
  await page.locator(".ct-step").filter({hasText:text}).waitFor();
}

async function verifyHandoff(page, chosen, omitted) {
  const before = (await writes(page)).length;
  await page.click(".ct-handoff-open");
  const dialog = page.locator("dialog.ct-handoff[open]");
  const copy = dialog.locator(".ct-copy");
  const approved = dialog.locator("#ct-approved");
  const preview = dialog.locator("#ct-preview");
  await geometry(page,"review");
  assert.ok(await approved.isDisabled() && await copy.isDisabled());
  assert.equal(await preview.inputValue(),"");
  const keep = handoffChoice(page,chosen);
  const extra = handoffChoice(page,omitted);
  await keep.check();
  const initial = await preview.inputValue();
  assert.ok(initial.includes(chosen));
  for (const denied of [omitted, outside, "/Users/fixture", name]) assert.ok(!initial.includes(denied));
  assert.ok(await copy.isDisabled());
  await approved.check();
  assert.ok(await copy.isEnabled());
  await dialog.locator("#ct-request").fill("Set password='synthetic alpha beta' then use api_token=sampleonly981.");
  assert.doesNotMatch(await preview.inputValue(),/synthetic|alpha beta|sampleonly981/);
  assert.ok(!await approved.isChecked() && await copy.isDisabled());
  await dialog.locator("#ct-request").fill("Check placement. Contact example@mail.test");
  assert.match(await preview.inputValue(),/Check placement/);
  assert.doesNotMatch(await preview.inputValue(),/example@mail/);
  assert.ok(!await approved.isChecked() && await copy.isDisabled());
  await dialog.locator("#ct-request").fill("");
  assert.equal(await preview.inputValue(),initial);
  await approved.check();
  await dialog.locator("#ct-terms").fill("Café, neighborhood, sync");
  assert.ok(await copy.isDisabled() && !(await approved.isChecked()));
  await preview.fill(initial + "\npassword=fixture-only /Users/fixture/team.txt sample@example.org Café");
  assert.ok(await approved.isDisabled() && await copy.isDisabled());
  for (const action of ["copy","cut","dragstart"]) {
    const blocked = await preview.evaluate((el, type) => !el.dispatchEvent(new Event(type, { cancelable:true })), action);
    assert.ok(blocked, action + " must require explicit review");
  }
  await dialog.locator(".ct-mask").click();
  const masked = await preview.inputValue();
  assert.doesNotMatch(masked,/fixture-only|Users\/fixture|example\.org|Café|sync\b/);
  assert.ok(await copy.isDisabled() && !(await approved.isChecked()));
  await dialog.locator("#ct-terms").fill("");
  await preview.fill(initial);
  await approved.check();
  // A change outside normal UI events cannot reuse a stale approval.
  await preview.evaluate(el => { el.value = el.value + " [changed]"; });
  await copy.click();
  assert.equal((await writes(page)).length, before);
  assert.ok(await copy.isDisabled() && !(await approved.isChecked()));
  await preview.fill(initial);
  await approved.check();
  await extra.check();
  assert.ok((await preview.inputValue()).includes(omitted));
  assert.ok(await copy.isDisabled() && !(await approved.isChecked()));
  await extra.uncheck();
  await approved.check();
  await preview.fill(" \n ");
  assert.ok(await approved.isDisabled() && !(await approved.isChecked()) && await copy.isDisabled());
  const final = initial + "\n\nPlease confirm the current plan before making changes.";
  await preview.fill(initial);
  await approved.check();
  await preview.fill(final);
  await extra.click();
  await page.locator(".ct-confirm").getByRole("button",{name:"Keep my edits"}).click();
  assert.equal(await preview.inputValue(),final);
  assert.ok(!await extra.isChecked());
  await extra.click();
  await page.click(".ct-replace");
  assert.ok((await preview.inputValue()).includes(omitted));
  await extra.uncheck();
  await preview.fill(final);
  assert.ok(!(await approved.isChecked()) && await copy.isDisabled());
  assert.equal((await writes(page)).length, before);
  await approved.check();
  await copy.click();
  const snapshots = await writes(page);
  assert.equal(snapshots.length, before + 1);
  assert.equal(snapshots.at(-1), final);
  assert.ok(!(await approved.isChecked()) && await copy.isDisabled());
  await dialog.locator(".ct-close").click();
  assert.equal(await page.locator("#ct-preview").count(),0);
}

async function locked(page) {
  await page.locator("#passphrase").waitFor();
  assert.equal(await page.locator(".ct-dialog").count(),0);
  assert.equal(await page.textContent("#home-panel"),"");
  assert.equal(await page.locator("#ct-question, #ct-preview, .ct-cite").count(),0);
  const output = await page.locator("body").innerText();
  for (const text of [outside, project, revision, anchor, newEvidence]) assert.ok(!output.includes(text));
}

async function sample(page) {
  await page.click("#explore-sample");
  await page.locator("#home-panel .ct-content h2").filter({hasText:"Orchard"}).waitFor();
  assert.equal(await page.getAttribute("#home-tab","aria-pressed"),"true");
  await geometry(page,"sample");
  await ask(page,question);
  await checkQuote(page,revision);
  await page.getByRole("button",{name:"What was the previous plan?"}).click();
  await checkQuote(page,original);
  await page.getByRole("button",{name:"What happened next?"}).click();
  await checkQuote(page,revision);
  await page.click(".ct-reset");
  await ask(page,question);
  await ask(page,"Why?");
  await checkQuote(page,revision);
  assert.ok((await current(page).textContent()).includes(original));
  await verifyHandoff(page,revision,original);
  const pin = item(page,original).locator(".ct-pin");
  await pin.click();
  assert.equal(await pin.getAttribute("aria-pressed"),"true");
  await page.click("#home-tab");
  await projectButton(page,"Orchard").click();
  await page.click("#dataset-tab");
  await page.fill("#search","Orchard");
  assert.match(await page.textContent("#results"),/Monday/);
  await page.click("#home-tab");
  assert.equal(await pin.getAttribute("aria-pressed"),"true");
  assert.equal(await page.textContent(".ct-prompt"),"Why?");
  await page.click(".ct-brief");
  await page.locator(".brief-timeline").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await pin.getAttribute("aria-pressed"),"true");
  await checkQuote(page,revision);
  await ask(page,"Which Jupiter probe has the penguin report?");
  assert.equal(await current(page).locator(".ct-claim").count(),0);
  await page.click(".ct-handoff-open");
  assert.ok(await handoffChoice(page, original).isChecked());
  assert.equal(await page.locator(".ct-handoff .ct-choice input:checked").count(),1);
  assert.ok(await page.isDisabled(".ct-copy"));
  await page.locator(".ct-handoff .ct-cite").first().click();
  assert.equal(await page.textContent(".ct-source mark"),original);
  await page.click(".ct-source .ct-close");
  await page.click(".ct-handoff .ct-close");
  await checkpoint(page,"Check the earlier date before scheduling.");
  await page.click(".ct-handoff-open");
  assert.ok(await handoffChoice(page,original).isChecked(),"saving your place should preserve a vetted selection");
  await page.click(".ct-handoff .ct-close");
  await projectButton(page,"Community garden").click();
  assert.equal(await page.locator('.ct-pin[aria-pressed="true"]').count(),0);
  assert.equal(await page.locator(".ct-past,.ct-answers").count(),0);
  assert.ok(!(await page.textContent(".ct-stream")).includes(revision));
  await projectButton(page,"Orchard").click();
  const idea = page.locator(".ct-idea").filter({hasText:"Orchard"});
  await idea.locator(".ct-inspect").click();
  assert.ok(await page.isDisabled(".ct-accept"));
  assert.ok(await page.locator("#ct-project-name").evaluate(input=>input.readOnly));
  await page.locator(".ct-options input").first().check();
  await page.click(".ct-accept");
  await page.locator(".ct-alert").filter({hasText:/updated/i}).waitFor();
  await ask(page, "What still needs testing?");
  assert.ok((await current(page).textContent()).includes("second test"));
  await page.click("#exit-sample");
  await locked(page);
  await page.click("#explore-sample");
  await idea.waitFor();
  await page.click("#exit-sample");
  await locked(page);
}

async function importLog(page, updates = false) {
  await page.click("#dataset-tab");
  await page.selectOption("#source-kind","genericFolder");
  const files = updates
    ? [file(name,[...log,{...user(newEvidence,11),id:"revised-011"}])]
    : [file(name,log),file("private-appendix.json",[user("We decided to hide " + outside + ".",2)])];
  await page.setInputFiles("#transcripts",files);
  await page.click("#import");
  await page.locator("#status").filter({hasText:updates ? /Imported 1 interaction\./ : /Imported 34 interactions/}).waitFor();
  await page.click("#home-tab");
  await page.locator("#ct-question").waitFor();
}

async function manualReview(page) {
  const idea = page.locator(".ct-idea").filter({ hasText:"Tamarind" });
  await idea.locator(".ct-dismiss").click();
  await page.locator(".ct-restore").waitFor();
  assert.equal(await idea.count(),0);
  await page.click(".ct-restore");
  await idea.locator(".ct-inspect").click();
  const dialog = page.locator("dialog.ct-review[open]");
  const choices = dialog.locator(".ct-choice");
  assert.equal(await choices.count(),2);
  assert.equal(await dialog.locator("input:checked").count(),0);
  assert.ok(await dialog.locator(".ct-accept").isDisabled());
  const accepted = choices.filter({hasText:"launch-log"});
  await accepted.locator("summary").click();
  await accepted.getByRole("button",{name:"More messages"}).click();
  await accepted.getByRole("button",{name:"More messages"}).click();
  assert.ok((await accepted.textContent()).includes(first));
  assert.equal(await accepted.locator("img").count(),0);
  await accepted.locator('input[type="checkbox"]').check();
  await dialog.locator("#ct-project-name").fill(project);
  await dialog.locator(".ct-accept").click();
  await projectButton(page,project).waitFor();
  assert.equal(await projectButton(page,project).getAttribute("aria-pressed"),"true");
  assert.match(await page.locator(".ct-content").innerText(), /1 conversation\b/);
  await checkQuote(page,first,true);
  assert.ok(!(await page.textContent(".ct-stream")).includes(outside));
  await checkpoint(page,anchor);
  await page.click(".ct-changes");
  await page.locator(".ct-answer").filter({hasText:/[Nn]o (?:messages|changes)/}).waitFor();
}


async function saveFile(page,password,filename) {
  const download = page.waitForEvent("download");
  await page.click("#save");
  await (await download).saveAs(filename);
  const html = await fs.readFile(filename,"utf8");
  assert.match(html, /<template id="vault-payload">\{[^<]+"box":/);
  for (const privateText of [password,project,anchor,outside,first,newEvidence,"/Users/fixture/private"]) {
    assert.ok(!html.includes(privateText),"Saved file exposed a private field");
  }
  return html;
}

async function openInApp(page,url,filename,password) {
  await page.goto(url);
  await page.selectOption("#action","open");
  await page.setInputFiles("#vault-file", filename);
  await page.fill("#passphrase", password);
  await page.click("#authenticate-button");
  await page.locator(".ct-step").filter({hasText:anchor}).waitFor();
  assert.equal(await page.getAttribute("#home-tab","aria-pressed"),"true");
  assert.equal(await projectButton(page,project).getAttribute("aria-pressed"),"true");
}

async function openReader(page,password) {
  await page.fill("#passphrase",password);
  await page.click("#unlock-button");
  await page.locator(".ct-step").filter({hasText:anchor}).waitFor();
  assert.equal(await page.getAttribute("#home-tab","aria-pressed"),"true");
  assert.equal(await page.locator("#save").count(),0);
  assert.match(await page.textContent("#home-panel"),/session only/i);
}

async function checkChanges(page) {
  await page.click(".ct-changes");
  await page.locator(".ct-answer").filter({hasText:/1 added/}).waitFor();
  assert.ok(!(await current(page).textContent()).includes(first));
  assert.ok(!(await current(page).textContent()).includes(outside));
  await checkQuote(page,newEvidence,true);
  await page.click(".ct-reset");
  assert.equal(await page.locator(".ct-answers").count(),0);
  await ask(page,"Why did we move the Tamarind release?");
  await item(page,newEvidence).waitFor();
  assert.ok(!(await current(page).textContent()).includes(outside));
  await verifyHandoff(page,newEvidence,first);
}

async function hideDuringDraft(page) {
  const before = await writes(page);
  await page.click(".ct-handoff-open");
  await handoffChoice(page,newEvidence).check();
  await page.check("#ct-approved");
  await page.locator(".ct-handoff .ct-cite").first().click();
  assert.ok(await page.locator(".ct-source mark").isVisible());
  await page.evaluate(() => {
    Object.defineProperty(document,"hidden",{value:true, configurable:true});
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
  });
  await locked(page);
  assert.deepEqual(await writes(page),before);
}

// A second offline writer can revise an existing message and remove another.
// Use the supported v1 vault API and preserve the tested reader bytes.
async function verifyEditedAndRemoved(page, initial, password, filename) {
  const code = await fs.readFile(path.join(__dirname,"core.js"),"utf8");
  const core = vm.runInNewContext(code + "\nvaultCore;", {
    TextEncoder, TextDecoder, Uint8Array, crypto:webcrypto, atob, btoa,
  });
  const {key,salt,data} = await core.openVault(initial,password);
  const changed = "We moved the Tamarind release to Monday because the signing test was incomplete.";
  const old = data.records.find(record=>record.text===first);
  assert.ok(old);
  old.text = changed;
  const lost = data.records.findIndex(record=>record.text.startsWith("Log entry 31."));
  assert.notEqual(lost,-1);
  data.records.splice(lost,1);
  const template = initial.replace(/(<template id="vault-payload">)[^<]+(<\/template>)/,"$1$2");
  const updated = await core.sealVault(data,key,salt,template);
  assert.ok(!updated.includes(changed));
  await fs.writeFile(filename,updated,{flag:"wx",mode:0o600});
  await page.goto(pathToFileURL(filename).href);
  await openReader(page,password);
  await page.click(".ct-changes");
  await page.locator(".ct-answer").filter({hasText:/1 added.*1 (?:changed|edited).*1 removed/}).waitFor();
  await checkQuote(page,changed,true);
  await checkQuote(page,newEvidence,true);
  assert.doesNotMatch(await current(page).textContent(),/release Tamarind on Friday|Log entry 31|juniper/);
  await page.click("#lock");
  await locked(page);
}

async function holdNextEncryption(page) {
  // Intercept only the next synthetic encryption to make this race deterministic.
  await page.evaluate(() => {
    const subtle = crypto.subtle;
    const encrypt = subtle.encrypt.bind(subtle);
    Object.defineProperty(subtle, "encrypt", {configurable:true, value(...args) {
      delete subtle.encrypt;
      const result = encrypt(...args);
      return new Promise(resolve => { window.finishSyntheticSave = () => resolve(result); });
    }});
  });
}

async function lockBeforeCompletion(page,password) {
  await page.waitForFunction(()=>typeof window.finishSyntheticSave==="function");
  await page.dispatchEvent("#lock","click");
  await locked(page);
  await page.evaluate(() => { window.finishSyntheticSave(); delete window.finishSyntheticSave; });
  await page.selectOption("#action","resume");
  await page.fill("#passphrase",password);
  await page.click("#authenticate-button");
}

async function lockDuringPendingWrite(page,password) {
  await page.click(".ct-review-place");
  await page.fill("#ct-next-step","A draft never approved for the next session");
  await holdNextEncryption(page);
  await page.click(".ct-save-place");
  await lockBeforeCompletion(page,password);
  await page.locator(".ct-step").filter({hasText:anchor}).waitFor();
  assert.doesNotMatch(await page.textContent("#home-panel"),/A draft never approved/);
  await page.click("#lock");
  await locked(page);
}

async function roundTrip(page,dir,edition,url,password) {
  const prior = path.join(dir,edition+"-prior.html");
  await saveFile(page,password,prior);
  await page.click("#lock");
  await locked(page);
  await openInApp(page,url,prior,password);
  await importLog(page,true);
  await projectButton(page,project).click();
  await checkChanges(page);
  // Simulate the completion of a classification write while the user is
  // looking at Home. The same text must still resolve in the new vault.
  await page.click("#classification-tab");
  await page.selectOption("#classification-engine","statistical");
  await page.evaluate(()=>{
    const subtle=crypto.subtle, encrypt=subtle.encrypt.bind(subtle);
    Object.defineProperty(subtle,"encrypt",{configurable:true,value(...args) {
      delete subtle.encrypt;
      const result=encrypt(...args);
      return new Promise(resolve=>{ window.finishTags=()=>resolve(result); });
    }});
  });
  await page.click("#enable-inference");
  await page.waitForFunction(()=>typeof window.finishTags==="function");
  await page.click("#home-tab");
  await page.evaluate(()=>{ window.finishTags(); delete window.finishTags; });
  await page.locator("#save:enabled").waitFor();
  await checkQuote(page,newEvidence,true);
  await ask(page,"Why did we move the Tamarind release?");
  await checkQuote(page,newEvidence,true);
  const latest = path.join(dir,edition+"-latest.html");
  const initial = await saveFile(page,password,latest);
  await hideDuringDraft(page);
  console.log("PASS",edition,"sealed reopen, tracked new evidence and hidden-window lock during nested draft source");

  await openInApp(page,url,latest,password);
  await lockDuringPendingWrite(page,password);
  await page.setViewportSize({width:360,height:720});
  await page.goto(pathToFileURL(latest).href);
  await openReader(page,password);
  await geometry(page,"narrow Home");
  assert.equal(await page.locator(".ct-rail").isVisible(),false);
  await page.click(".ct-browse");
  await projectButton(page,project).click();
  assert.equal(await page.locator(".ct-rail").isVisible(),false);
  await checkChanges(page);
  await geometry(page,"narrow answer");
  await checkpoint(page,"Temporary reader note");
  await page.click("#lock");
  await locked(page);
  await openReader(page,password);
  assert.ok(!(await page.textContent("#home-panel")).includes("Temporary reader note"));
  await page.evaluate(() => {
    const query = document.getElementById("ct-question");
    query.value = "Please find this stale callback marker.";
    query.form.requestSubmit();
    document.getElementById("lock").click();
  });
  await locked(page);
  await openReader(page,password);
  assert.doesNotMatch(await page.textContent("#home-panel"),/stale callback marker|Temporary reader note/);
  await page.click("#lock");
  await locked(page);
  assert.equal(await fs.readFile(latest,"utf8"),initial);
  console.log("PASS",edition,"360px reader, exact editable handoff, nonpersistent changes, stale answer isolation");
  await page.setViewportSize({width:320,height:710});
  await verifyEditedAndRemoved(page,initial,password,path.join(dir,edition+"-changed.html"));
  console.log("PASS",edition,"320px, edited/removed messages, original offsets, late write cancellation");
}

async function editedImport(page,dir,edition,url,password) {
  await page.setViewportSize({width:1140,height:850});
  await openInApp(page,url,path.join(dir,edition+"-latest.html"),password);
  await ask(page,"Why did we move the Tamarind release?");
  await page.click(".ct-review-place");
  const option = page.locator("#ct-bookmark option").filter({hasText:"Wednesday"}).first();
  await page.selectOption("#ct-bookmark",await option.getAttribute("value"));
  await page.click(".ct-bookmark-preview .ct-cite");
  assert.equal(await page.textContent(".ct-source mark"),newEvidence);
  await page.click(".ct-source .ct-close");
  await page.evaluate(()=>{
    const original=crypto.subtle.digest.bind(crypto.subtle);
    Object.defineProperty(crypto.subtle,"digest",{configurable:true,value(...args){
      delete crypto.subtle.digest;
      const stamp=original(...args);
      return new Promise(resolve=>{ window.releaseBookmark=()=>resolve(stamp); });
    }});
  });
  await page.click(".ct-save-place");
  await page.waitForFunction(()=>typeof window.releaseBookmark==="function");
  for (const selector of ["#ct-bookmark","#ct-next-step",".ct-save-place"]) assert.ok(await page.isDisabled(selector));
  await page.evaluate(()=>{window.releaseBookmark(); delete window.releaseBookmark;});
  await page.locator(".ct-bookmark .ct-cite").waitFor();
  const savedJump=path.join(dir,edition+"-saved-jump.html");
  await saveFile(page,password,savedJump);
  await page.click("#lock");
  await openInApp(page,url,savedJump,password);
  await page.click(".ct-bookmark .ct-cite");
  assert.equal(await page.textContent(".ct-source mark"),newEvidence);
  await page.click(".ct-source .ct-close");
  const revised = "We moved the Tamarind release to Thursday because the power failed.";
  async function load(text,action) {
    await page.click("#dataset-tab");
    await page.selectOption("#source-kind","genericFolder");
    await page.setInputFiles("#transcripts",[file(name,[...log,{...user(text,11),id:"revised-011"}])]);
    await page.click("#import");
    if (action) {
      const dlg=page.locator("dialog.revision[open]");
      await dlg.waitFor();
      assert.equal(await dlg.locator("pre").last().textContent(),text);
      assert.equal(await dlg.locator("img").count(),0);
      if (action==="lock") {
        await page.dispatchEvent("#lock","click");
        await locked(page);
        assert.equal(await page.locator("dialog.revision").count(),0);
        return;
      }
      await dlg.locator('[data-choice="'+action+'"]').click();
    }
    await page.locator("#import:enabled").waitFor();
    assert.equal(await page.locator("dialog.revision").count(),0);
  }
  await load(revised,"cancel");
  assert.match(await page.textContent("#status"),/canceled/);
  await load(revised,"skip");
  assert.match(await page.textContent("#status"),/Kept 1/);
  await load(revised,"replace");
  assert.match(await page.textContent("#status"),/Updated 1 in place/);
  await load(revised,null);
  assert.match(await page.textContent("#status"),/Imported 0 interactions.*34 already/);
  await page.click("#home-tab");
  await page.locator(".ct-hint").filter({hasText:"saved passage changed"}).waitFor();
  assert.equal(await page.locator(".ct-bookmark").count(),0);
  await page.click(".ct-changes");
  await page.locator(".ct-answer").filter({hasText:/0 added.*1 edited.*0 removed/}).waitFor();
  await checkQuote(page,revised,true);
  const saved=path.join(dir,edition+"-edited.html");
  const html=await saveFile(page,password,saved);
  assert.ok(!html.includes(revised));
  await page.click("#lock");
  await openInApp(page,url,saved,password);
  await load(newEvidence,"both");
  assert.match(await page.textContent("#status"),/Imported 1 interaction/);
  await page.fill("#search","power failed");
  assert.equal(await page.locator("#results button").count(),1);
  await page.fill("#search","Wednesday");
  assert.equal(await page.locator("#results button").count(),1);
  await page.setViewportSize({width:360,height:740});
  await load("A private replacement <img src=bad>","lock");
  assert.doesNotMatch(await page.locator("body").innerText(),/A private replacement/);
}

async function projectFromAnswers(page,url,password) {
  await page.goto(url);
  await page.setViewportSize({width:390,height:800});
  await page.fill("#passphrase",password);
  await page.fill("#confirm",password);
  await page.click("#authenticate-button");
  await page.click("#dataset-tab");
  await page.selectOption("#source-kind","genericFolder");
  const quote="We chose Tuesday for our blackberry planting.";
  await page.setInputFiles("#transcripts",[
    file("morning.json",[user(quote,5),user("Bring gloves for the volunteers.",6)]),
    file("later.json",[user("We moved the library meeting to Friday.",8)])
  ]);
  await page.click("#import");
  await page.locator("#status").filter({hasText:/Imported 3 interactions/}).waitFor();
  await page.click("#home-tab");
  await page.click(".ct-choose-unfiled");
  assert.equal(await page.locator(".ct-review .ct-choice").count(),2);
  assert.equal(await page.locator(".ct-review input:checked").count(),0);
  await page.keyboard.press("Escape");
  await ask(page,'"blackberry planting"');
  await checkQuote(page,quote);
  await page.click(".ct-from-results");
  const review=page.locator(".ct-review[open]");
  assert.equal(await review.locator(".ct-choice").count(),1);
  assert.equal(await review.locator("input:checked").count(),0);
  assert.match(await review.textContent(),/2 messages/);
  await review.locator("summary").click();
  await review.locator("pre").filter({hasText:"gloves for the volunteers"}).waitFor();
  assert.match(await review.textContent(),/gloves for the volunteers/);
  assert.doesNotMatch(await review.textContent(),/library meeting/);
  await review.locator(".ct-choice input").check();
  assert.ok(await review.locator(".ct-accept").isDisabled());
  await review.locator("#ct-project-name").fill("Berry planting");
  await review.locator(".ct-accept").click();
  await page.locator(".ct-content h2").filter({hasText:"Berry planting"}).waitFor();
  await ask(page,"What did we decide?");
  await checkQuote(page,quote);
  assert.equal(await page.locator(".ct-from-results").count(),0);
  await page.click("#lock");
  await locked(page);
}

// Start from a message in a large, otherwise unrelated vault. The user can
// create one project, verify its saved copy, then resume without another import.
async function projectFromDataset(page,dir,edition,url,password) {
  await page.setViewportSize({width:1200,height:820});
  await page.goto(url);
  const state = value => page.locator('#vault-persistence[data-state="'+value+'"]').waitFor();
  const title = "Alder release";
  const note = "Schedule the Alder rehearsal.";
  const chosen = "We decided to make the Alder shipment on Friday.";
  const earlier = "Alder is the working name for the next shipment.";
  const select = async () => {
    await page.click("#dataset-tab");
    await page.fill("#search","Alder shipment");
    await page.locator("#results button").press("Enter");
    await page.locator("#new-record-project").press("Enter");
    await page.locator("#record-project[open]").waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.id),"record-project-name");
    assert.match(await page.textContent("#record-project-scope"),/2 messages/);
  };
  await page.fill("#passphrase",password);
  await page.fill("#confirm",password);
  await page.click("#authenticate-button");
  await state("new");
  await page.click("#dataset-tab");
  await page.selectOption("#source-kind","genericFolder");
  await page.setInputFiles("#transcripts",[
    file("alder.json",[user(earlier,1),user(chosen,2)]),
    file("unrelated.json",Array.from({length:3209},(_,i)=>({role:"assistant",text:"Unrelated sample row "+i})))
  ]);
  await page.click("#import");
  await state("dirty");
  assert.equal(await page.textContent("#summary"),"3,211 interactions");
  await select();
  await page.fill("#record-project-name","Draft");
  await page.keyboard.press("Escape");
  assert.equal(await page.inputValue("#record-project-name"),"");
  await page.click("#new-record-project");
  await page.fill("#record-project-name","   ");
  await page.press("#record-project-name","Enter");
  await page.locator("#record-project-error").filter({hasText:/name/}).waitFor();
  await page.locator("#record-project-name").evaluate(el=>{el.value="X".repeat(56);});
  await page.press("#record-project-name","Enter");
  await page.locator("#record-project-error").filter({hasText:/55/}).waitFor();
  await page.setViewportSize({width:320,height:715});
  await geometry(page,"narrow new project");
  await page.fill("#record-project-name",title);
  await page.press("#record-project-name","Enter");
  await page.locator(".ct-content h2").filter({hasText:title}).waitFor();
  assert.match(await page.textContent(".ct-content"),/2 messages.*1 conversation/);
  assert.doesNotMatch(await page.textContent(".ct-content"),/Unrelated sample/);
  await ask(page,"What did we decide?");
  await checkQuote(page,chosen);
  await page.setViewportSize({width:1060,height:810});
  await checkpoint(page,note);
  await page.click("#dataset-tab");
  assert.equal(await page.textContent("#detail-text"),chosen);
  await page.click("#new-record-project");
  await page.fill("#record-project-name","  ALDER RELEASE ");
  await page.press("#record-project-name","Enter");
  await page.locator("#record-project-error").filter({hasText:/different project name/}).waitFor();
  // A late encryption after lock must not create even an empty project.
  await page.fill("#record-project-name","Canceled pending project");
  await holdNextEncryption(page);
  await page.press("#record-project-name","Enter");
  await lockBeforeCompletion(page,password);
  await state("dirty");
  assert.equal(await page.inputValue("#record-project-name"),"");
  assert.equal(await page.textContent("#record-project-source"),"");
  await page.click("#projects-tab");
  assert.equal(await page.locator("#projects-list li").count(),1);
  await page.fill("#project-name","Other notes");
  await page.press("#project-name","Enter");
  await page.locator("#projects-list li").filter({hasText:"Other notes"}).waitFor();
  await page.click("#dataset-tab");
  await page.fill("#search","Unrelated sample row 3000");
  await page.locator("#results button").press("Enter");
  await page.click("#add-to-project-label");
  await page.locator("#library-projects button").filter({hasText:"Other notes"}).click();
  await page.locator("#status").filter({hasText:"Conversation added"}).waitFor();
  await page.click("#home-tab");
  await page.locator(".ct-content h2").filter({hasText:"Other notes"}).waitFor();
  const saved = path.join(dir,edition+"-dataset.html");
  const html = await saveFile(page,password,saved);
  for (const privateText of [title,note,chosen,earlier]) assert.ok(!html.includes(privateText));
  await state("requested");
  await page.setInputFiles("#verify-vault-file",{name:"wrong.html",mimeType:"text/html",buffer:Buffer.from("unrelated")});
  await page.locator("#status").filter({hasText:"differs"}).waitFor();
  await state("requested");
  await page.click("#lock");
  await locked(page);
  assert.equal(await page.textContent("#record-project-source"),"");
  assert.equal(await page.textContent("#vault-save-state"),"");
  await page.fill("#passphrase",password);
  await page.click("#authenticate-button");
  await state("requested");
  await page.setInputFiles("#verify-vault-file",saved);
  await state("verified");
  await page.click("#lock");
  await page.goto(url);
  await page.selectOption("#action","open");
  await page.setInputFiles("#vault-file",saved);
  await page.fill("#passphrase",password);
  await page.click("#authenticate-button");
  await state("opened");
  await projectButton(page,title).click();
  assert.match(await page.textContent(".ct-step"),/Schedule the Alder/);
  await checkpoint(page,"Try one more date.");
  await state("dirty");
  await page.evaluate(()=>{window.showSaveFilePicker=async()=>{throw new DOMException("Canceled","AbortError");};});
  await page.click("#save");
  await page.locator("#status").filter({hasText:"Save canceled"}).waitFor();
  await state("dirty");
  await page.click("#lock");
  await page.selectOption("#action","create");
  assert.ok(await page.locator("#discard-confirmed").evaluate(el=>el.required && !el.checked));
  await page.selectOption("#action","resume");
  await page.fill("#passphrase",password);
  await page.click("#authenticate-button");
  await state("dirty");
  await page.evaluate(()=>{
    window.showSaveFilePicker=async()=>({createWritable:async()=>({
      write:async blob=>{window.testVault=await blob.text();},
      close:async()=>{window.testClosed=true;}
    })});
  });
  await page.click("#save");
  await state("written");
  assert.ok(await page.evaluate(()=>window.testClosed && window.testVault.includes("vault-payload") &&
    !window.testVault.includes("Try one more date.")));
  await page.click("#lock");
  await locked(page);
  assert.ok(!await page.locator("#locked-save-note").isVisible());
}

async function runFile(browser, fileName, dir, edition) {
  const context = await browser.newContext({acceptDownloads:true, offline:true, locale:"en-US", timezoneId:"UTC"});
  const unexpected = [];
  context.on("request", request => {
    if (!/^(file|blob):/.test(request.url())) unexpected.push("Unexpected request " + request.url());
  });
  context.on("page", page => page.on("pageerror",e => unexpected.push(e.message)));
  await context.addInitScript(() => {
    Object.defineProperty(window,"showSaveFilePicker",{configurable:true,writable:true,value:undefined});
    window.fixtureCopies = [];
    Object.defineProperty(navigator,"clipboard",{value:{writeText: async text => { window.fixtureCopies.push(text); }}});
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const url = pathToFileURL(path.resolve(fileName)).href;
  const password = randomUUID();
  try {
    await page.goto(url);
    await sample(page);
    console.log("PASS",edition,"sample home, scope, follow-up, source links, handoff approval and isolation");
    await page.fill("#passphrase",password);
    await page.fill("#confirm",password);
    await page.click("#authenticate-button");
    await page.locator(".ct-import").waitFor();
    assert.equal(await page.getAttribute("#home-tab","aria-pressed"),"true");
    await importLog(page);
    await manualReview(page);
    console.log("PASS",edition,"import, suggestions, selection, dismissal, exact quote and checkpoint");
    await roundTrip(page,dir,edition,url,password);
    await editedImport(page,dir,edition,url,password);
    console.log("PASS",edition,"import cancel, compare, retain, replace, repeat, reopen, keep both and lock");
    await projectFromAnswers(page,url,password);
    console.log("PASS",edition,"manual recent picker and cited search to a reviewed project without inference");
    await projectFromDataset(page,dir,edition,url,password);
    console.log("PASS",edition,"3,211 messages, keyboard project creation, changed scope, encrypted copy check and recovery");
    assert.deepEqual(unexpected,[]);
  } catch (error) {
    console.error(edition,unexpected,await page.locator(".ct-alert, .ct-error, .ct-content, #status").allTextContents()
      .then(text=>text.map(t=>t.slice(0,220))));
    throw error;
  } finally { await context.close(); }
}

async function main() {
  if (process.argv.length !== 4) throw new Error("Usage: node portable/verify-continuity.cjs PORTABLE_HTML DESKTOP_HTML");
  const browser = await chromium.launch({ executablePath:process.env.BYMYSELF_TEST_CHROMIUM });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"bymyself-continuity-"));
  try {
    await runFile(browser,process.argv[2],dir,"portable");
    await runFile(browser,process.argv[3],dir,"desktop");
  } finally {
    await browser.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
}

main().catch(error=>{console.error(error);process.exitCode = 1;});
