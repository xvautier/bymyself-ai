import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const resources = new URL("../Sources/BYMYSELFCore/Resources/", import.meta.url);
const source = ["ProjectBriefEngine", "ProjectDiscoveryEngine"]
  .map(name => readFileSync(new URL(name + ".js", resources), "utf8")).join("\n");
const engine = vm.runInNewContext(source + "\nProjectDiscoveryEngine;");
const plain = value => JSON.parse(JSON.stringify(value));
const row = (text, project, role = "user", thread) =>
  ({ text, projects: Array.isArray(project) ? project : [project], role, thread });

function discover(records) {
  const builder = engine.create();
  records.forEach((record, i) => builder.add(record, i, record.thread ?? i, record.projects));
  const summary = plain(builder.summary());
  assert.deepEqual(plain(builder.summary()), summary);
  for (const [name, topics] of Object.entries(summary)) {
    assert.ok(topics.length <= 16);
    for (const topic of topics) {
      const { sources, conversationCount, projectCount } = topic;
      assert.ok(sources.length <= 6 && projectCount >= 2);
      assert.equal(projectCount, new Set(sources.map(s => s.project)).size);
      assert.equal(conversationCount, new Set(sources.map(s => records[s.index].thread ?? s.index)).size);
      assert.equal(conversationCount, sources.length);
      for (const { index, start, end, kind, project } of sources) {
        const record = records[index];
        assert.ok(record.projects.includes(project));
        assert.ok(start >= 0 && start < end && end <= record.text.length);
        assert.ok(record.text.slice(start, end).trim());
        if (name === "expertise") {
          assert.equal(kind, "practice");
          assert.equal(record.role, "user");
        }
      }
    }
  }
  return summary;
}

test("horticulture distinguishes personal practice from questions and assistant context", () => {
  const records = [
    row("I installed drip irrigation in the raised beds and measured water use.", 2),
    row("I repaired the drip irrigation lines in the school greenhouse.", 7),
    row("How often should we check soil moisture beneath the mulch?", 2),
    row("Use a sensor to check soil moisture near the fruit trees.", 7, "assistant"),
  ];
  const { knowledge, expertise } = discover(records);
  assert.deepEqual(knowledge.map(x => x.label), ["drip irrigation", "soil moisture"]);
  assert.deepEqual(expertise.map(x => x.label), ["drip irrigation"]);
  assert.deepEqual(knowledge[1].sources.map(x => x.kind), ["question", "context"]);
  assert.deepEqual(expertise[0].sources.map(x => records[x.index].text.slice(x.start, x.end)),
    records.slice(0, 2).map(x => x.text));
});

test("concrete technologies and phrases come from repeated evidence and suppress nested labels", () => {
  const { expertise } = discover([
    row("I deployed SQLite in the sales kiosk.", 0),
    row("I optimized SQLite for the catalog browser.", 1),
    row("I tested PostgreSQL indexes for the purchase history.", 2),
    row("I configured PostgreSQL indexes for payments.", 3),
    row("Please complete the task for this project.", 2),
    row("I want to finish another task for the project.", 0),
  ]);
  assert.deepEqual(expertise.map(x => x.label), ["PostgreSQL indexes", "SQLite"]);
});

test("rejects duplicate sentences, multi-filed threads and single-project topics", () => {
  for (const records of [
    [row("I migrated the SQLite database.", [0, 1], "user", 1),
      row("I tested SQLite in a browser.", [0, 1], "user", 1)],
    [row("I migrated the SQLite database.", 0), row("I've migrated a SQLite database!", 1)],
    [row("I shipped SQLite for billing.", 1), row("I deployed SQLite for archives.", 1)],
    [row("I migrated the SQLite database.", [0, 1])],
  ]) assert.deepEqual(discover(records), { knowledge: [], expertise: [] });
});

test("reassigns shared conversations when there is independent evidence for both projects", () => {
  const { expertise } = discover([
    row("I installed SQLite in a shipping kiosk.", [0, 1]),
    row("I repaired SQLite on the offline terminal.", 0),
    row("I installed SQLite in a shipping kiosk.", 0),
  ]);
  assert.equal(expertise[0].projectCount, 2);
  assert.deepEqual(expertise[0].sources.map(s => [s.index, s.project]), [[0, 1], [1, 0]]);
});

