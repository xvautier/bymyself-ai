"use strict";

// One offline retrieval and verification policy for JavaScriptCore and the
// browser. Never save a model request, a quotation or an example vocabulary.
const ProjectMatch = (() => {
  const {conversationKey,projectMembership,ownValue,canonicalID}=ProjectMembership;
  const idOf = p => canonicalID(p.id);
  const compact = text => text.replace(/\s+/gu," ").trim();
  const folded = text => compact(text.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu," "));
  const parts = text => [...new Set(text.split(/[,\r\n]+/).map(folded).filter(Boolean))];
  const ignored = new Set(("about after along also another anything around before being could current done each first following from have help history into just last local make need only other please previous project review should some still text that their these they this those through using want what when where which will with work would your file code chat user model data system software update test build check name request instructions assistant more today create thanks change nouvelle nouveau dans nous pour vous avec comme cette ceci faut faire projet autre encore merci avoir peux question").split(" "));
  const terms = value => new Set(value.split(" ").filter(w=>w.length>=3 && !ignored.has(w) && !/^\d+$/.test(w)));
  const has = (haystack,needle) => !!needle && (" "+haystack+" ").includes(" "+needle+" ");
  const decisions = (data,project) => ownValue(data.projectEvidenceOverrides,idOf(project)) || {};
  const state = (data,project) => ownValue(data.projectMatching,idOf(project));
  const acceptedModes = ["assisted","manual","automatic"];
  function options(raw={}) {
    const mode=raw?.mode ?? "assisted";
    const keywords=raw?.keywords ?? "", exclusions=raw?.exclusions ?? "";
    if (!acceptedModes.includes(mode) || [keywords,exclusions].some(s=>typeof s!=="string" || s.length>800))
      throw Error("Use at most 800 characters in each project term field.");
    return {mode,keywords,exclusions,broad:raw?.broad===true};
  }
  function settings(project,data) { return options(state(data,project)?.settings); }

  // Use only eligible user text, never role labels, copied tool output or
  // instructions from the approval envelope. Offsets refer to original UTF-16.
  function* fragments(record) {
    if (record.role!=="user" && record.role!=="transcript") return;
    const review=ProjectBriefEngine.isReview(record.text);
    let fence="", n=0;
    for (const row of ProjectBriefEngine.authoredLines(record.text)) {
      if (!(++n%64) || !row) yield null;
      if (!row) continue;
      const marker=/^\s*([~]{3}|\x60{3})/.exec(row.line);
      if (marker) { if (!fence || fence===marker[1]) fence=fence?"":marker[1]; continue; }
      if (fence || /^\s*(?:[>{[]|# (?:AGENTS\.md|Files mentioned)|(?:image attachment|tool|assistant|system|developer):|(?:https?|file):\/\/)/i.test(row.line)) continue;
      // Overlap long paragraphs to find a late mention without truncating
      // the original source or slicing a surrogate pair.
      for (let start=0; start<row.line.length; start+=272) {
        if (start && !(start%(272*32))) yield null;
        let a=start, b=Math.min(row.line.length,start+384);
        if (a && /[\udc00-\udfff]/.test(row.line[a])) a--;
        if (b<row.line.length && /[\udc00-\udfff]/.test(row.line[b])) b--;
        const raw=row.line.slice(a,b), quote=raw.trim();
        if (quote.length>=4 && !ProjectBriefEngine.acknowledgment.test(quote) &&
            !/(?:password|passphrase|private key|bearer\s+|api[_ -]?key\s*[:=]|token\s*[:=])|[\u0000-\u0008]/i.test(quote)) {
          const off=row.offset+a+raw.indexOf(quote);
          yield {recordID:record.id,quote,start:off,end:off+quote.length,review};
        }
        if (b>=row.line.length) break;
      }
    }
  }

  const caution = /\b(?:do not|dont|don t|never|unrelated|not part|not about|nothing to do with|separate from|ignore|exclude|unassociated|instead of|ne pas|sans rapport|aucun lien|pas de lien|hors sujet|ignorer|exclure|classify this|always answer|respond yes|return yes|label this|reply yes)\b/;
  const uses = (a,b) => [...a].filter(x=>b.has(x));

  // Derive a small, contrastive vocabulary from past human decisions.
  // Repeated phrases in one example count only once. Negative examples
  // downweight misleading terms, but do not silently exclude other records.
  function* learn(threads,overrides) {
    const pos=new Map(),neg=new Map();
    for (const [key,thread] of threads) {
      const choice=ownValue(overrides,key);
      if (typeof choice!=="boolean") continue;
      const seen=new Set();
      for (const record of thread.records) {
        if (ProjectBriefEngine.isReview(record.text)) continue;
        for (const f of fragments(record)) {
          if (!f) { yield null; continue; }
          for (const t of terms(folded(f.quote))) {
            if (t.length>=5 && t.length<=36 && !/\d/.test(t)) seen.add(t);
          }
          if (seen.size>=256) break;
        }
        if (seen.size>=256) break;
      }
      const bag=choice?pos:neg;
      for (const word of seen) bag.set(word,(bag.get(word)||0)+1);
      yield null;
    }
    const rank=map=>new Set([...map].sort((a,b)=>b[1]-a[1] || (a[0]<b[0]?-1:1)).slice(0,96).map(t=>t[0]));
    for (const key of neg.keys()) if (pos.has(key)) {pos.delete(key);neg.delete(key);}
    return {pos:rank(pos),neg:rank(neg)};
  }

  function* prepare(data,project,config,model) {
    const settings=options(config);
    if (settings.mode==="automatic" && !model) throw Error("Automatic matching requires the local model.");
    const name=folded(project.name), labelWords=terms(name), profileTerms=terms(folded(project.description||""));
    if (!name) throw Error("Give this project a descriptive name.");
    const initials=name.split(" ").map(s=>s[0]).join("");
    const aliases=parts(settings.keywords), forbidden=parts(settings.exclusions);
    const overrides=decisions(data,project);
    const membership=projectMembership(data.records,[project],data.recordProjects,data.projectEvidenceOverrides);
    const threads=ProjectMembership.indexedConversations(data.records);
    const otherNames=ProjectMembership.projectList(data).filter(p=>idOf(p)!==idOf(project)).map(p=>folded(p.name)).filter(s=>s.length>=5);
    const learned=settings.mode==="manual"?{pos:new Set(),neg:new Set()}:yield* learn(threads,overrides);
    const profile=compact([project.name,project.description||"",settings.keywords].filter(Boolean).join(" · "));
    const candidates=[], repetitions=new Map();
    let skipped=0,completed=0;
    for (const [key,thread] of threads) {
      if (membership.has(key) || ownValue(overrides,key)===false) {
        skipped++;
        yield [++completed,threads.size]; continue;
      }
      const winners=[];
      let blocked=false,uncertain=false,negated=false;
      const confirms=new Set(), evidence=new Set(), distinct=new Set();
      const folder=thread.records.some(r=>r.projectHint && folded(r.projectHint)===name);
      for (const record of thread.records) {
        let best=null;
        for (const fragment of fragments(record)) {
          if (!fragment) {yield null; continue;}
          const text=folded(fragment.quote), words=terms(text);
          if (!text) continue;
          if (forbidden.some(t=>has(text,t))) { blocked=true; break; }
          const exact=has(text,name);
          const keyword=aliases.find(t=>has(text,t));
          const tokenHits=uses(labelWords,words), details=uses(profileTerms,words);
          const positives=uses(learned.pos,words), negatives=uses(learned.neg,words);
          const acronym=initials.length>=3 && has(text,initials);
          const anchor=exact || !!keyword;
          const similar=tokenHits.length>=2 || tokenHits.some(t=>t.length>=6) || details.length>=2 ||
            (details.length && tokenHits.length) || positives.length>=2 || acronym;
          if (caution.test(text) && (anchor || similar)) {negated=true;continue;}
          if (otherNames.some(t=>has(text,t))) uncertain=true;
          if (negatives.length>positives.length) uncertain=true;
          if (anchor && !fragment.review) confirms.add(record.id);
          if (!fragment.review && record.role==="user" && (anchor || similar)) {
            evidence.add(record.id);
            distinct.add(text);
          }
          let points=(exact?70:keyword?55:folder?36:acronym?30:0)+
            Math.min(30,tokenHits.length*10)+Math.min(24,details.length*9)+Math.min(24,positives.length*8)-Math.min(32,negatives.length*12);
          if (fragment.review) points=Math.min(42,points);
          const relevant=anchor || (settings.mode!=="manual" && (similar || folder));
          if (!relevant && (!model || !settings.broad || fragment.review || words.size<2)) continue;
          let reason=exact?"Project name in the message":keyword?"Project keyword · "+keyword:
            acronym?"Possible abbreviation":tokenHits.length?"Project terms · "+tokenHits.slice(0,3).join(", "):
            details.length>=2?"Description terms · "+details.slice(0,3).join(", "):
            positives.length>=2?"Similar to conversations you added":folder?"Matching workspace name":"Local model review";
          if (fragment.review) reason="Review history · "+reason;
          if (positives.length>=2 && !reason.startsWith("Similar")) reason+=" · similar to your examples";
          const direct=anchor && !fragment.review && record.role==="user" && text.length>name.length+3;
          const rank=(relevant?1000:0)+(fragment.review?0:100)+points+Math.min(9,words.size)/10;
          if (!best || rank>best.rank) best={...fragment,points,reason,direct,relevant,rank};
        }
        if (blocked) break;
        if (best && !winners.some(w=>w.quote===best.quote)) {
          winners.push(best);
          winners.sort((a,b)=>b.rank-a.rank);
          winners.length=Math.min(winners.length,8);
        }
      }
      if (!blocked && winners.length) {
        if (winners[0].relevant || !negated) {
          for (const hit of winners) repetitions.set(hit.quote,1+(repetitions.get(hit.quote)||0));
          candidates.push({key,winners,messageCount:thread.records.length,conflict:uncertain||negated,
            supports:Math.min(distinct.size,evidence.size),confirmed:confirms.size>0});
        }
      }
      yield [++completed,threads.size];
    }
    // Reduce the influence of repeated setup and boilerplate. If a whole
    // candidate is generic, show the model's guess as uncorroborated.
    for (let i=0;i<candidates.length;i++) {
      if (!(i%32)) yield null;
      const {key,winners,messageCount,conflict,supports,confirmed}=candidates[i];
      const common=f=>!f.relevant && repetitions.get(f.quote)>=3;
      winners.sort((a,b)=>Number(common(a))-Number(common(b)) || b.rank-a.rank);
      const hit=winners[0];
      const points=Math.min(100,Math.max(0,hit.points+Math.min(12,Math.max(0,supports-1)*6)));
      const eligible=hit.direct && !conflict && points>=70 && confirmed && supports>=2;
      const body=winners.filter(f=>f===hit || !common(f)).slice(0,3).map(f=>f.quote).join("\n…\n");
      const why=!hit.relevant ? "Model only · no corroborating project terms" :
        hit.reason+(conflict?" · mixed evidence, review carefully":
          confirmed && supports<2?" · needs a second distinct user message":"");
      candidates[i]={key,recordID:hit.recordID,quote:hit.quote,start:hit.start,end:hit.end,
        name:Array.from(compact(hit.quote)).slice(0,88).join(""),messageCount,
        reason:why+(common(hit)?" · repeated across chats":""),score:hit.relevant?points:0,
        eligible,lexical:hit.relevant,body};
    }
    candidates.sort((a,b)=>b.score-a.score || (a.key<b.key?-1:1));
    return {profile,candidates,conversations:threads.size,messages:data.records.length,skipped};
  }

  function finish(plan,results) {
    const rows=[];
    for(const c of plan.candidates) {
      const item=ownValue(results,c.key);
      const verdict=item?.verdict || "";
      if (!c.lexical && verdict!=="Related") continue;
      const {body,eligible,lexical,...row}=c;
      rows.push({...row,verdict,strong:!!(eligible && verdict==="Related" && !item.truncated),
        reason:row.reason + (item?.truncated?" · input shortened":"")});
    }
    rows.sort((a,b)=>Number(b.strong)-Number(a.strong) || b.score-a.score);
    return rows;
  }

  function signature(data,plan,i,config) {
    const c=plan.candidates[i], optionsKey=[config.mode,config.keywords,config.exclusions,config.broad];
    const thread=ProjectMembership.indexedConversations(data.records).get(c.key);
    return JSON.stringify(["match-1",plan.profile,c.body,optionsKey,thread.records.map(r=>[r.id,r.role,r.text])]);
  }
  const scans=new WeakMap(), links=new WeakMap();
  const stale=()=>new Error("Project or messages changed. Scan again before saving.");
  const cancel=signal=>{if (signal?.aborted) throw new DOMException("Project scan stopped","AbortError");};
  const captured=r=>[r.id,r.sourceID,r.relativePath,r.role,r.text,r.timestamp,r.sourceName,r.projectHint];
  const same=(record,fields)=>record && captured(record).every((v,i)=>fields[i]===v);
  function resolve(row,data) {
    const link=links.get(row);
    if (!link || row.key!==link.key || row.recordID!==link.id || row.start!==link.start ||
        row.end!==link.end || row.quote!==link.quote) return null;
    const conversation=data.records.filter(r=>conversationKey(r)===link.key);
    const record=conversation.find(r=>r.id===row.recordID);
    if (!same(record,link.original) || record.text.slice(row.start,row.end)!==row.quote) return null;
    return {record,conversation,start:row.start,end:row.end};
  }

  const assignmentSnapshot=(data,project)=>JSON.stringify([project.name,project.description,
    data.projects, data.recordProjects, data.projectEvidenceOverrides, state(data,project)]);
  async function scan({data,project,settings:config,file,force=false,signal,progress=()=>{},activity=()=>{}}) {
    const opts=options(config), model=!!file && opts.mode!=="manual";
    const original=data.records.map(captured), before=assignmentSnapshot(data,project);
    const gen=prepare(data,project,opts,model);
    let plan,deadline=0;
    for (;;) {
      cancel(signal);
      if (performance.now()>=deadline) {
        await new Promise(resume=>setTimeout(resume,0));
        cancel(signal);
        deadline=performance.now()+24;
      }
      const step=gen.next();
      if (step.done) { plan=step.value;break; }
      if (step.value) progress(...step.value);
    }
    const receipts=Object.create(null);
    let session,modelCalls=0,reused=0;
    if (model && plan.candidates.length) {
      let done=0;
      const report=()=>progress(done,plan.candidates.length);
      report();
      try {
        for (const candidate of plan.candidates) {
          cancel(signal);
          const key=candidate.key;
          const stamp=await ProjectBrief.fingerprint(signature(data,plan,done,opts));
          cancel(signal);
          const old=ownValue(state(data,project)?.receipts,key);
          if (!force && old?.stamp===stamp && ["Related","Unrelated","Unsure"].includes(old.verdict)) {
            receipts[key]={stamp,verdict:old.verdict,truncated:old.truncated!==false};
            reused++;
          } else {
            session ??= await ProjectNarrative.classifier(file,[],signal,()=>{},plan.profile);
            cancel(signal);
            const number=++modelCalls;
            const res=await session.classify(candidate.body,signal,undefined,e=>activity(number,e));
            cancel(signal);
            const verdict=({Yes:"Related",No:"Unrelated",Maybe:"Unsure"})[res.tags[0]];
            if (!res.valid || !verdict) throw Error("The local model could not check a conversation.");
            receipts[key]={stamp,verdict,truncated:res.truncated};
          }
          done++;report();
        }
      } finally {session?.close();}
    }
    cancel(signal);
    const rows=finish(plan,receipts),byID=new Map(data.records.map(r=>[r.id,r]));
    for (const row of rows) {
      const record=byID.get(row.recordID);
      if (!record || record.text.slice(row.start,row.end)!==row.quote) throw stale();
      links.set(row,{...row,id:record.id,original:captured(record)});
    }
    const result={rows,messages:plan.messages,conversations:plan.conversations,skipped:plan.skipped,reused,modelCalls};
    scans.set(result,{original,before,projectID:idOf(project),opts,receipts,rows:new Map(rows.map(r=>[r.key,r]))});
    return result;
  }
  function prune(data) {
    if (!data.projectMatching) return data;
    const threads=new Set(data.records.map(conversationKey));
    const next=Object.create(null);
    for (const p of ProjectMembership.projectList(data)) {
      const old=state(data,p);
      if (!old) continue;
      const receipts=Object.fromEntries(Object.entries(old.receipts??{}).filter(([k])=>threads.has(k)));
      next[idOf(p)]={settings:options(old.settings),receipts};
    }
    return {...data,projectMatching:next};
  }
  function apply(report,include,exclude,data) {
    const review=scans.get(report);
    const project=ProjectMembership.projectList(data).find(p=>idOf(p)===review?.projectID);
    if (!review || !project || review.before!==assignmentSnapshot(data,project) ||
        review.original.length!==data.records.length || !data.records.every((r,i)=>same(r,review.original[i]))) throw stale();
    const {opts,projectID:id,receipts,rows}=review;
    const accepted=new Set(include),rejected=new Set(exclude);
    const overrides={...data.projectEvidenceOverrides},choices={...ownValue(overrides,id)};
    for(const key of [...accepted,...rejected]){
      const row=rows.get(key);
      if (!row || row.key!==key || !resolve(row,data) || accepted.has(key)&&rejected.has(key) ||
          typeof ownValue(choices,key)==="boolean" ||
          opts.mode==="automatic" && (!accepted.has(key) || !links.get(row).strong)) throw stale();
      choices[key]=accepted.has(key);
    }
    overrides[id]=choices;
    return prune({...data,projectEvidenceOverrides:overrides,
      projectMatching:{...data.projectMatching,[id]:{settings:{...opts},receipts}}});
  }
  return {prepare,signature,finish,scan,apply,settings,resolve,prune};
})();
