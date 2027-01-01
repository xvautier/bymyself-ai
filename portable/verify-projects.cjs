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
const invalidModel = { name: "broken.gguf", mimeType: "application/octet-stream", buffer: Buffer.from("GGUF") };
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
  await page.click("#dataset-tab");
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

async function chooseInstallation(page, panel, file) {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(panel + " .install-model").click(),
  ]);
  await chooser.setFiles(file);
}

async function assertInstalled(page, panel) {
  await page.locator(panel + " .remove-model").waitFor();
  assert.match(await page.textContent(panel + " .install-state"), /^Installed/i);
}

// The native picker cannot be driven in headless Chromium. Exercise real IndexedDB
// handle serialization with an empty private marker. Supply the existing GGUF by
// reference at the file API boundary, without copying the weights into storage.
async function verifyModelLink(context, url, errors) {
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  try {
    await page.goto(url);
    const supported = await page.evaluate(async () => {
      try {
        return Boolean(window.indexedDB && window.FileSystemFileHandle && await navigator.storage?.getDirectory?.());
      } catch { return false; }
    });
    if (!supported) {
      console.log("SKIP browser handle persistence unavailable for local files");
      return;
    }
    const panel = "#classification-installer";
    async function enter(permission) {
      await page.setInputFiles("#classification-model", model);
      await page.evaluate(async access => {
        const picker = document.getElementById("classification-model");
        const weights = picker.files[0];
        picker.value = "";
        const root = await navigator.storage.getDirectory();
        const marker = await root.getFileHandle("fixture.gguf", { create: true });
        window.showOpenFilePicker = async () => [marker];
        const proto = FileSystemFileHandle.prototype;
        proto.queryPermission = async () => access;
        proto.requestPermission = async () => { access = "granted"; return access; };
        proto.getFile = async function () {
          if (this.name !== marker.name || access !== "granted") throw new Error("Missing read permission");
          return weights;
        };
      }, permission);
      await page.click("#explore-sample");
      await page.click("#classification-tab");
      await page.selectOption("#classification-engine", "qwen");
    }
    await enter("granted");
    await page.click(panel + " .install-model");
    const linked = page.locator(panel + " .install-state").filter({ hasText: /Installed.*linked/i });
    await linked.waitFor();
    await page.reload();
    await enter("granted");
    await linked.waitFor();
    assert.ok(await page.isEnabled("#classify-one"));
    await page.reload();
    await enter("prompt");
    const reconnect = page.locator(panel + " .install-model").filter({ hasText: "Reconnect" });
    await reconnect.waitFor();
    assert.ok(await page.isDisabled("#classify-one"));
    await reconnect.click();
    await linked.waitFor();
    await page.click(panel + " .remove-model");
    await page.locator(panel + " .install-state").filter({ hasText: /Model removed/i }).waitFor();
    await page.reload();
    await enter("granted");
    await page.locator(panel + " .install-model:enabled").filter({ hasText: "Install model" }).waitFor();
    assert.ok(await page.isDisabled("#classify-one"));
    console.log("PASS offline model link restore, permission reconnect and removal with simulated picker");
  } finally {
    await page.close();
  }
}

async function verifyNarrative(page, sources) {
  await page.click(".brief-narrative");
  if (model) {
    // Use the classification installation without choosing the file a second time.
    await assertInstalled(page, "#brief-installer");
    assert.equal(await page.locator(".brief-model").evaluate(input => input.files.length), 0);
    await generateInstalledNarrative(page, sources);
    await page.click("#brief-installer .remove-model");
    await page.locator("#brief-installer .install-state").filter({ hasText: /Model removed/i }).waitFor();
  }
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
  if (model) {
    await chooseInstallation(page, "#brief-installer", model);
    await assertInstalled(page, "#brief-installer");
    assert.ok(await page.isEnabled(".brief-generate"));
  }
}

async function generateInstalledNarrative(page, sources) {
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
  assert.equal(await page.locator("#model-activity-dialog").count(), 0);
  assert.ok(await page.locator("input[type=file]").evaluateAll(inputs => inputs.every(input => !input.files.length)));
}

