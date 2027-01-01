"use strict";

// Invoked by the continuityVaultInterchange Swift test. Only encrypted
// documents cross stdin/stdout. No browser, packages or user files required.
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const scripts = ["ProjectMembership", "ProjectBriefEngine", "ContinuityEngine", "Continuity"]
  .map(name => readFileSync(join(__dirname, "../Sources/BYMYSELFCore/Resources", name + ".js"), "utf8"));
scripts.push(readFileSync(join(__dirname, "core.js"), "utf8"));
const { vaultCore, Continuity, ContinuityEngine } = vm.runInNewContext(
  scripts.join("\n") + "\n({vaultCore, Continuity, ContinuityEngine})",
  { crypto: webcrypto, TextEncoder, TextDecoder, Uint8Array, atob, btoa });
const prefix = "📱 Cafe\u0301 QA notes.\r\n";
const pass = process.env.BYMYSELF_TEST_PASSPHRASE;

async function interchange(mode) {
  assert.ok(pass && ["create", "verify"].includes(mode));
  const writing = mode === "create";
  const vault = writing ? await vaultCore.newVault(pass) : await vaultCore.openVault(readFileSync(0, "utf8"), pass);
  let data = writing ? Continuity.sample() : vault.data;
  const projectID = data.projects[0].id;
  const text = prefix + "The older phone still needs a second test.";
  const [message] = vaultCore.parseFile(text, "genericFolder", ".md").messages;
  const recordID = await vaultCore.recordID(message.sourceKind, "device-tests.md", message);
  const importAnchor = await vaultCore.recordID(message.sourceKind, "device-tests.md", {...message,text:""});
  if (writing) {
    const sourceID = webcrypto.randomUUID();
    data.sources.push({ id: sourceID, name: "QA notes", kind: message.sourceKind, path: "Files selected in BYMYSELF.ai Portable" });
    data.records = data.records.map(r => r.relativePath !== "device-tests.md" ? r : r.id === "orchard-2"
      ? { ...r, sourceID, id: recordID, importAnchor, text, timestamp: message.timestamp } : { ...r, sourceID });
    data.recordTags={ [recordID]:["Finance"] };
    data.manualTopics={ [recordID]:["Engineering","Data"], "orchard-1":[] };
    const ideas = ContinuityEngine.home(data).suggestions;
    const qa = ideas.find(s => s.projectID === projectID);
    data = Continuity.accept(data, qa, [qa.conversations[0].key], qa.name).data;
    data = Continuity.dismissed(data, ideas.find(s => s.name === "Compass"));
    const prior=ContinuityEngine.ask(data,"What still needs testing?",{projectID});
    Continuity.bind(data,projectID,prior.claims);
    const jump=prior.claims.find(c=>c.sources[0].recordID===recordID).sources[0];
    data=await Continuity.savePlace(data,projectID,"Check spare phone 7C",jump);
    data.continuity.checkpoints[projectID.toLowerCase()].reviewedAt=1810000000125;
  }
  const { projects: [p], suggestions } = ContinuityEngine.home(data);
  await Continuity.restorePlaces(data,[p],new AbortController().signal);
  assert.ok(p.resume);
  const saved=p.resume.sources[0];
  const exact=Continuity.resolve(data,projectID,saved);
  assert.ok(exact);
  assert.equal(saved.quote,writing ? "The older phone still needs a second test." :
    "We moved the mobile release to Monday because offline sync failed on older phones.");
  assert.equal(exact.record.text.slice(saved.start,saved.end),saved.quote);
  const key = projectID.toLowerCase();
  assert.equal(projectID, writing ? key : key.toUpperCase());
  assert.deepEqual(Object.keys(data.continuity.checkpoints), [key]);
  assert.ok(data.projectEvidenceOverrides[key]);
  assert.equal(suggestions.some(s => s.name === "Compass"), !writing);
  assert.equal(p.nextStep, writing ? "Check spare phone 7C" : "Confirm device 9D");
  assert.deepEqual([p.added, p.changed, p.removed], writing ? [0, 0, 0] : [1, 1, 1]);
  const answer = ContinuityEngine.ask(data, writing ? "What still needs testing?" : "What changed since my last review?", { projectID });
  Continuity.bind(data, projectID, answer.claims);
  const cite = answer.claims.find(c => c.sources[0].recordID === recordID).sources[0];
  const passage = Continuity.resolve(data, projectID, cite);
  assert.equal(passage.record.sourceID, data.sources[0].id);
  assert.equal(passage.record.importAnchor, importAnchor);
  assert.equal(cite.start, prefix.length);
  assert.equal(cite.quote, writing ? "The older phone still needs a second test." : "The older phone still needs a third test.");
  assert.equal(passage.record.text.slice(cite.start, cite.end), cite.quote);
  if (writing) {
    const encrypted = await vaultCore.sealVault(data, vault.key, vault.salt, '<template id="vault-payload"></template>');
    assert.ok(!encrypted.includes(p.nextStep));
    process.stdout.write(encrypted);
  } else {
    assert.deepEqual(Array.from(data.manualTopics["orchard-1"]),["Planning"]);
    assert.equal(data.manualTopics[recordID],undefined);
    assert.equal(data.recordTags?.[recordID],undefined);
    assert.ok(answer.claims.some(c => c.sources[0].recordID === "added-in-swift"));
    assert.ok(!answer.claims.some(c => c.sources[0].recordID === "orchard-0"));
  }
}

interchange(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
