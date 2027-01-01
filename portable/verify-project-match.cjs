"use strict";

// node portable/verify-project-match.cjs PORTABLE_HTML DESKTOP_RENDERER_HTML
// Tests generate their own fictional conversations and encrypted session.
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const {tmpdir}=require("node:os");
const {randomUUID}=require("node:crypto");
const {pathToFileURL}=require("node:url");
const {chromium}=require("playwright");
const model=process.env.BYMYSELF_TEST_NARRATIVE_MODEL;
const capture=process.env.BYMYSELF_MATCH_SCREENS;
const name="Juniper Lighthouse";
const terms="lantern retrofit, coastline beacon";
const forbidden="weather desk";
const first="Juniper Lighthouse needs a lantern retrofit before the Coast Guard inspection.";
const second="Order clean optics for the Juniper Lighthouse lantern retrofit.";
const later="Install the Juniper Lighthouse coastline beacon by Friday.";
const title="Lighthouse optics and lantern restoration for the coastal navigation team.";
const row=(p,words)=>p.locator(".pm-result").filter({hasText:words});
const file=(filename,texts)=>({name:filename+".json",mimeType:"application/json",
  buffer:Buffer.from(JSON.stringify(texts.map(text=>({text,role:"user"}))))});
const scripts=[
  file("optics",["Older shipping labels.",first,"Keep this separate quotation <b>unchanged</b>."]),
  file("order",[second]),file("schedule",[later]),file("weather",["Juniper Lighthouse notes for the weather desk."]),
  file("other",["Please improve the typography in a reading application."])
];
const openMatch=async(p,reader=false)=>{
  await p.click(reader?"#reader-project-match":"#projects-list .project-match-open");
  await p.locator("#match-mode").waitFor();
};
async function prepare(p,password,files=scripts) {
  await p.fill("#passphrase",password);
  await p.fill("#confirm",password);
  await p.click("#authenticate-button");
  await p.click("#dataset-tab");
  await p.selectOption("#source-kind","genericFolder");
  await p.setInputFiles("#transcripts",files);
  await p.click("#import");
  await p.locator("#status").filter({hasText:"Imported"}).waitFor();
  await p.click("#projects-tab");
  await p.fill("#project-name",name);
  await p.fill("#project-description",title);
  await p.click("#project-save");
  await p.locator("#projects-list .project-match-open").waitFor();
}
async function shot(p,edition,suffix) {
  if (capture) {
    await fs.mkdir(capture,{recursive:true});
    await p.screenshot({path:path.join(capture,edition+"-"+suffix+".png"),animations:"disabled"});
  }
}
async function fits(p) {
  assert.ok(await p.locator("#project-match").evaluate(root=>
    [root, ...root.querySelectorAll(".pm-main,.brief-scroll,.pm-footer,.pm-fields,.pm-result,.brief-toolbar")]
      .every(n=>n.scrollWidth<=n.clientWidth+1)),"Project controls must fit at narrow widths");
}
async function scan(p) {
  await p.click(".pm-scan");
  await p.locator(".pm-apply").waitFor();
}
async function apply(p) {
  await p.click(".pm-apply");
  await p.locator("#project-match .brief-close").filter({hasText:"Done"}).waitFor();
  await p.click("#project-match .brief-close");
}
async function workflows(p,edition,url,folder) {
  const password=randomUUID();
  const saved=path.join(folder,edition+".html");
  await p.goto(url);
  await p.click("#explore-sample");
  await p.click("#dataset-tab");
  await p.click("#sample-match");
  await scan(p);
  const qa=row(p,"older phone").first();
  await qa.locator("select").selectOption("include");
  await apply(p);
  await p.click("#sample-match");
  await scan(p);
  assert.equal(await p.locator(".pm-result").filter({hasText:"older phone"}).count(),0);
  await p.click(".pm-lock");
  await prepare(p,password);
  await openMatch(p);
  assert.equal(await p.inputValue("#match-mode"),"assisted");
  await p.selectOption("#match-mode","automatic");
  assert.ok(await p.isDisabled(".pm-scan"));
  await p.check(".pm-auto-consent");
  assert.ok(await p.isDisabled(".pm-scan"),"Auto must require local weights");
  await p.selectOption("#match-mode","manual");
  assert.ok(await p.isHidden(".pm-qwen"));
  await p.fill("#match-keywords",terms);
  await p.fill("#match-exclusions",forbidden);
  await p.setViewportSize({width:320,height:568});
  await fits(p);
  await shot(p,edition,"manual");
  await scan(p);
  await fits(p);
  assert.equal(await p.locator(".pm-result").count(),3);
  assert.doesNotMatch(await p.textContent(".pm-results"),/weather desk/);
  const one=row(p,"Coast Guard"), two=row(p,"Order clean optics");
  assert.equal(await one.count(),1);
  assert.equal(await two.count(),1);
  const quote=await one.locator("blockquote").textContent();
  await one.locator(".brief-source").press("Enter");
  const marked=p.locator("#project-match mark");
  assert.equal(await marked.textContent(),quote);
  assert.ok(first.includes(quote));
  assert.equal(await p.locator("#project-match b").count(),0);
  assert.match(await p.textContent("#project-match .brief-context"),/Older shipping labels/);
  await fits(p);
  await shot(p,edition,"source-narrow");
  await p.keyboard.press("Escape");
  await one.locator("select").selectOption("include");
  await two.locator("select").selectOption("exclude");
  await p.setViewportSize({width:1120,height:840});
  await fits(p);
  await shot(p,edition,"decisions");
  await apply(p);
  assert.match(await p.textContent("#projects-list"),/1 included conversation/);
  await p.locator("#projects-list button").filter({hasText:"Manage conversations"}).click();
  const record=id=>p.locator("#project-evidence-entries > li").filter({hasText:id});
  assert.equal(await record("optics.json").getByText("Remove",{exact:true}).count(),1);
  assert.equal(await record("order.json").getByText("Reset decision",{exact:true}).count(),1);
  await openMatch(p);
  assert.equal(await p.inputValue("#match-keywords"),terms);
  assert.equal(await p.inputValue("#match-exclusions"),forbidden);
  await p.selectOption("#match-mode","assisted");
  if(await p.isChecked(".pm-qwen"))await p.uncheck(".pm-qwen");
  await scan(p);
  assert.doesNotMatch(await p.textContent(".pm-results"),/Coast Guard|Order clean optics|weather desk/);
  assert.match(await p.textContent(".pm-results"),/coastline beacon/);
  await p.click("#project-match .brief-close");
  assert.equal(await p.locator("#project-match").count(),0);
  const download=p.waitForEvent("download");
  await p.click("#save");
  await (await download).saveAs(saved);
  const html=await fs.readFile(saved,"utf8");
  for(const value of [first,second,name,terms,password])assert.ok(!html.includes(value));
  await p.click("#lock");
  await p.goto(pathToFileURL(saved).href);
  const unlockReader=async()=>{
    await p.fill("#passphrase",password);
    await p.click("#unlock-button");
    await p.click("#dataset-tab");
    await openMatch(p,true);
    assert.equal(await p.inputValue("#match-mode"),"manual");
    assert.equal(await p.inputValue("#match-keywords"),terms);
    await scan(p);
  };
  await unlockReader();
  assert.equal(await p.locator(".pm-result").count(),1);
  assert.match(await p.textContent(".pm-results"),/coastline beacon/);
  await p.setViewportSize({width:320,height:625});
  await fits(p);
  await shot(p,edition,"reader-narrow");
  await p.locator(".pm-choice select").selectOption("include");
  await apply(p);
  await openMatch(p,true);
  await scan(p);
  assert.equal(await p.locator(".pm-result").count(),0);
  await p.click(".pm-lock");
  assert.equal(await p.locator("#project-match").count(),0);
  await unlockReader();
  assert.equal(await p.locator(".pm-result").count(),1,"Reader choices must be session only");
  await p.click(".brief-source");
  await p.dispatchEvent("#lock","click");
  await p.locator("#unlock-button").waitFor();
  assert.equal(await p.locator("#project-match").count(),0);
  assert.equal(await p.locator("mark").count(),0);
  assert.equal(await fs.readFile(saved,"utf8"),html);
  await p.goto(url);
  await p.selectOption("#action","open");
  await p.setInputFiles("#vault-file",saved);
  await p.fill("#passphrase",password);
  await p.click("#authenticate-button");
  await p.click("#projects-tab");
  await openMatch(p);
  await scan(p);
  assert.equal(await p.locator(".pm-result").count(),1);
  await p.click(".pm-lock");
  assert.equal(await p.locator("#project-match").count(),0);
  console.log("PASS "+edition+" project matching, encrypted reopen and session-only reader.");
}

