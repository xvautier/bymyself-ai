import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {webcrypto} from "node:crypto";
const dir=new URL("../Sources/BYMYSELFCore/Resources/",import.meta.url);
const source=["ProjectMembership","ProjectBriefEngine","ProjectBrief","ProjectMatch"].map(
  name=>fs.readFileSync(new URL(name+".js",dir),"utf8")).join("\n");
function instance(predict=()=>"Yes") {
  const api=vm.runInNewContext(source+"\n({ProjectMatch,ProjectMembership})",{
    TextEncoder,crypto:webcrypto,performance,DOMException,setTimeout,
    ProjectNarrative:{classifier:async(file,labels,signal,update,profile)=>({
      async classify(body,signal,progress,activity) {
        const verdict=predict(body);
        activity({prompt:profile+body,response:verdict,isComplete:true});
        return {valid:true,tags:[verdict],truncated:false};
      },close(){}
    })}
  });
  return api.ProjectMatch;
}
const p={id:"PR",name:"Café Beacon",description:"Restore lighthouse optics and navigation signals"};
const project=(records,more={})=>({projects:[p],records,...more});
const msg=(id,text,path=id,role="user")=>({id,text,sourceID:"ABC",sourceName:"Fictional",relativePath:path,role});
const first="Rebuild Cafe\u0301 Beacon optics before the next inspection.";
const second="Prepare the Café Beacon signal tower for new lenses.";
const q=(data,settings={},other={})=>({data,project:p,settings,file:{},...other});
test("manual and assisted scans honor exclusions and protect explicit membership",async()=>{
  const pm=instance();
  const wrapped=">>> ROOT CONVERSATION START\nassistant: "+first+"\nuser: Nothing relevant.\n<<< ROOT CONVERSATION END";
  const d=project([msg("a",first),msg("b",second),msg("c","We need lighthouse optics."),msg("d",wrapped),
    msg("e",first,"e","assistant"),msg("f","Do not include Café Beacon here."),msg("g",second+" Warehouse repairs."),
    msg("h","Inspect the harbour lights.")],{projectEvidenceOverrides:{pr:{"abc:path:a":true,"abc:path:b":false}}});
  const manual=await pm.scan(q(d,{mode:"manual",keywords:"harbour lights",exclusions:"warehouse"}));
  assert.equal(manual.skipped,2);
  assert.equal(manual.modelCalls,0);
  assert.deepEqual(Array.from(manual.rows,r=>r.recordID),["h"]);
  const assisted=await pm.scan(q(d,{exclusions:"warehouse"},{file:null}));
  assert.deepEqual(Array.from(assisted.rows,r=>r.recordID),["c"]);
  assert.ok(!d.projectMatching);
});
test("automatic additions require distinct direct support, no conflicts and an affirmative local model",async()=>{
  const pm=instance();
  const d=project([msg("a",first,"good"),msg("b",second,"good"),msg("c",first,"repeat"),msg("d",first,"repeat"),
    msg("e",first),msg("f",">>> ROOT CONVERSATION START\nuser: "+first+"\n<<< ROOT CONVERSATION END"),
    msg("g",first,"mixed"),msg("h",second,"mixed"),msg("i","Never use Café Beacon in this chat.","mixed")]);
  const options={mode:"automatic"};
  const r=await pm.scan(q(d,options));
  assert.equal(r.rows.length,5);
  assert.equal(r.rows.filter(t=>t.strong).length,1);
  assert.equal(r.rows[0].key,"abc:path:good");
  assert.throws(()=>pm.apply(r,[r.rows[1].key],[],d));
  r.rows[1].strong=true;
  assert.throws(()=>pm.apply(r,[r.rows[1].key],[],d));
  const saved=pm.apply(r,[r.rows[0].key],[],d);
  assert.equal(saved.projectEvidenceOverrides.pr["abc:path:good"],true);
  for(const v of ["No","Maybe"]) assert.ok((await instance(()=>v).scan(q(d,options))).rows.every(t=>!t.strong));
  await assert.rejects(pm.scan(q(d,options,{file:null})),/requires/);
});
test("incremental checks invalidate edited evidence, project defaults and changed profiles",async()=>{
  const pm=instance();
  const d=project([msg("a",first),msg("b",second)]);
  const r=await pm.scan(q(d));
  assert.equal(r.modelCalls,2);
  const saved=pm.apply(r,[],[],d);
  assert.ok(!JSON.stringify(saved.projectMatching).includes(first));
  const again=await pm.scan(q(saved));assert.equal(again.reused,2);assert.equal(again.modelCalls,0);
  const changed={...saved,records:[msg("a",first+" Updated."),saved.records[1]]};
  const diff=await pm.scan(q(changed));
  assert.equal(diff.modelCalls,1);assert.equal(diff.reused,1);
  assert.equal((await pm.scan(q(saved,{keywords:"beacon"}))).modelCalls,2);
  assert.equal((await pm.scan(q(saved,{},{force:true}))).modelCalls,2);
  const old=pm.prune({...saved,records:[]});
  assert.equal(Object.keys(old.projectMatching.pr.receipts).length,0);
  assert.throws(()=>pm.apply(again,["abc:path:a"],[],changed));
  assert.throws(()=>pm.apply(again,["abc:path:a"],[],{...saved,projects:[{...p,name:"Changed"}]}));
});
test("deep Unicode citations and late mentions reject changed original records",async()=>{
  const pm=instance();
  const long="🌱🌿 title\n"+"Background on shipyards. ".repeat(1010)+"\r\n"+first;
  const d=project([msg("a",long)]);
  const r=await pm.scan(q(d)),row=r.rows[0];
  assert.ok(row.start>20000);
  assert.equal(row.quote,first);
  assert.equal(pm.resolve(row,d).record.text.slice(row.start,row.end),first);
  assert.equal(pm.resolve(row,project([msg("a",long+"!")])),null);
  row.start++;
  assert.equal(pm.resolve(row,d),null);
  assert.throws(()=>pm.apply(r,["abc:path:a"],[],d));
});
test("model-only guesses never auto-apply, candidates remain inspectable and cancellation discards results",async()=>{
  const d=project([msg("a","Schedule the resurfacing work for next Thursday.")]);
  const pm=instance();
  assert.equal((await pm.scan(q(d))).modelCalls,0);
  const broad=await pm.scan(q(d,{broad:true}));
  assert.equal(broad.rows.length,1);assert.equal(broad.rows[0].strong,false);
  assert.equal(broad.rows[0].score,0);
  assert.match(broad.rows[0].reason,/Model only/);
  const controller=new AbortController();
  await assert.rejects(pm.scan(q(d,{broad:true},{signal:controller.signal,activity(){controller.abort()}})),{name:"AbortError"});
  assert.ok(!d.projectMatching && !d.projectEvidenceOverrides);
});
test("saved inclusions and exclusions shape later evidence without copying it into the project settings",async()=>{
  const d=project([msg("a","Replace the amber bicycle spindle tonight."),msg("b","The amber bicycle spindle failed.")]);
  const pm=instance();
  let r=await pm.scan(q(d));
  assert.equal(r.rows.length,0);
  d.projectEvidenceOverrides={pr:{"abc:path:a":true}};
  r=await pm.scan(q(d));
  assert.equal(r.rows.length,1);
  assert.match(r.rows[0].reason,/Similar/);
  assert.ok(!r.rows[0].strong);
  d.projectEvidenceOverrides.pr["abc:path:a"]=false;
  assert.equal((await pm.scan(q(d))).rows.length,0);
});
test("new Server exports preserve per-entry boundaries without assigning personal authorship",()=>{
  const core=vm.runInNewContext(fs.readFileSync(new URL("core.js",import.meta.url),"utf8")+"\nvaultCore",
    {TextEncoder,TextDecoder,crypto:webcrypto,atob,btoa});
  const rows=[1,2].map(i=>({bymyself_entry:1,id:String(i),role:"user",content:"Public entry "+i,source_kind:"manual"}));
  const result=core.parseFile(rows.map(v=>JSON.stringify(v)).join("\n"),"genericFolder",".jsonl");
  assert.deepEqual(Array.from(result.messages,m=>[m.entryID,m.role]),[["1","transcript"],["2","transcript"]]);
});
