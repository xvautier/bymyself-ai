"use strict";
// Offline exercise of the packaged UI's own acceptance functions. This uses
// synthetic imports and no native bridge. It never issues an OS smoke receipt.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const path = require("node:path");
const {pathToFileURL}=require("node:url");
const {chromium}=require("playwright");
const main=fs.readFileSync(path.join(__dirname,"main.cjs"),"utf8");
const source=main.slice(main.indexOf("async function runPageVerification("), main.indexOf("// Serialized into the sandbox"));
assert.match(source,/async function runPageVerification/);
assert.doesNotMatch(source,/async function runNarrativeVerification/);
const [text,filename]=["fixtureText","fixtureRollout"].map(field=>JSON.parse(main.match(new RegExp('const '+field+' = (".*");'))[1]));
const fixture={text,filename,contents:JSON.stringify({type:"event_msg",payload:{type:"user_message",message:text}})+"\n"};
const pass="bymyself desktop smoke fixture only";
const model=process.env.BYMYSELF_TEST_NARRATIVE_MODEL;
if (!model || !path.isAbsolute(model) || !fs.statSync(model).isFile() || process.argv.length!==3) {
  throw new Error("Set BYMYSELF_TEST_NARRATIVE_MODEL and run node desktop/verify-renderer.cjs DESKTOP_HTML");
}
const narrative=main.slice(main.indexOf("async function runNarrativeVerification("),main.indexOf("function seedVerificationSources("));
assert.match(narrative,/^async function runNarrativeVerification/);
const url=pathToFileURL(path.resolve(process.argv[2])).href;
async function mainTest() {
  const browser=await chromium.launch({executablePath:process.env.BYMYSELF_TEST_CHROMIUM});
  try {
    const context=await browser.newContext({acceptDownloads:true,offline:true,locale:"en-US",timezoneId:"UTC",serviceWorkers:"block"});
    const unexpected=[];
    context.on("request", req=>{ if(!/^(?:blob|file):/.test(req.url())) unexpected.push(req.url()); });
    await context.route(/^https?:/i, route=>route.abort());
    await context.addInitScript(({fixture})=>{
      const paths={codex:["/fictional/.codex/sessions"],documents:["/fictional/Documents"],desktop:["/fictional/Desktop"]};
      const token="only-fictional";
      const fingerprint="b".repeat(64);
      let queue=[];
      window.bymyselfAIHistories=Object.freeze({
        discover:async()=>structuredClone(paths),
        start:async({kinds,approvedPaths,fingerprints})=>{
          if(kinds.length!==2||!kinds.includes("codex")||!kinds.includes("desktop")||approvedPaths.codex[0]!==paths.codex[0]) throw new Error("Invalid synthetic selection");
          queue=fingerprints.includes(fingerprint)?[{unchanged:1,limit:null}]:[
            {kind:"codex",path:paths.codex[0],relativePath:"sessions/2026/11/29/"+fixture.filename,text:fixture.contents,fingerprint},
            {unchanged:0,limit:null}];
          return token;
        },
        next:async key=> key===token?queue.shift()??null:null,
        cancel:async()=>{queue=[];}
      });
    },{fixture});
    const page=await context.newPage();
    const evaluate=(...args)=>page.evaluate("("+source+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    page.on("pageerror",e=>unexpected.push(e.message));
    page.on("console",m=>{if(m.type()==="error"&&!m.text().includes("Content Security Policy"))console.log("renderer",m.text().slice(0,150));});
    try {
      await page.goto(url);
      let out;
      page.once("download",download=>{out=download;});
      const initial=await evaluate(pass, fixture);
      console.log("Initial verification",initial);
      for(const key of ["continuityHomeVerified","conversationalSearchVerified","continuityCitationVerified","suggestionReviewVerified","reviewedHandoffVerified","sampleLibraryVerified","networkBlocked"]) assert.equal(initial[key],true);
      assert.equal(initial.processedRecords,121);
      const download=out||await page.waitForEvent("download",{timeout:5000});
      assert.equal(download.suggestedFilename(),"index.html");
      const chunks=[];
      for await(const chunk of await download.createReadStream()) chunks.push(chunk);
      const saved=Buffer.concat(chunks).toString("utf8");
      assert.ok(!saved.includes(text) && !saved.includes(pass));
      assert.match(saved,/<title>bymyself.ai · Your Professional Dataset<\/title>/);
      await download.delete();
      await page.goto("about:blank");
      await page.goto(url);
      const reopened=await evaluate(pass,fixture,saved);
      console.log("Reopen verification",reopened);
      assert.equal(reopened.readyForModel,true);
      assert.equal(reopened.checkpointReopenVerified,true);
      assert.equal(await page.locator("#brief-dialog[open] input.brief-model[type=file]").count(),1);
      await page.setInputFiles("#brief-dialog[open] input.brief-model[type=file]",model);
      assert.equal(await page.evaluate("("+narrative+")()"),true);
      assert.equal(await page.locator("#home-panel > *, .ct-dialog, #brief-dialog[open]").count(),0);
      assert.deepEqual(unexpected,[]);
      console.log("PASS desktop renderer, encrypted reopen, cited Qwen narrative, cross-project discovery, lock and zero network requests.");
    } catch (e) {
      console.error("Unexpected",unexpected);
      console.error(await page.locator(".ct-alert,.ct-content,.ct-error,#status,#inference-state,.brief-model-status,.brief-stats").allTextContents().then(lines=>lines.map(x=>x.slice(0,180))));
      throw e;
    }
    await context.close();
  } finally { await browser.close(); }
}
mainTest().catch(e=>{console.error(e);process.exitCode=1});