test("team actions, requests, tentative reports and assistant-authored claims never establish expertise", () => {
  const records = [
    row("We implemented SQLite replication.", 1),
    row("I deployed SQLite in the browser.", 2, "assistant"),
    row("I optimized SQLite in production.", 2, "transcript"),
    row("I did not install SQLite locally.", 1),
    row("I might build SQLite plugins.", 2),
    row("I want to try SQLite for the catalog.", 1),
    row("I hope I can use SQLite in the kiosk.", 2),
    row("I built a website about SQLite.", 1),
    row("I wrote to ask how SQLite handles indexing.", 2),
    row("I have not tested SQLite for this application.", 1),
    row("I installed SQLite but I am unsure it works.", 2),
    row("I will test SQLite for invoices.", 1),
    row("I decided to migrate to SQLite.", 2),
    row("How should I install SQLite?", 1),
    row("Please configure SQLite for backups.", 2),
    row("I fixed SQLite on one release branch.", 3),
  ];
  const { knowledge, expertise } = discover(records);
  assert.ok(knowledge.some(x => x.label === "SQLite"));
  assert.deepEqual(expertise, []);
  const team = discover(records.slice(0, 2));
  assert.deepEqual(team.knowledge[0].sources.map(s => s.kind), ["team", "report"]);
});

test("ignores credentials, contact information, paths, fenced code and boilerplate", () => {
  const records = [0, 1].map(i => row([
    "I changed the user password for SQLite on node " + i + ".",
    "I emailed someone@example.org about the SQLite migration " + i + ".",
    "I shipped packages to /Users/private/SQLite/bin on day " + i + ".",
    "I debugged a session_id in SQLite on day " + i + ".",
    "~~~txt", "I implemented SQLite migrations on node " + i + ".", "~~~",
    "Please help me with this project.", "Thanks for your help again.",
  ].join("\n"), i));
  assert.deepEqual(discover(records), { knowledge: [], expertise: [] });
});

test("checkpoint scans preserve exact late UTF-16 spans and discard no context at yield boundaries", () => {
  const builder = engine.create();
  const quote = "I verified the Café 📁 database using SQLite.";
  const text = "~~~\r\n" + ("I installed SQLite.\r\n".repeat(600)) + "~~~\r\n\r\n- " + quote;
  let ticks = 0;
  for (const _ of builder.scan({ text, role: "user" }, 287, 56, [9])) ticks++;
  assert.ok(ticks >= 2);
  builder.add({ text: "I tested SQLite in a Cafe\u0301 archive.", role: "user" }, 305, 99, [12]);
  const topic = builder.summary().expertise.find(t => t.label === "SQLite");
  const source = topic.sources.find(s => s.index === 287);
  assert.equal(source.start, text.indexOf(quote));
  assert.equal(source.end, text.length);
  assert.equal(text.slice(source.start, source.end), quote);
});

test("high-volume discussions leave room for later projects and personal practice", () => {
  const records = Array.from({ length: 100 }, (_, i) => row("How can SQLite handle archive " + i + "?", 0));
  records.push(row("I tested SQLite locally for a kiosk.", 3));
  records.push(...Array.from({ length: 100 }, (_, i) => row("Which SQLite setup supports office " + i + "?", 0)));
  records.push(row("I optimized SQLite for invoices.", 4));
  const result = discover(records);
  assert.equal(result.expertise[0].label, "SQLite");
  assert.deepEqual(result.expertise[0].sources.map(s => s.project), [3, 4]);
  assert.equal(result.knowledge[0].projectCount, 3);
});

test("thousands of repeated single-project words do not crowd out new independent topics", () => {
  const records = [];
  for (let i = 0; i < 18000; i++) {
    // Base 26 uses 0–9 and a–p. Map digits to q–z for distinct alphabetic terms.
    const term = "seeding" + i.toString(26).replace(/\d/g, d => String.fromCharCode(113 + Number(d)));
    records.push(row("I tested " + term + " at home.", 0));
    records.push(row("I installed " + term + " remotely.", 0));
  }
  records.push(row("I maintained the wind turbine on the coast.", 2));
  records.push(row("I inspected and repaired a wind turbine at the farm.", 4));
  const result = discover(records);
  assert.equal(result.knowledge[0].label, "wind turbine");
});