async function qwen(p,edition,url) {
  await p.setViewportSize({width:1170,height:850});
  await p.goto(url);
  await prepare(p,randomUUID(),[file("optic",[first,second])]);
  await openMatch(p);
  await p.fill("#match-keywords",terms);
  await p.check(".pm-qwen");
  const picker=p.waitForEvent("filechooser");
  await p.click("#match-installer .install-model");
  await (await picker).setFiles(model);
  await p.locator("#match-installer .install-state").filter({hasText:/Installed/}).waitFor({timeout:30000});
  await p.check(".pm-broad");
  await p.click(".pm-scan");
  await p.click(".pm-stop");
  assert.match(await p.textContent(".pm-notice"),/stopped/);
  await p.click(".pm-scan");
  await p.click(".pm-activity");
  const prompt=p.locator("#model-activity-dialog .ma-prompt").first();
  await prompt.filter({hasText:name}).waitFor({timeout:120000});
  assert.ok((await prompt.textContent()).includes("Coast Guard"));
  await p.locator("#model-activity-dialog .ma-response").first().filter({hasText:/^(Yes|Maybe|No)$/}).waitFor({timeout:120000});
  await shot(p,edition,"model");
  await p.click(".ma-close");
  await p.locator(".pm-apply").waitFor({timeout:120000});
  assert.equal(await p.locator(".pm-result").count(),1);
  const verdict=await p.textContent(".pm-byline");
  assert.match(verdict,/Qwen · (Related|Unrelated|Unsure)/);
  await apply(p);
  await openMatch(p);
  assert.equal(await p.isChecked(".pm-broad"),true);
  await scan(p);
  assert.match(await p.textContent(".pm-summary"),/0 Qwen calls · 1 reused/);
  await p.click(".pm-again");
  await p.selectOption("#match-mode","automatic");
  assert.ok(await p.isDisabled(".pm-scan"));
  await p.check(".pm-auto-consent");
  await p.click(".pm-scan");
  await p.locator("#project-match .brief-close").filter({hasText:"Done"}).waitFor({timeout:120000});
  const added=await p.textContent(".pm-summary");
  assert.equal(added.includes("1 added"),verdict.startsWith("Strong"));
  await p.click("#project-match .brief-source");
  assert.ok([first,second].includes(await p.textContent("#project-match mark")));
  await p.click("#project-match .brief-back");
  await p.click("#project-match .brief-close");
  await p.click("#model-activity");
  assert.ok((await p.locator(".ma-call").count())>=1);
  assert.match(await p.textContent(".ma-label"),/^(Yes|Maybe|No)$/);
  await p.click(".ma-lock");
  assert.equal(await p.locator("#model-activity-dialog").count(),0);
  assert.equal(await p.locator("#project-match").count(),0);
  assert.equal(await p.locator(".ma-prompt").count(),0);
  console.log("PASS "+edition+" local Qwen project prompts, decisions and stop.");
}