async function inspectClassification(page, reader) {
  await page.click("#model-activity");
  const dialog = page.locator("#model-activity-dialog");
  await dialog.getByText("No Qwen calls yet", {exact:true}).waitFor();
  await dialog.locator(".ma-setup").click();
  const picker = reader ? "#reader-model" : "#classification-model";
  if (!reader) {
    assert.equal(await page.inputValue("#classification-engine"), "qwen");
  }
  const panel = reader ? "#reader-installer" : "#classification-installer";
  const classify = reader ? "#reader-one" : "#classify-one";
  await chooseInstallation(page, panel, invalidModel);
  await page.locator(panel + " .install-state").filter({ hasText: /Choose a complete/i }).waitFor();
  assert.ok(await page.isDisabled(classify));
  if (!model) {
    if (!reader) await page.click("#projects-tab");
    return;
  }
  await chooseInstallation(page, panel, model);
  await assertInstalled(page, panel);
  assert.equal(await page.locator(picker).evaluate(input => input.files.length), 0);
  await page.click(classify);
  await page.click("#model-activity");
  await dialog.locator(".ma-prompt").waitFor({timeout:90000});
  const prompt = await dialog.locator(".ma-prompt").textContent();
  assert.match(prompt, /<\|im_start\|>system[\s\S]*Message: [\s\S]*<\|im_start\|>assistant/);
  assert.ok(!prompt.includes("Community beds"));
  await dialog.locator(".ma-info").filter({hasText:/Completed|Failed|Rejected/}).waitFor({timeout:90000});
  assert.match(await dialog.locator(".ma-info").textContent(), /Completed/);
  const response = await dialog.locator(".ma-response").textContent();
  assert.match(response, /\p{L}/u);
  assert.equal(await dialog.locator(".ma-label").textContent(), response);
  assert.ok((await dialog.locator(".ma-counts").textContent()).includes(response + " 1"));
  assert.ok((await dialog.locator(".ma-call strong").textContent()).includes(response));
  assert.ok((await dialog.locator(".ma-excerpt").textContent()).trim().length > 0);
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

// Exercise the real classifier and inspector against fictional records only.
// Model events below are synthetic snapshots, independent of model-file tests.
async function verifyActivityHistory(page, url, folder, edition) {
  await page.setViewportSize({width:1200,height:840});
  await page.goto(url);
  const pass = randomUUID(), total = 3211;
  const dialog = page.locator("#model-activity-dialog");
  const shot = async name => {
    if (process.env.BYMYSELF_ACTIVITY_SCREENS && edition === "portable") {
      await page.screenshot({path:path.join(process.env.BYMYSELF_ACTIVITY_SCREENS,name+".png")});
    }
  };
  await page.fill("#passphrase",pass);
  await page.fill("#confirm",pass);
  await page.click("#authenticate-button");
  await page.click("#dataset-tab");
  const notes = Array.from({length:total},(_,i)=>user("Arrange Saturday shifts in synthetic garden "+i+".",1));
  await page.setInputFiles("#transcripts",file("shifts.json",notes));
  await page.click("#import");
  await page.locator("#status").filter({hasText:/Imported 3,?211/}).waitFor();
  await page.click("#classification-tab");
  const unchecked=page.locator('#current-topic-grid button[data-topic="Not evaluated"]');
  await page.locator("#current-topics summary").click();
  await unchecked.filter({hasText:"3,211"}).waitFor();
  assert.ok(await page.isDisabled('#current-topic-grid button[data-topic="Unclassified"]'));
  // Open the modal on the same event loop turn, before the first scheduled chunk.
  await page.evaluate(()=>{
    document.querySelector("#enable-inference").click();
    document.querySelector("#model-activity").click();
    document.querySelector(".ma-pause").click();
  });
  assert.equal(await dialog.locator(".ma-pause").textContent(),"Resume");
  assert.equal(await page.locator("#current-topic-grid button").count(),0);
  assert.match(await page.textContent("#current-topic-note"),/refresh when this run ends/);
  assert.match(await dialog.locator(".ma-run").textContent(),/Built-in.*Paused/);
  assert.equal(await dialog.locator(".ma-call").count(),0);
  await dialog.locator(".ma-stop").click();
  await page.locator("#inference-progress").filter({hasText:/stopped/}).waitFor({state:"attached"});
  await dialog.locator(".ma-close").click();
  await page.evaluate(()=>{
    document.querySelector("#enable-inference").click();
    document.querySelector("#model-activity").click();
    document.querySelector(".ma-pause").click();
  });
  await dialog.locator(".ma-pause").click();
  await dialog.locator(".ma-history").filter({hasText:/3,211 built-in/}).waitFor({timeout:30000});
  await dialog.locator(".ma-run").waitFor({state:"hidden"});
  assert.match(await dialog.locator(".ma-status").textContent(),/0 session calls/);
  assert.match(await dialog.locator(".ma-breakdown summary").textContent(),/3,211 messages.*3,211 remaining for Qwen/);
  await dialog.locator(".ma-breakdown summary").click();
  assert.match(await dialog.locator(".ma-breakdown p").innerText(),/3,211 built-in.*Checking the same message again/);
  await dialog.locator(".ma-breakdown summary").click();
  assert.equal(await dialog.locator(".ma-prompt").count(),0);
  assert.ok(await dialog.locator(".install-model").isVisible());
  assert.ok(await dialog.locator(".model-installer").evaluate(el=>getComputedStyle(el).display==="flex"));
  await shot("built-in");
  await dialog.locator(".ma-evaluations").click();
  await page.locator("#inference-log-entries").waitFor();
  assert.equal(await unchecked.locator("strong").textContent(),"0");
  assert.ok(await unchecked.isDisabled());
  await page.locator("#current-topics summary").click();
  assert.equal(await page.textContent("#inference-log-count"),"3,211");
  assert.match(await page.textContent("#coverage-history"),/3,211 evaluations.*3,211 built-in/);
  assert.match(await page.textContent("#coverage-log"),/0 Qwen calls in this log/);
  const download = page.waitForEvent("download");
  await page.click("#save");
  const saved = path.join(folder,edition+"-activity.html");
  await (await download).saveAs(saved);
  await page.evaluate(total=>{
    for(let i=1;i<=total;i++) {
      const call = ModelActivity.start("classification","Fixture "+i+" · Garden");
      const response = i%2 ? "Operations" : "Planning";
      call.receive({index:1,total:1,inputTokens:50,outputTokens:1,isComplete:true,
        prompt:"Synthetic prompt "+i,preview:"Saturday shift "+i,response});
      call.finish("Completed",response);
    }
  },total);
  const current = () => dialog.locator(".ma-prompt").textContent();
  await page.click("#model-activity");
  assert.equal(await dialog.locator(".ma-call").count(),40);
  assert.equal(await current(),"Synthetic prompt 3211");
  await dialog.locator(".ma-older").click();
  assert.equal(await current(),"Synthetic prompt 3171");
  await dialog.locator(".ma-call").nth(12).click();
  const pinned = await current();
  assert.equal(pinned,"Synthetic prompt 3159");
  await dialog.locator(".ma-close").click();
  await page.click("#home-tab");
  await page.click("#model-activity");
  assert.equal(await current(),pinned);
  await dialog.locator(".ma-search").fill("#100");
  assert.equal(await current(),"Synthetic prompt 100");
  assert.equal(await dialog.locator(".ma-call").count(),1);
  await dialog.locator(".ma-search").fill("Planning");
  assert.match(await dialog.locator(".ma-range").textContent(),/1,605/);
  assert.equal(await current(),"Synthetic prompt 3210");
  await dialog.locator(".ma-search").fill("missing call fixture");
  assert.equal(await dialog.locator(".ma-prompt").count(),0);
  assert.equal(await dialog.locator(".ma-call").count(),0);
  await dialog.locator(".ma-follow").click();
  await dialog.locator(".ma-call").nth(2).click();
  const stable = await dialog.locator(".ma-prompt").elementHandle();
  await page.evaluate(()=>{
    const call = ModelActivity.start("classification","A new call");
    call.receive({index:1,total:1,inputTokens:50,outputTokens:0,prompt:"Synthetic prompt 3212",preview:"Saturday shift 3212",response:""});
    call.receive({index:1,total:1,inputTokens:50,outputTokens:1,prompt:"Synthetic prompt 3212",preview:"Saturday shift 3212",response:"Data"});
    call.finish("Completed","Data");
    call.receive({index:1,total:1,prompt:"Stale output",response:"Late"});
  });
  assert.ok(await stable.evaluate(el=>el.isConnected));
  assert.equal(await current(),"Synthetic prompt 3209");
  await shot("inspecting");
  await dialog.locator(".ma-follow").click();
  assert.equal(await current(),"Synthetic prompt 3212");
  await page.setViewportSize({width:320,height:710});
  await dialog.locator(".ma-browse").click();
  assert.ok(await dialog.locator(".ma-search").isVisible());
  assert.ok(await dialog.locator(".ma-older").isVisible());
  await dialog.locator("select").selectOption({index:1});
  assert.equal(await current(),"Synthetic prompt 3211");
  assert.ok(!await dialog.locator(".ma-search").isVisible());
  await shot("mobile");
  assert.ok(await dialog.evaluate(el=>el.scrollWidth <= el.clientWidth+1));
  await dialog.locator(".ma-response").scrollIntoViewIfNeeded();
  assert.ok(await dialog.locator(".ma-response").evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
  await dialog.locator(".ma-clear").click();
  assert.equal(await dialog.locator(".ma-call,.ma-prompt,.ma-response").count(),0);
  assert.match(await dialog.locator(".ma-history").textContent(),/3,211 built-in/);
  const compare = prompt=>page.evaluate(prompt=>{
    const call=ModelActivity.start("classification","Same label");
    call.receive({index:1,total:1,prompt,response:"Planning",inputTokens:12,outputTokens:1,isComplete:true});
    call.finish("Completed","Planning");
  },prompt);
  await compare("Monday meeting");
  assert.doesNotMatch(await dialog.locator(".ma-info").textContent(),/Same topic/);
  await compare("Friday meeting");
  assert.match(await dialog.locator(".ma-info").textContent(),/Same topic as call 1 · different prompt/);
  await compare("Friday meeting");
  assert.match(await dialog.locator(".ma-info").textContent(),/Same topic as call 2 · identical prompt/);
  await dialog.locator(".ma-clear").click();
  // Multi-pass calls must preserve the exact first prompt while streaming,
  // and suppress both prompts and responses after the brief is discarded.
  const redacted=await page.evaluate(()=>{
    const call=ModelActivity.start("narrative","Synthetic draft");
    const first={index:1,total:2,inputTokens:21,outputTokens:0,prompt:"private first prompt",response:""};
    call.receive(first);
    const node=document.querySelector(".ma-prompt");
    call.receive({...first,outputTokens:1,response:"One"});
    const connected=node.isConnected;
    call.receive({...first,index:2,prompt:"private final prompt",outputTokens:2,response:"Two."});
    call.finish("Completed");
    const order=[...document.querySelectorAll(".ma-prompt")].map(el=>el.textContent);
    ModelActivity.closeBrief();
    return {order,connected};
  });
  assert.deepEqual(redacted,{order:["private final prompt","private first prompt"],connected:true});
  assert.equal(await dialog.locator(".ma-prompt,.ma-response").count(),0);
  assert.doesNotMatch(await dialog.textContent(),/private (first|final) prompt/);
  await dialog.locator(".ma-lock").click();
  assert.equal(await page.locator("#model-activity-dialog").count(),0);
  await page.goto(pathToFileURL(saved).href);
  await page.fill("#passphrase",pass);
  await page.click("#unlock-button");
  await page.click("#model-activity");
  assert.match(await dialog.locator(".ma-history").textContent(),/3,211 saved evaluations.*3,211 built-in/);
  assert.equal(await dialog.locator(".ma-prompt").count(),0);
  await dialog.locator(".ma-setup").click();
  await page.locator("#reader-installer .install-model:visible").waitFor();
  assert.equal(await page.getAttribute("#dataset-tab","aria-pressed"),"true");
  await page.click("#lock");
  console.log("PASS",edition,"3,211 built-in evaluations, 3,212 simulated model calls, controls, paging, search, selection, lock and reader setup.");
}

async function verifyCorrections(page,url,folder,edition) {
  const pass=randomUUID(), saved=path.join(folder,edition+"-corrected.html");
  const dialog=page.locator("#topic-review");
  const choice=topic=>dialog.getByRole("checkbox",{name:topic,exact:true});
  const apply=async()=>{ await page.click("#topic-apply"); await dialog.waitFor({state:"detached"}); };
  const first={...user("Run the compiler and debug the application.",1),id:"stable-one"};
  const middle={...user("Book the conference room for the next meeting.",2),id:"stable-two"};
  const last={...user("Prepare a backup.",3),id:"stable-three"};
  await page.setViewportSize({width:1180,height:810});
  await page.goto(url);
  await page.fill("#passphrase",pass);
  await page.fill("#confirm",pass);
  await page.click("#authenticate-button");
  await page.click("#dataset-tab");
  await page.selectOption("#source-kind","genericFolder");
  await page.setInputFiles("#transcripts",file("tasks.json",[first,middle,last]));
  await page.click("#import");
  await page.locator("#status").filter({hasText:"Imported 3"}).waitFor();
  await page.click("#classification-tab");
  await page.click("#enable-inference");
  await page.locator("#inference-progress").filter({hasText:"Classification complete"}).waitFor();
  await page.click("#dataset-tab");
  await page.locator("#results button").first().click();
  const original=await page.textContent("#detail-tags");
  await page.click("#edit-topics");
  await choice("Unclassified").check();
  await choice("Finance").check();
  await choice("Design").check();
  await choice("Writing").check();
  assert.ok(!(await choice("Unclassified").isChecked()) && await choice("Meetings").isDisabled());
  if (process.env.BYMYSELF_ACTIVITY_SCREENS && edition==="portable")
    await page.screenshot({path:path.join(process.env.BYMYSELF_ACTIVITY_SCREENS,"topics.png")});
  await apply();
  assert.equal(await page.textContent("#detail-tags"),"Your correction · Finance · Design · Writing");
  assert.match(await page.textContent("#vault-save-state"),/Unsaved/);
  assert.ok((await page.textContent("#detail-topic-model")).includes(original));
  await page.locator("#results button").nth(1).click();
  await page.click("#edit-topics");
  await choice("Unclassified").check();
  await apply();
  assert.equal(await page.textContent("#detail-tags"),"Your correction · Unclassified");
  await page.check("#only-corrections");
  assert.equal(await page.locator("#results button").count(),2);
  await page.fill("#search","Finance");
  assert.equal(await page.locator("#results button").count(),1);
  await page.fill("#search","Unclassified");
  assert.equal(await page.locator("#results button").count(),1);
  await page.click("#classification-tab");
  assert.match(await page.textContent("#topics-protected"),/2 corrected/);
  assert.match(await page.textContent("#coverage-title"),/3 messages.*1 remaining for Qwen.*2 protected/);
  await page.click("#reclassify-all");
  await page.locator("#inference-log-count").filter({hasText:"4"}).waitFor();
  await page.locator("#save:enabled").waitFor();
  const download=page.waitForEvent("download");
  await page.click("#save");
  await (await download).saveAs(saved);
  await page.click("#lock");
  assert.equal(await page.textContent("#detail-topic-model"),"");
  assert.equal(await page.textContent("#correction-count"),"");
  await page.setViewportSize({width:320,height:680});
  await page.goto(pathToFileURL(saved).href);
  const unlock=async()=>{
    await page.fill("#passphrase",pass);
    await page.click("#unlock-button");
    await page.click("#dataset-tab");
  };
  await unlock();
  await page.check("#only-corrections");
  assert.equal(await page.locator("#record-list button").count(),2);
  await page.fill("#search","Finance");
  assert.equal(await page.locator("#record-list button").count(),1);
  assert.match(await page.textContent("#message-meta"),/Your correction.*Finance/);
  await page.click("#current-topics summary");
  const correctedCount=page.locator('#current-topic-grid button[data-topic="Unclassified"] strong');
  await correctedCount.waitFor();
  const unclassifiedBefore=Number(await correctedCount.textContent());
  assert.ok(await page.isDisabled("#reader-one") && await page.isDisabled("#reader-batch"));
  assert.match(await page.textContent("#reader-batch"),/\(0\)/);
  await page.click("#reader-edit-topics");
  assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
  assert.equal(await dialog.locator(".topic-message").evaluate(el=>el.clientHeight>=36),true);
  assert.ok(await dialog.evaluate(el=>{
    const nodes=[...el.children];
    return nodes.every((node,i)=>!i || nodes[i-1].getBoundingClientRect().bottom <= node.getBoundingClientRect().top);
  }),"overlapping correction controls");
  if (process.env.BYMYSELF_ACTIVITY_SCREENS && edition==="portable")
    await page.screenshot({path:path.join(process.env.BYMYSELF_ACTIVITY_SCREENS,"topics-narrow.png")});
  await choice("Unclassified").check();
  await apply();
  assert.equal(await page.locator("#record-list button").count(),0);
  assert.equal(Number(await correctedCount.textContent()),unclassifiedBefore+1);
  assert.match(await page.textContent("#reader-topic-status"),/no longer matches/);
  await page.fill("#search","Unclassified");
  assert.equal(await page.locator("#record-list button").count(),2);
  await page.click("#reader-edit-topics");
  await page.dispatchEvent("#lock","click");
  assert.equal(await dialog.count(),0);
  assert.equal(await page.textContent("#current-topic-grid"),"");
  assert.equal(await page.textContent("#current-topic-note"),"");
  assert.equal(await page.locator("#current-topics[open]").count(),0);
  assert.ok(!await page.locator("body").innerText().then(t=>t.includes(first.text)));
  await unlock();
  assert.match(await page.textContent("#message-meta"),/Your correction.*Finance/);
  await page.click("#lock");
  await page.goto(url);
  await page.selectOption("#action","open");
  await page.setInputFiles("#vault-file",saved);
  await page.fill("#passphrase",pass);
  await page.click("#authenticate-button");
  await page.click("#dataset-tab");
  await page.locator("#results button").first().click();
  await page.click("#edit-topics");
  await page.click("#topic-revert");
  await dialog.waitFor({state:"detached"});
  assert.equal(await page.textContent("#detail-tags"),original);
  assert.equal(await page.textContent("#correction-count"),"(1)");
  await page.selectOption("#source-kind","genericFolder");
  await page.setInputFiles("#transcripts",file("tasks.json",[first,{...middle,text:"A corrected meeting record."},last]));
  await page.click("#import");
  await page.click('.revision [data-choice="replace"]');
  await page.locator("#correction-count").filter({hasText:"(0)"}).waitFor();
  await page.locator("#results button").first().click();
  await page.click("#edit-topics");
  await choice("Unclassified").check();
  await page.evaluate(()=>{
    const subtle=crypto.subtle, original=subtle.encrypt.bind(subtle);
    Object.defineProperty(subtle,"encrypt",{configurable:true,value(...args) {
      delete subtle.encrypt;
      const result=original(...args);
      return new Promise(resolve=>{window.finishTopics=()=>resolve(result);});
    }});
  });
  await page.click("#topic-apply");
  await page.waitForFunction(()=>typeof window.finishTopics==="function");
  await page.dispatchEvent("#lock","click");
  assert.equal(await dialog.count(),0);
  await page.evaluate(()=>{window.finishTopics();delete window.finishTopics;});
  await page.selectOption("#action","resume");
  await page.fill("#passphrase",pass);
  await page.click("#authenticate-button");
  await page.click("#dataset-tab");
  assert.equal(await page.textContent("#correction-count"),"(0)");
  await page.click("#lock");
  await page.click("#explore-sample");
  await page.click("#dataset-tab");
  await page.locator("#results button").first().click();
  await page.click("#edit-topics");
  await choice("Finance").check();
  await apply();
  assert.equal(await page.textContent("#correction-count"),"(1)");
  await page.click("#exit-sample");
  await page.click("#explore-sample");
  await page.click("#dataset-tab");
  assert.equal(await page.textContent("#correction-count"),"(0)");
  await page.click("#exit-sample");
  console.log("PASS",edition,"manual corrections, protected reclassification, exact model restoration, revision invalidation, lock during write and session-only reader/sample.");
}

// Artificially delay one existing Web Crypto operation. No key leaves the
// page, and the controlled promise is released after the tested UI action.
async function delayTask(page,method) {
  await page.evaluate(method=>{
    const subtle=crypto.subtle, run=subtle[method].bind(subtle);
    Object.defineProperty(subtle,method,{configurable:true,value(...args) {
      delete subtle[method];
      const pending=run(...args);
      return new Promise(resolve=>{window.finishTask=()=>resolve(pending);});
    }});
  },method);
}

async function verifySaveRaces(page,url,folder,edition) {
  const pass=randomUUID(), total=3211;
  await page.setViewportSize({width:1150,height:805});
  await page.goto(url);
  const sealed=await page.evaluate(async ({pass,total})=>{
    const {data,key,salt}=await vaultCore.newVault(pass);
    const id=crypto.randomUUID(), sourceID=crypto.randomUUID();
    const review="The following is the Codex agent history added since your last approval assessment.\n"+
      ">>> ROOT CONVERSATION START\nuser: Reconcile payroll and budget expenses.\n<<< ROOT CONVERSATION END";
    data.sources=[{id:sourceID,name:"Codex",path:"Fixture folder",kind:"codex"}];
    data.projects=[{id,name:"Orchard revisited",description:"Reopening work"}];
    data.records=Array.from({length:total},(_,i)=>({
      id:"row-"+i,sourceID,sourceName:"Codex",relativePath:"fixture.jsonl",role:"user",
      timestamp:Date.UTC(2026,5,1,12,i),text:i===0 ? review : i===1 ? "We chose Friday for release." : "Example "+i+"."
    }));
    data.recordProjects={"row-0":[id]};
    return vaultCore.sealVault(data,key,salt,'<template id="vault-payload"></template>');
  },{pass,total});
  const open=async()=>{
    await page.goto(url);
    await page.selectOption("#action","open");
    await page.setInputFiles("#vault-file",{name:"index.html",mimeType:"text/html",buffer:Buffer.from(sealed)});
    await unlock();
  };
  const unlock=async()=>{
    await page.fill("#passphrase",pass);
    await page.click("#authenticate-button");
    await page.locator(".ct-review-place").waitFor();
  };
  const resume=async()=>{
    await page.selectOption("#action","resume");
    await unlock();
  };
  const save=async name=>{
    const download=page.waitForEvent("download");
    await page.click("#save");
    const filename=path.join(folder,edition+"-"+name+".html");
    await (await download).saveAs(filename);
    return filename;
  };
  const held=()=>page.waitForFunction(()=>typeof window.finishTask==="function");
  const release=async()=>page.evaluate(()=>{
    window.finishTask();
    delete window.finishTask;
    return new Promise(requestAnimationFrame);
  });
  const logCount=async()=>Number((await page.textContent("#inference-log-count")).replaceAll(",",""));
  const savedCounts=async name=>{
    const file=await save(name), html=await fs.readFile(file,"utf8");
    return page.evaluate(async ({pass,html})=>{
      const {data}=await vaultCore.openVault(html,pass);
      return [data.inferenceEvents.length,Object.keys(data.recordTags ?? {}).length];
    },{pass,html});
  };
  await open();
  await page.click(".ct-review-place");
  await page.fill("#ct-next-step","Check the release date");
  await page.click(".ct-save-place");
  await page.locator(".ct-step").waitFor();
  const saved=await save("requested");
  await page.click("#lock");
  for(const mode of ["open","create"]) {
    await page.selectOption("#action",mode);
    assert.ok(await page.locator("#discard-confirmed").evaluate(el=>el.required && !el.checked));
  }
  await resume();
  // A derived cache should not invalidate a downloaded file the user still
  // needs to verify after locking.
  await page.click(".ct-brief");
  await page.locator(".brief-source").first().waitFor();
  await page.click(".brief-close");
  await page.click("#lock");
  await resume();
  await page.setInputFiles("#verify-vault-file",saved);
  await page.locator('#vault-persistence[data-state="verified"]').waitFor();

  await open();
  await page.click("#classification-tab");
  await delayTask(page,"digest");
  await page.click("#enable-inference");
  await held();
  await page.click("#lock");
  await release();
  assert.equal(await page.textContent("#inference-progress"),"");
  await resume();
  await page.click("#classification-tab");
  await page.evaluate(()=>{
    const progress=document.querySelector("#classification-progress");
    const observer=new MutationObserver(()=>{
      if (progress.value>0 && progress.value<progress.max) {
        observer.disconnect();
        document.querySelector("#pause-inference").click();
      }
    });
    observer.observe(progress,{attributes:true,attributeFilter:["value"]});
    document.querySelector("#enable-inference").click();
  });
  await page.locator("#pause-inference").filter({hasText:"Resume"}).waitFor();
  const partial=await logCount();
  assert.ok(partial>0 && partial<total);
  await delayTask(page,"encrypt");
  await page.click("#lock");
  await held();
  await page.evaluate(()=>{
    Object.defineProperty(document,"hidden",{value:true,configurable:true});
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
  });
  assert.ok(await page.isDisabled("#authenticate-button"));
  await release();
  await resume();
  await page.click("#classification-tab");
  assert.equal(await logCount(),partial);
  assert.equal(await page.getAttribute("#vault-persistence","data-state"),"dirty");
  assert.equal(await page.textContent("#inference-state"),"Classification is off.");

  await delayTask(page,"encrypt");
  await page.click("#enable-inference");
  await held();
  await page.click("#lock");
  await release();
  await resume();
  await page.click("#classification-tab");
  assert.match(await page.textContent("#inference-state"),/All imported records/);
  assert.deepEqual(await savedCounts("finished"),[partial+total,total]);

  await open();
  await page.click("#classification-tab");
  await page.evaluate(()=>{
    Object.defineProperty(crypto.subtle,"encrypt",{configurable:true,value() {
      delete crypto.subtle.encrypt;
      return Promise.reject(new Error("Simulated seal error"));
    }});
  });
  await page.click("#enable-inference");
  await page.locator("#inference-progress").filter({hasText:"could not be saved"}).waitFor();
  assert.deepEqual(await savedCounts("retried"),[total,total]);
  await page.click("#lock");
  console.log("PASS",edition,"unverified saves, brief cache, delayed inputs, repeated lock, late classification and seal retry.");
}

// A reviewed message can quote an older turn. The display must identify
// its origin without rewriting the quote, trusting the filename or leaking
// the body of a neighbouring record into the citation control.
async function verifySourceOrigins(page,url,folder,edition) {
  const pass=randomUUID(), filename=path.join(folder,edition+"-review.html");
  const decision="We decided to repair the north glasshouse roof.";
  const body=["The following is the Codex agent history added since your last approval assessment.",
    ">>> ROOT CONVERSATION START","assistant: "+decision,
    "tool: "+"Fictional build log 🌾. ".repeat(140),"user: "+decision,
    "user: "+second,"tool: "+"Synthetic note. ".repeat(60),"<<< ROOT CONVERSATION END"].join("\r\n");
  await page.goto(url);
  const sealed=await page.evaluate(async ({pass,body,practice})=>{
    const {data,key,salt}=await vaultCore.newVault(pass);
    const id=crypto.randomUUID(), other=crypto.randomUUID(), sourceID=crypto.randomUUID();
    data.sources=[{id:sourceID,name:"Local fixture",kind:"codex",path:"Sample logs"}];
    data.projects=[{id,name:"Plant nursery",description:"Glasshouse roof and garden"},
      {id:other,name:"Playground",description:"School crops"}];
    data.recordProjects={direct:[id],other:[other]};
    const record=(id,relativePath,text,n)=>({id,relativePath,text,sourceID,sourceName:"Codex",
      role:"user",timestamp:Date.UTC(2026,5,n,12)});
    const chat="sessions/2026/06/rollout-2026-06-05T12-00-00-000-example-source.jsonl";
    data.records=[
      record("other","garden.jsonl",practice,2),
      record("direct",chat,"I measured the greenhouse soil moisture.",3),
      record("wrapped",chat,body,5)
    ];
    return vaultCore.sealVault(data,key,salt,'<template id="vault-payload"></template>');
  },{pass,body,practice});
  await page.selectOption("#action","open");
  await page.setInputFiles("#vault-file",{name:"index.html",mimeType:"text/html",buffer:Buffer.from(sealed)});
  await page.fill("#passphrase",pass);
  await page.click("#authenticate-button");
  await page.click("#dataset-tab");
  const download=page.waitForEvent("download");
  await page.click("#save"); await (await download).saveAs(filename);
  const inspect=async (where,note,quote)=>{
    const mark=page.locator(where+" mark");
    assert.equal(await mark.textContent(),quote);
    assert.equal(await mark.evaluate(el=>el.parentElement.textContent),body);
    assert.equal(await mark.evaluate(el=>el.previousSibling.textContent.length),body.lastIndexOf(quote));
    assert.match(await page.textContent(note),/Review history.*older/);
    assert.ok(await page.evaluate(({where,note})=>{
      const host=document.querySelector(where), a=host.querySelector("mark").getBoundingClientRect();
      const b=document.querySelector(note).getBoundingClientRect(), c=host.getBoundingClientRect();
      const visible=host.querySelector(".brief-scroll")?.getBoundingClientRect() ?? c;
      return b.top>=c.top && b.bottom<=a.top && a.bottom<=visible.bottom && a.top>=visible.top && c.bottom<=innerHeight+1 &&
        host.scrollWidth<=host.clientWidth+1;
    },{where,note}),"the review note and quote must remain visible together");
  };
  for (const reader of [false,true]) {
    if (reader) {
      await page.goto(pathToFileURL(filename).href);
      await page.fill("#passphrase",pass);
      await page.click("#unlock-button");
    } else await page.click("#home-tab");
    await page.setViewportSize({width:320,height:568});
    await page.fill("#ct-question",'"north glasshouse roof"');
    await page.press("#ct-question","Enter");
    const link=page.locator(".ct-stream > .ct-evidence .ct-claim").filter({hasText:decision}).locator(".ct-cite").first();
    assert.match(await link.textContent(),/Review history/);
    assert.doesNotMatch(await link.textContent(),/Fictional build log|example-source/);
    await link.press("Enter");
    await inspect(".ct-source",".ct-history-note",decision);
    assert.equal(await page.locator(".ct-record .ct-label").filter({hasText:"Review history"}).count(),1);
    await page.click(".ct-close");
    if (reader) {
      await page.click("#dataset-tab");
      await page.selectOption("#brief-project",{label:"Plant nursery"});
      await page.click("#build-brief");
    } else {
      await page.click("#projects-tab");
      await project(page,"Plant nursery").locator(".build-brief").click();
    }
    await page.locator(".brief-item").filter({hasText:decision}).locator(".brief-review").waitFor();
    await page.click(".brief-timeline");
    const row=page.locator(".brief-track .brief-item").filter({hasText:decision});
    assert.match(await row.locator(".brief-date").textContent(),/Review date/);
    await row.locator(".brief-source").click();
    await inspect(".brief-context",".brief-history-note",decision);
    await page.locator(".brief-path summary").press("Enter");
    await page.locator(".brief-path[open] .brief-file").waitFor();
    assert.match(await page.textContent(".brief-file"),/example-source\.jsonl/);
    assert.equal(await page.locator(".brief-context h3").filter({hasText:"Review history"}).count(),1);
    await page.click(".brief-close");
    await page.click("#discover-projects");
    await page.click(".discovery-run");
    await page.locator(".discovery-summary").filter({hasText:"drip irrigation"}).first().click();
    const examples=page.locator(".discovery-topic[open] .discovery-example");
    assert.equal(await examples.locator(".brief-review").count(),1);
    await examples.filter({hasText:second}).locator(".brief-source").click();
    await inspect(".brief-context",".brief-history-note",second);
    await lock(page);
    assert.equal(await page.locator(".ct-history-note, .brief-review, .brief-history-note").count(),0);
  }
  console.log("PASS",edition,"and saved reader show the review date, exact quoted turn and neighbouring roles in Home, briefs, timeline and discovery.");
}

async function verifyDatasetSearch(page,url,folder,edition) {
  const pass=randomUUID(), filename=path.join(folder,edition+"-search.html");
  const pathName="source-only-folder.jsonl";
  const phrase="Alder Cafe\u0301";
  const deep="📱 before \r\n"+"x ".repeat(1055)+
    Array.from({length:17},(_,n)=>phrase+" "+(n+1)+"\n"+"Later notes. ".repeat(17)).join("\n");
  await page.setViewportSize({width:1180,height:810});
  await page.goto(url);
  const sealed=await page.evaluate(async ({pass,pathName,phrase,deep})=>{
    const {data,key,salt}=await vaultCore.newVault(pass);
    const id=crypto.randomUUID(), sourceID=crypto.randomUUID();
    const secondary=crypto.randomUUID();
    data.sources=[{id:sourceID,name:"Synthetic Codex",kind:"codex",path:"Fixture folder"},
      {id:secondary,name:"Synthetic Codex alternate",kind:"codex",path:"Fixture folder two"}];
    data.projects=[{id,name:"Marigold Plan",description:"Sample project"}];
    data.recordProjects={"row-4":[id]};
    data.recordTags={"row-891":["Finance"]};
    data.manualTopics={"row-891":[]};
    data.inferenceEvents=Array.from({length:4},()=>({
      id:crypto.randomUUID(),recordID:"row-891",projectNames:[],tags:["Design"],
      inputTokens:12,timestamp:Date.UTC(2026,5,1)
    }));
    data.records=Array.from({length:3211},(_,i)=>{
      if (i<891) data.recordTags["row-"+i]=[];
      else if (i>=892 && i<2000) data.recordTags["row-"+i]=["Finance"];
      if (i===892) data.recordTags["row-"+i]=["Finance","Finance","Learning"];
      const thread=i<=60 || [1000,1100,1300].includes(i);
      const prefix=[1,2,53,1000,1100,1300].includes(i) ? "Ember ledger "+i+". " : "";
      let text=prefix+(i===0 ? deep : i<117 ? phrase+" note "+i+"." :
        i>=1700 && i<1817 ? "User feedback "+i : "Fixture "+i+".");
      if ((i>=300 && i<599) || [5,52,117,118,891,1000].includes(i)) {
        const header=i===5 ? "  " : i===52 ? "The following is the Codex agent conversation history.\n"+"x".repeat(1110)+"\n" :
          "The following is the Codex agent history added since your last approval assessment.\n";
        text=header+">>> ROOT CONVERSATION START\r\nuser: "+text+"\r\nassistant: Understood.\r\n<<< ROOT CONVERSATION END";
      }
      if (i===119) text="Instructions for history:hide or history:notes.\n>>> ROOT CONVERSATION START\nLiteral marker.";
      return {id:"row-"+i,sourceID:i===2 ? secondary : sourceID,
        sourceName:i===2 ? "Synthetic Codex alternate" : "Synthetic Codex",
        role:i<1065 ? "user" : i<3210 ? "assistant" : "transcript",
        relativePath:i===117 ? pathName : i===118 ? "Alder Café.md" : i===4 ? "plan.md" :
          thread ? "thread.jsonl" : "note-"+(i%102)+".jsonl",
        timestamp:Date.UTC(2026,5,1,12,i),text};
    });
    return vaultCore.sealVault(data,key,salt,'<template id="vault-payload"></template>');
  },{pass,pathName,phrase,deep});
  await page.selectOption("#action","open");
  await page.setInputFiles("#vault-file",{name:"index.html",mimeType:"text/html",buffer:Buffer.from(sealed)});
  await page.fill("#passphrase",pass);
  await page.click("#authenticate-button");
  await page.click("#dataset-tab");
  const download=page.waitForEvent("download");
  await page.click("#save");
  await (await download).saveAs(filename);
  for (const reader of [false,true]) {
    if (reader) {
      await page.goto(pathToFileURL(filename).href);
      await page.fill("#passphrase",pass);
      await page.click("#unlock-button");
      await page.click("#dataset-tab");
    }
    const list=reader ? "#record-list" : "#results", detail=reader ? "#message-text" : "#detail-text";
    const results=page.locator(list+" button"), first=results.first();
    async function count(n){
      const shown=await page.textContent(reader ? "#search-count" : "#empty");
      assert.equal(shown.split(" ")[0],n.toLocaleString("en-US"));
    }
    const shot=async name=>{
      if (process.env.BYMYSELF_DATASET_SCREENS && edition==="portable")
        await page.screenshot({path:path.join(process.env.BYMYSELF_DATASET_SCREENS,(reader?"reader-":"app-")+name+".png")});
    };
    assert.equal(await page.textContent("#matching-conversations"),"107 conversations");
    // The current distribution counts the latest effective tags in the
    // whole Dataset, ignoring stale evaluations and the active filters.
    const card=topic=>page.locator('#current-topic-grid button[data-topic="'+topic+'"]');
    const openTopics=async()=>{
      if (!reader) await page.click("#classification-tab");
      await page.locator("#current-topics summary").press("Enter");
      await card("Finance").waitFor();
    };
    await page.fill("#search","history:only role:assistant");
    await page.selectOption("#search-topic","Unclassified");
    await page.selectOption("#search-scope","messages");
    await page.check("#only-corrections");
    if (reader) await page.selectOption("#source",{index:2});
    await openTopics();
    assert.equal(await page.locator("#current-topic-grid button").count(),4);
    assert.equal(await card("Design").count(),0);
    assert.equal(await card("Finance").locator("strong").textContent(),"1,108");
    assert.equal(await card("Learning").locator("strong").textContent(),"1");
    assert.equal(await card("Unclassified").locator("strong").textContent(),"892");
    assert.equal(await card("Not evaluated").locator("strong").textContent(),"1,211");
    await shot("topics");
    await page.setViewportSize({width:320,height:720});
    await page.locator("#current-topics").scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await shot("topic-narrow");
    await card("Finance").press("Enter");
    assert.equal(await page.evaluate(()=>document.activeElement.id),"search-topic");
    assert.equal(await page.getAttribute("#dataset-tab","aria-pressed"),"true");
    assert.equal(await page.inputValue("#search-topic"),"Finance");
    assert.equal(await page.inputValue("#search"),"");
    assert.equal(await page.inputValue("#search-scope"),"all");
    assert.ok(!(await page.isChecked("#only-corrections")));
    if (reader) assert.equal(await page.inputValue("#source"),"");
    await count(1108);
    await page.setViewportSize({width:1180,height:810});
    await openTopics();
    await card("Unclassified").click();
    await count(892);
    await openTopics();
    await card("Not evaluated").click();
    await count(1211);
    await page.click("#clear-search");
    const historyTally=()=>page.textContent("#matching-histories");
    assert.equal(await historyTally(),"305 review histories");
    await page.selectOption("#search-history","only");
    await count(305);
    assert.match(await first.innerText(),/Review history/);
    await first.click();
    assert.match(await page.textContent(reader ? "#message-title" : "#detail-title"),/Review history/);
    assert.match(await page.textContent(detail),/>>> ROOT CONVERSATION START/);
    await page.fill("#search",'role:user history:only topic:Unclassified “alder café”');
    await count(2);
    assert.equal(await historyTally(),"2 review histories");
    await first.click();
    await page.click(reader ? "#open-conversation" : "#read-conversation");
    assert.equal(await page.textContent("#conversation-hit-position"),"Conversation hit 1 of 2");
    await page.click("#conversation-hit-next");
    assert.equal(await page.textContent("#conversation-hit-position"),"Conversation hit 2 of 2");
    assert.ok(await page.locator((reader ? "#thread-messages" : "#project-conversation-messages")+" mark").evaluate(
      m=>m.nextSibling.textContent.startsWith(" note 52.") && m.closest("li").textContent.includes("Review history")));
    await page.click(reader ? "#close-thread" : "#project-conversation-close");
    await page.fill("#search","history:hide");
    assert.equal(await results.count(),0);
    assert.match(await page.textContent("#search-applied"),/conflict/);
    await page.click("#clear-search");
    assert.equal(await page.inputValue("#search-history"),"any");
    for (const [field,left,right] of [
      ["Role","role:assistant","role:user"],
      ["Topic","topic:Finance","topic:Unclassified"],
      ["Record type","history:hide","history:only"]
    ]) {
      for (const query of [left+" "+right,right+" "+left+" "+right]) {
        await page.fill("#search",query);
        assert.equal(await results.count(),0);
        assert.ok((await page.textContent("#search-applied")).startsWith(field+" filters conflict"));
        assert.equal(await historyTally(),"");
        assert.equal(await page.textContent(detail),"");
      }
    }
    await page.fill("#search","role:user role:any role:USER history:only history:ONLY topic:any");
    await count(305);
    assert.equal(await historyTally(),"305 review histories");
    await page.fill("#search","topic:unevaluated topic:not-evaluated topic:any");
    await count(1211);
    await page.fill("#search","history:notes");
    await count(1);
    await page.fill("#search",'history:hide "history:hide"');
    await count(1);
    assert.equal(await historyTally(),"0 review histories hidden");
    await page.fill("#search","history:only source-only");
    await count(1);
    assert.equal(await historyTally(),"1 review history");
    assert.match(await first.innerText(),/File · source-only/);
    await page.fill("#search","history:hide source-only");
    assert.equal(await results.count(),0);
    assert.equal(await historyTally(),"1 review history hidden");
    assert.match(await page.textContent("#empty"),/Remove history:hide/);
    await page.fill("#search","source-only");
    await page.selectOption("#search-history","hide");
    assert.equal(await results.count(),0);
    assert.match(await page.textContent("#empty"),/Choose All records/);
    await page.selectOption("#search-history","any");
    await count(1);
    await page.fill("#search","role:user History:Hide");
    await count(760);
    assert.equal(await historyTally(),"305 review histories hidden");
    await page.fill("#search","history:hide topic:Unclassified role:user");
    await count(588);
    assert.equal(await historyTally(),"304 review histories hidden");
    await page.setViewportSize({width:320,height:720});
    await page.click("#clear-search");
    await page.selectOption("#search-history","hide");
    await count(2906);
    await page.locator("#search-role").scrollIntoViewIfNeeded();
    await shot("history-filter");
    await page.locator("#search-tips summary").press("Enter");
    assert.ok(await page.isVisible("#history-help"));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.locator("#matching-histories").scrollIntoViewIfNeeded();
    await shot("history");
    await page.click("#clear-search");
    assert.ok(!(await page.isVisible("#history-help")));
    await page.setViewportSize({width:1180,height:810});
    await page.fill("#search","user");
    await count(1182);
    await page.selectOption("#search-scope","messages");
    await count(422);
    await page.selectOption("#search-history","hide");
    await count(117);
    await page.click("#clear-search");
    await page.selectOption("#search-role","user");
    await count(1065);
    assert.equal(await page.textContent("#matching-conversations"),"107 conversations");
    await page.selectOption("#search-topic","Unclassified");
    await count(892);
    await page.check("#only-corrections");
    await count(1);
    assert.equal(await historyTally(),"1 review history");
    assert.equal(await page.textContent("#matching-conversations"),"1 conversation");
    await page.click("#clear-search");
    assert.ok(!(await page.isChecked("#only-corrections")));
    await page.selectOption("#search-topic","Not evaluated");
    await count(1211);
    await page.selectOption("#search-role","transcript");
    await count(1);
    await page.click("#clear-search");
    await page.fill("#search","Finance");
    await count(1108);
    assert.match(await first.innerText(),/Topic · Finance/);
    await page.fill("#search","Marigold");
    await count(1);
    assert.match(await first.innerText(),/Project · Marigold/);
    await first.click();
    assert.equal(await page.textContent("#search-hit-position"),"Project · Marigold Plan");
    assert.equal(await page.locator(detail+" mark").count(),0);
    await page.fill("#search","source-only");
    await count(1);
    assert.match(await first.innerText(),/File · source-only/);
    await page.fill("#search","Synthetic Codex");
    await count(3211);
    assert.match(await first.innerText(),/Source · Synthetic Codex/);
    await page.fill("#search","assistant");
    await count(2450);
    await page.selectOption("#search-history","hide");
    await count(2145);
    assert.match(await first.innerText(),/Role · assistant/);
    await page.click("#clear-search");
    await page.fill("#search","alder cafe");
    await count(118);
    await page.selectOption("#search-scope","messages");
    await count(117);
    await page.click("#clear-search");
    await page.fill("#search",'role:user topic:Unclassified “alder café”');
    await count(117);
    assert.equal(await first.locator("mark").textContent(),phrase);
    assert.ok((await first.innerText()).length<390);
    await first.click();
    assert.equal(await page.textContent(detail),deep);
    const visible=async ordinal=>{
      assert.equal(await page.textContent("#search-hit-position"),"Match "+ordinal+" of 17");
      const target=page.locator(detail+" mark");
      assert.equal(await target.textContent(),phrase);
      assert.ok(await target.evaluate((mark,n)=>{
        const pre=mark.parentElement.getBoundingClientRect(),r=mark.getBoundingClientRect();
        return r.top>=pre.top-1 && r.bottom<=pre.bottom+1 && r.top>=0 && r.bottom<=innerHeight && mark.nextSibling.textContent.startsWith(" "+n+"\n");
      },ordinal),"the selected passage must remain visible in the message");
    };
    await visible(1);
    assert.ok(await page.isDisabled("#search-hit-prev"));
    await shot("first");
    for(let hit=2;hit<=17;hit++) await page.click("#search-hit-next");
    await visible(17);
    assert.ok(await page.isDisabled("#search-hit-next"));
    await page.click("#search-hit-prev");
    await visible(16);
    await page.setViewportSize({width:320,height:720});
    await page.click("#search-hit-prev");
    await visible(15);
    await shot("narrow");
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.setViewportSize({width:1180,height:810});
    await page.fill("#search",'"alder café"');
    await count(117);
    if (!reader) {
      await page.click("#spatial-mode");
      assert.equal(await page.locator(".spatial-card[aria-current=true] mark").textContent(),phrase);
      await page.click(".spatial-card[aria-current=true]");
      await visible(1);
      await page.click("#list-mode");
    }
    const openThread=reader ? "#open-conversation" : "#read-conversation";
    const closeThread=reader ? "#close-thread" : "#project-conversation-close";
    const marker=page.locator((reader ? "#thread-messages" : "#project-conversation-messages")+" mark");
    await first.click();
    await page.click("#search-hit-next");
    await page.click(openThread);
    assert.equal(await page.textContent("#conversation-hit-position"),"Conversation hit 2 of 75");
    assert.equal(await marker.textContent(),phrase);
    await page.click(closeThread);
    await visible(2);
    await page.fill("#search",'role:user topic:Unclassified "Ember ledger"');
    await count(3);
    await first.click();
    await page.click(openThread);
    assert.equal(await page.textContent("#conversation-hit-position"),"Conversation hit 1 of 2");
    const source=page.locator(reader ? "#thread-source" : "#project-conversation-origin");
    assert.match(await source.textContent(),/Synthetic Codex · thread.jsonl/);
    assert.equal(await marker.textContent(),"Ember ledger");
    await page.click("#conversation-hit-next");
    assert.equal(await page.textContent("#conversation-hit-position"),"Conversation hit 2 of 2");
    assert.ok(await page.isDisabled("#conversation-hit-next"));
    assert.ok(await marker.evaluate(el=>el.nextSibling.textContent.startsWith(" 53.")));
    await shot("conversation");
    const nextPage=reader ? "#thread-next" : "#project-conversation-next";
    await page.click(nextPage);
    assert.ok(await page.isVisible("#conversation-hit-jump"));
    await page.click("#conversation-hit-jump");
    assert.ok(await marker.evaluate(el=>el.nextSibling.textContent.startsWith(" 53.")));
    await page.setViewportSize({width:320,height:620});
    await page.click("#conversation-hit-prev");
    assert.ok(await marker.evaluate(el=>el.nextSibling.textContent.startsWith(" 1.")));
    assert.ok(await marker.evaluate(el=>{
      const box=el.getBoundingClientRect(),list=el.closest("ol").getBoundingClientRect();
      return box.top>=list.top-1 && box.bottom<=list.bottom+1 && box.left>=0 && box.right<=innerWidth;
    }));
    await shot("thread-mobile");
    await page.click(closeThread);
    await page.setViewportSize({width:1180,height:810});
    assert.equal(await page.inputValue("#search"),'role:user topic:Unclassified "Ember ledger"');
    assert.ok((await page.textContent(detail)).includes("Ember ledger 1."));
    await page.fill("#search","role:assistant");
    await page.selectOption("#search-role","user");
    assert.equal(await results.count(),0);
    assert.match(await page.textContent("#search-applied"),/conflict/);
    await page.click("#clear-search");
    await page.fill("#search","topic:unclassified");
    await count(892);
    await page.fill("#search","role:user “Ember ledger”");
    await page.selectOption("#search-history","hide");
    await count(3);
    assert.equal(await historyTally(),"1 review history hidden");
    await first.click();
    await page.click(openThread);
    assert.equal(await page.textContent("#conversation-hit-position"),"Conversation hit 1 of 2");
    await page.dispatchEvent("#lock","click");
    assert.equal(await marker.count(),0);
    assert.equal(await source.textContent(),"");
    assert.equal(await page.textContent("#conversation-hit-position"),"");
    assert.equal(await page.inputValue("#search"),"");
    assert.equal(await page.inputValue("#search-role"),"any");
    assert.equal(await page.inputValue("#search-topic"),"any");
    assert.equal(await page.inputValue("#search-history"),"any");
    assert.equal(await historyTally(),"");
    assert.equal(await page.textContent("#search-applied"),"");
    assert.equal(await page.textContent("#matching-conversations"),"");
    assert.equal(await page.textContent("#current-topic-grid"),"");
    assert.equal(await page.textContent("#current-topic-note"),"");
    assert.equal(await page.locator("#current-topics[open]").count(),0);
    assert.equal(await page.textContent("#search-hit-position"),"");
    assert.equal(await page.locator(detail+" mark").count(),0);
    assert.equal(await results.count(),0);
  }
  console.log("PASS",edition,"and saved reader, 3,211 fictional rows, exact roles and topics, 305 review histories, conflicting selectors, 117 phrase matches, 17 deep passages and scoped cross-page conversation hits.");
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
  // Exercise the install fallback and download path without native dialogs.
  await page.addInitScript(() => {
    Object.defineProperty(window, "showSaveFilePicker", { value: undefined });
    Object.defineProperty(window, "showOpenFilePicker", { value: undefined });
  });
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
    if (model) assert.ok(!html.includes(model), "A model path was embedded in the saved HTML.");
    for (const secret of [password, practice, revised, outside, "Community beds"]) assert.ok(!html.includes(secret));
    await verifyDiscovery(page);
    await lock(page);
    // A transient installation cannot follow the user into the next session.
    await page.click("#explore-sample");
    await page.click("#classification-tab");
    await page.selectOption("#classification-engine", "qwen");
    assert.ok(await page.isDisabled("#classify-one"));
    await page.click("#exit-sample");

    await page.setViewportSize({ width: 375, height: 740 });
    await page.goto(pathToFileURL(saved).href);
    await page.fill("#passphrase", "wrong test password");
    await page.click("#unlock-button");
    await page.locator("#unlock-status").filter({ hasText: /incorrect/ }).waitFor();
    await page.fill("#passphrase", password);
    await page.click("#unlock-button");
    await page.click("#dataset-tab");
    await inspectClassification(page, true);
    await page.click("#dataset-tab");
    await verifyBrief(page, true);
    await verifyDiscovery(page);
    await lock(page);
    await page.fill("#passphrase", password);
    await page.click("#unlock-button");
    await page.locator("#unlocked").waitFor();
    assert.ok(await page.isDisabled("#reader-one"));
    await lock(page);
    if (model && edition === "portable") {
      await verifyModelLink(context, pathToFileURL(path.resolve(filename)).href, errors);
    }
    await verifyActivityHistory(page,pathToFileURL(path.resolve(filename)).href,folder,edition);
    await verifyCorrections(page,pathToFileURL(path.resolve(filename)).href,folder,edition);
    await verifySaveRaces(page,pathToFileURL(path.resolve(filename)).href,folder,edition);
    await verifySourceOrigins(page,pathToFileURL(path.resolve(filename)).href,folder,edition);
    await verifyDatasetSearch(page,pathToFileURL(path.resolve(filename)).href,folder,edition);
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