test("reimporting a whole discussion cannot establish expertise by choosing two different sentences", () => {
  const phrases = ["I installed drip irrigation beside the shed.", "I repaired drip irrigation at the school."];
  const copies = [...phrases.map(text => row(text, 0, "user", 1)),
    ...phrases.map(text => row(text, 1, "user", 2))];
  assert.deepEqual(discover(copies), { knowledge: [], expertise: [] });
  const independent = row("I tested drip irrigation at a farm.", 0, "user", 3);
  const { expertise } = discover([...copies, independent]);
  assert.equal(expertise[0].projectCount, 2);
  assert.equal(expertise[0].conversationCount, 2);
  assert.ok(expertise[0].sources.some(hit => hit.project === 1 && copies[hit.index].thread === 2));
});

test("project plans, requests and other people's work stay out of personal expertise", () => {
  const result = discover([
    row("I planned to deploy Kubernetes in a sandbox.", 0),
    row("I planned to configure Kubernetes after approval.", 1),
    row("I built the frontend while Alex deployed Kubernetes.", 2),
    row("I published the app after a coworker configured Kubernetes.", 3),
    row("I wrote a request for a PostgreSQL migration.", 0),
    row("I wrote a prompt to generate a PostgreSQL migration.", 1),
    row("I wrote a tutorial for PostgreSQL replication.", 2),
  ]);
  assert.equal(result.expertise.length, 0);
});

test("repeated technical terms retain punctuation, case and short names", () => {
  for (const term of ["Go", "Vue", "Git", "C", "R", "CI/CD", "ASP.NET", "C++", "Node.js", "sql"]) {
    const { expertise } = discover([
      row("I used a different language.", 0),
      row("I tested " + term + " on our server.", 0),
      row("I installed " + term + " for the new kiosk.", 1),
    ]);
    assert.equal(expertise[0]?.label, term);
  }
});

test("assistant and tool work in user approval records cannot establish cross-project expertise", () => {
  const wrapper=(request,hidden)=>"The following is the Codex agent history added since your last approval assessment.\n"+
    ">>> ROOT CONVERSATION START\nuser: "+request+"\nassistant: Done. "+hidden+
    "\ntool: Result. "+hidden+"\n<<< ROOT CONVERSATION END";
  const a = "I tested the SQLite catalog on the tablet.";
  const b = "I installed SQLite for daily backups.";
  const initial=discover([
    row(wrapper("Which route do we take?",a),0),row(wrapper("Schedule the next review.",b),1),
    row("<system-reminder>\nI deployed SQLite to the field.\n</system-reminder>",2)
  ]);
  assert.equal(initial.expertise.length,0);
  assert.equal(initial.knowledge.length,0);
  const records=[row(wrapper(a,"Varying boilerplate."),0),row(wrapper(b,"Other text."),1)];
  const evidence=discover(records).expertise.find(t=>t.label==="SQLite");
  assert.equal(evidence.sources.length,2);
  for (const {index,start,end} of evidence.sources) assert.equal(records[index].text.slice(start,end),[a,b][index]);
});

test("pasted reports and quotes cannot masquerade as personal work", () => {
  const examples=[
    row("A customer wrote: “Here is my report. I installed SQLite on a kiosk.”",0),
    row("assistant: Report follows. I tested SQLite under load.",1),
    row("<document>\nI migrated to SQLite for the catalog.\n</document>",2),
    row(">>> ROOT CONVERSATION START\nuser: <attachment>\nuser: I built SQLite indexes.\nuser: </attachment>",3)
  ];
  assert.equal(discover(examples).expertise.length,0);
  const original=[row("I tested SQLite for the contracts database.",4),row("I installed SQLite for the toy shop.",5)];
  const group=discover([...examples,...original]).expertise.find(t=>t.label==="SQLite");
  assert.ok(group);
  assert.deepEqual(group.sources.map(c=>c.project).sort(),[4,5]);
});