async function main() {
  if(process.argv.length!==4)throw new Error("Expected portable and desktop renderer HTML files.");
  const folder=await fs.mkdtemp(path.join(tmpdir(),"bymyself-project-matching-"));
  const browser=await chromium.launch({executablePath:process.env.BYMYSELF_TEST_CHROMIUM});
  try {
    for (const [index,edition] of ["portable","desktop"].entries()) {
      const context=await browser.newContext({offline:true,acceptDownloads:true,locale:"en-US",serviceWorkers:"block"});
      const unexpected=[];
      context.on("request",request=>{if(!/^(?:file|blob):/.test(request.url()))unexpected.push("External request");});
      const p=await context.newPage();
      p.setDefaultTimeout(10000);
      p.on("pageerror",err=>unexpected.push(err.message));
      await p.addInitScript(()=>{
        Object.defineProperty(window,"showOpenFilePicker",{value:undefined});
        Object.defineProperty(window,"showSaveFilePicker",{value:undefined});
      });
      const url=pathToFileURL(path.resolve(process.argv[2+index])).href;
      try {
        await workflows(p,edition,url,folder);
        if (model) await qwen(p,edition,url);
        assert.deepEqual(unexpected,[]);
      } finally {await context.close()}
    }
  } finally {
    await browser.close();
    await fs.rm(folder,{force:true,recursive:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
