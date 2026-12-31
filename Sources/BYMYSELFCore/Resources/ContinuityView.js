"use strict";

// The same UI is embedded in the portable file, both desktop renderers and the
// encrypted reader. It has no storage or network authority of its own.
function ContinuityView(host, actions) {
  const el = (tag, cls = "", text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const btn = (text, action, cls = "") => {
    const node = el("button",cls,text);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
  };
  const line = (...children) => { const row=el("div","ct-row"); row.append(...children); return row; };
  const label = value => el("span","ct-label",value);
  const hint = value => el("p","ct-hint",value);
  const date = time => Number.isFinite(time) && Number.isFinite(new Date(time).getTime())
    ? new Date(time).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"}) : "Undated";
  const count = (n,noun) => n.toLocaleString()+" "+noun+(n===1?"":"s");
  const kinds = new Set(["Decision","Change","Direction","Report","Proposal","Question","Blocker","Evidence"]);
  const dialogs = new Set();
  let snapshot, overview, selected, job, composing = false;
  let turns = [], context = [], alert, stream, field, rail, focusPane;
  const pinned = new Map();
  const claimID = claim => JSON.stringify(claim.sources.map(c=>[c.recordID,c.start,c.end]));
  const buttonLabel = () => "Review AI handoff" + (pinned.size ? " ("+pinned.size+")" : "");
  const allLabel=actions.server?"Loaded entries":"All conversations";
  const project = () => overview?.projects.find(p=>p.id===selected);
  const displayed = () => turns.at(-1)?.answer.claims ?? project()?.claims ?? [];
  const valid = data => data && actions.get() === data && data === snapshot;
  const busy = () => composing || actions.busy?.();
  const temporary = () => actions.temporary?.();
  function announce(message, problem = false) {
    if (!alert) return;
    alert.textContent = message;
    alert.classList.toggle("ct-error",problem);
  }
  function closeAll() {
    for (const dialog of [...dialogs].reverse()) dialog.close();
  }
  function modal(title,cls) {
    const dialog = el("dialog","ct-dialog " + cls);
    dialog.setAttribute("aria-label", title);
    const body = el("div","ct-modal-main");
    const close = btn("Close",()=>dialog.close(),"ct-close");
    const bar = line(el("h2","",title),close);
    dialog.append(bar,body);
    dialogs.add(dialog);
    document.body.append(dialog);
    function dispose() {
      dialogs.delete(dialog);
      dialog.replaceChildren();
      dialog.remove();
    }
    dialog.addEventListener("close",dispose,{once:true});
    // Drop sensitive content synchronously on lock, including nested source views.
    const shutdown = dialog.close.bind(dialog);
    dialog.close = () => { shutdown(); dispose(); };
    dialog.showModal();
    return {dialog,body};
  }
  function clear() {
    job?.abort();
    job = null;
    closeAll();
    turns = []; context = []; pinned.clear();
    snapshot = overview = selected = undefined;
    composing = false;
    field = stream = rail = focusPane = alert = null;
    host.replaceChildren();
  }
  function hide() {
    closeAll();
    job?.abort();
    job = null;
    if (field?.disabled) { field.disabled = false; announce(""); }
  }
  function showSource(cite, number) {
    const passage = Continuity.resolve(actions.get(),selected,cite);
    if (!valid(snapshot) || !passage) {
      announce("This passage has changed. Reopen Home to refresh the evidence.",true);
      return;
    }
    const {messages,index} = passage;
    const {body} = modal("Source [" + number + "]","ct-source");
    const origin = el("div","ct-origin");
    origin.append(label(passage.record.sourceName),hint(passage.record.relativePath));
    const pages=el("div"), controls=el("div","ct-row");
    body.append(origin,pages,controls);
    function page(center) {
      const from=Math.max(0,center-1), to=Math.min(messages.length,center+2);
      pages.replaceChildren();
      for (let i=from;i<to;i++) {
        const record=messages[i], row=el("section","ct-record");
        row.append(label(record.role + " · " + date(record.timestamp)));
        const text=el("pre");
        if (i===index) {
          text.append(document.createTextNode(record.text.slice(0,cite.start)),el("mark","",cite.quote),
            document.createTextNode(record.text.slice(cite.end)));
        } else text.textContent=record.text;
        row.append(text); pages.append(row);
      }
      const prev=btn("Earlier",()=>page(Math.max(0,center-3)));
      const next=btn("Later",()=>page(Math.min(messages.length-1,center+3)));
      prev.disabled=from===0;
      next.disabled=to===messages.length;
      controls.replaceChildren(prev,btn("Jump to passage",()=>page(index)),next);
      const target=pages.querySelector("mark") || pages;
      target.scrollIntoView({block:"center"});
    }
    page(index);
  }
  function refs(claim, numbers) {
    const row=el("div","ct-refs");
    for (const cite of claim.sources) {
      const key=JSON.stringify([cite.recordID,cite.start,cite.end]);
      if (!numbers.has(key)) numbers.set(key,numbers.size+1);
      const num=numbers.get(key);
      const control=btn("[" + num + "] " + cite.sourceName + " · " + date(cite.timestamp),()=>showSource(cite,num),"ct-cite");
      control.setAttribute("aria-haspopup","dialog");
      row.append(control);
    }
    return row;
  }
  function evidence(claims) {
    const items=el("div","ct-evidence"), numbers=new Map();
    for (const claim of claims) {
      const row=el("div","ct-claim");
      const kind=kinds.has(claim.kind)?claim.kind:"Evidence";
      row.dataset.kind=kind;
      const key=claimID(claim);
      const pin=btn("",()=>{
        if (pinned.has(key)) pinned.delete(key);
        else if (pinned.size<20) pinned.set(key,claim);
        else { announce("Review up to 20 excerpts at a time.",true); return; }
        for (const item of stream.querySelectorAll(".ct-pin")) if (item.dataset.ref === key) {
          item.textContent=pinned.has(key)?"✓ Added":"＋ Add to handoff";
          item.setAttribute("aria-pressed",String(pinned.has(key)));
        }
        const review=stream.querySelector(".ct-handoff-open");
        if (review) review.textContent=buttonLabel();
      },"ct-link ct-pin");
      pin.dataset.ref=key;
      pin.textContent=pinned.has(key)?"✓ Added":"＋ Add to handoff";
      pin.setAttribute("aria-pressed",String(pinned.has(key)));
      row.append(line(label(kind),pin),el("p","ct-quote",claim.text),refs(claim,numbers));
      items.append(row);
    }
    return items;
  }
  function heading(what,text) {
    const box=el("div");
    box.append(label(what),el("h2","",text));
    return box;
  }
  async function save(next,message,scope=selected) {
    const data=snapshot;
    if (!valid(data) || busy()) throw new Error("Finish the current operation and try again.");
    composing=true;
    try {
      await actions.commit(data,next);
      if (actions.get()!==next || snapshot!==data) return;
      closeAll();
      await open(scope,message);
    } finally { if (snapshot === data) composing=false; }
  }
  function guarded(dialog,body,action) {
    const error=el("p","ct-error");
    error.setAttribute("role","alert");
    body.append(error);
    return async () => {
      if (busy() || !dialog.open) return;
      try { error.textContent=""; await action(); }
      catch (e) { if (dialog.open) error.textContent=e.message; }
    };
  }
  function reason(idea) {
    return actions.server && /workspace/i.test(idea.reason) ? (idea.projectID
      ? "This source also appears in a reviewed project." : "Received from the same source.") : idea.reason;
  }
  function reviewSuggestion(idea) {
    const {body,dialog}=modal(idea.projectID?"Add to project":"Review suggestion","ct-review");
    const data=snapshot;
    const name=el("input");
    name.id="ct-project-name"; name.value=idea.name; name.maxLength=55;
    name.readOnly=Boolean(idea.projectID); name.autocomplete="off"; name.spellcheck=false;
    const title=el("label","","Project name");
    title.htmlFor=name.id;
    body.append(title,name,hint(reason(idea)),hint("Select the conversations to include. You can change these choices later."));
    const candidates = el("div","ct-options");
    const checks = new Map();
    const decision=btn(idea.projectID?"Add selected":"Create project",()=>commit(),"primary ct-accept");
    decision.disabled=true;
    const update=()=>{ decision.disabled=![...checks.values()].some(c=>c.checked) || !name.value.trim(); };
    name.addEventListener("input",update);
    const threads=ProjectMembership.indexedConversations(data.records);
    for (const c of idea.conversations) {
      const row=el("div","ct-choice"), box=el("input"), title=el("label");
      box.type="checkbox";
      box.addEventListener("change",update);
      checks.set(c.key,box);
      title.append(box,el("strong","",c.title));
      row.append(title,hint(c.sourceName + " · " + count(c.messageCount,"message")));
      const details=el("details");
      details.append(el("summary","","Review messages"));
      const list=el("div");
      details.append(list);
      details.addEventListener("toggle",()=>{
        if (!dialog.open) return;
        list.replaceChildren();
        const messages=threads.get(c.key)?.records ?? [];
        let end=0;
        function more() {
          const limit=Math.min(end+12,messages.length);
          for (;end<limit;end++) {
            const m=messages[end];
            list.append(label(m.role+" · "+date(m.timestamp)),el("pre","",m.text));
          }
          if (end<messages.length) {
            const moreBtn=btn("More messages",()=>{moreBtn.remove();more();});
            list.append(moreBtn);
          }
        }
        if (details.open) more();
      });
      row.append(details); candidates.append(row);
    }
    const all=btn("Select all",()=>{
      const every=[...checks.values()].every(c=>c.checked);
      for (const c of checks.values()) c.checked=!every;
      all.textContent=every ? "Select all" : "Deselect all";
      update();
    });
    body.append(candidates,line(decision,all));
    const commit=guarded(dialog,body,async()=>{
      const keys=[...checks].filter(([,box])=>box.checked).map(([key])=>key);
      const result=Continuity.accept(data,idea,keys,name.value);
      await save(result.data,"Project updated. Review your starting point.",result.id);
    });
  }
  function reviewPlace(p) {
    const {body,dialog}=modal("Save your place","ct-review");
    const input=el("textarea");
    input.id="ct-next-step"; input.value=p.nextStep; input.maxLength=1200; input.rows=4;
    input.spellcheck=false;
    const name=el("label","","What will you do next?");
    name.htmlFor=input.id;
    input.placeholder="Optional next step";
    const action=btn("Save place",()=>commit(),"primary ct-save-place");
    body.append(el("h3","",p.name),hint("Mark the current messages as reviewed. Next time you’ll see what changed since this point."),name,input,action);
    const commit=guarded(dialog,body,()=>save(Continuity.checkpoint(snapshot,p.id,input.value),"Review point saved."));
    input.focus();
  }
  function handoff() {
    const data = snapshot, scope=selected, p=project();
    const claims = [...new Map([...pinned, ...displayed().map(c=>[claimID(c),c])]).values()];
    const {dialog,body}=modal("Review AI handoff","ct-handoff");
    const choices=el("div","ct-options"), numbers=new Map();
    body.append(hint("Choose what to include. Nothing goes to an assistant. Source links stay on this device."),choices);
    const approved = el("input");
    approved.type="checkbox";
    approved.id="ct-approved";
    const approvalLabel=el("label","ct-check");
    approvalLabel.append(approved,document.createTextNode("I reviewed this exact text and want to copy it."));
    const text=el("textarea");
    text.id="ct-preview"; text.rows=8; text.spellcheck=false; text.autocomplete="off";
    text.setAttribute("autocorrect","off");
    const title=el("label","","Editable handoff"); title.htmlFor=text.id;
    const submit=btn("Copy reviewed text",copy,"primary ct-copy");
    const note=hint("");
    note.setAttribute("role","status");
    const options=[];
    const privateTerms=el("input");
    privateTerms.id="ct-terms";
    privateTerms.type="text"; privateTerms.spellcheck=false; privateTerms.autocomplete="off"; privateTerms.maxLength=450;
    privateTerms.placeholder="Optional names or terms, separated by commas";
    privateTerms.setAttribute("aria-label","Additional private terms to mask");
    const mask=btn("Mask details",()=>{
      text.value=Continuity.mask(text.value,privateTerms.value.split(","));
      invalidate();
    },"ct-mask");
    let reviewed = null, allowManualCopy = false, generated = "";
    function updateSelection(box) {
      if (text.value === generated) { rebuild(); return; }
      box.checked = !box.checked;
      invalidate();
      const {dialog: confirm,body: details} = modal("Replace your edits?", "ct-confirm");
      const keep = btn("Keep my edits",()=>confirm.close());
      const change = btn("Replace draft",()=>{
        if (!dialog.open || !valid(data)) return;
        box.checked = !box.checked;
        rebuild();
        confirm.close();
      },"primary ct-replace");
      details.append(hint("Changing the evidence will rebuild this handoff and discard your edits."),line(keep,change));
      keep.focus();
    }
    function needsMasking() {
      return text.value!==Continuity.mask(text.value,privateTerms.value.split(","));
    }
    function invalidate() {
      reviewed=null; allowManualCopy=false;
      approved.checked=false;
      const flagged=needsMasking();
      approved.disabled=!text.value.trim() || flagged;
      submit.disabled=true;
      mask.disabled=text.disabled;
      note.classList.toggle("ct-error",flagged);
      note.textContent=flagged ? "Possible private information detected. Use Mask details or remove it before review." :
        "Review names, secrets and instructions. Automatic redaction can miss private details.";
    }
    function rebuild() {
      const selected=options.filter(o=>o.box.checked);
      const included=selected.filter(o=>o.claim).map(o=>o.claim);
      const next=selected.some(o=>!o.claim)?p.nextStep:"";
      text.value=selected.length?Continuity.mask(Continuity.handoff(p?.name || "Selected conversations",included,next),
        privateTerms.value.split(",")):"";
      generated=text.value;
      text.placeholder="Select evidence above to create a draft.";
      text.disabled=!selected.length;
      invalidate();
    }
    for (const claim of [...claims,...(p?.nextStep?[null]:[])]) {
      const row=el("div","ct-choice");
      const box=el("input");
      box.type="checkbox";
      box.addEventListener("change",()=>updateSelection(box));
      box.checked=!!claim && pinned.has(claimID(claim));
      options.push({box,claim});
      const caption=el("label","ct-check");
      const copy=el("span");
      copy.append(label(claim?.kind || "Your next step"),el("span","ct-line",claim?.text || p.nextStep));
      caption.append(box,copy);
      row.append(caption);
      if (claim) row.append(refs(claim,numbers));
      choices.append(row);
    }
    text.addEventListener("input",invalidate);
    privateTerms.addEventListener("input",invalidate);
    for (const event of ["copy","cut","dragstart"]) text.addEventListener(event,e=>{
      if (!allowManualCopy || reviewed!==text.value) e.preventDefault();
    });
    approved.addEventListener("change",()=>{
      allowManualCopy=false;
      reviewed=approved.checked && text.value.trim() && !needsMasking() ? text.value : null;
      submit.disabled=!reviewed;
    });
    async function copy() {
      const chosen=options.filter(o=>o.box.checked);
      if (!dialog.open || !valid(data) || selected!==scope || !chosen.length ||
          !chosen.every(o=>!o.claim || o.claim.sources.every(c=>Continuity.resolve(data,scope,c)))) {
        invalidate(); note.textContent="The evidence changed. Close this draft and review fresh sources."; return;
      }
      if (!reviewed || !approved.checked || reviewed!==text.value || needsMasking()) { invalidate(); return; }
      const confirmed=reviewed;
      submit.disabled=true;
      try {
        await navigator.clipboard.writeText(confirmed);
        if (!dialog.open || confirmed!==reviewed) return;
        approved.checked=false;
        reviewed=null;
        note.textContent="Copied. Other apps may read your clipboard. Nothing was sent.";
      } catch {
        if (!dialog.open || confirmed!==reviewed) return;
        allowManualCopy=true;
        text.focus(); text.select();
        note.textContent="Clipboard access is unavailable here. Press Command+C or Ctrl+C to copy the selected text.";
        submit.disabled=false;
      }
    }
    body.append(title,text,line(privateTerms,mask),approvalLabel,line(submit),note);
    rebuild();
  }

  function renderRail() {
    rail.replaceChildren();
    const list=el("div","ct-projects");
    list.append(label("Projects"));
    if (overview.projects.length > 6) {
      const filter=el("input","ct-filter");
      filter.type="search"; filter.placeholder="Find a project";
      filter.setAttribute("aria-label","Find a project"); filter.autocomplete="off"; filter.spellcheck=false;
      filter.addEventListener("input",()=>{
        const query=filter.value.trim().toLocaleLowerCase();
        for (const name of list.querySelectorAll(".ct-project strong")) {
          name.parentElement.hidden=!name.textContent.toLocaleLowerCase().includes(query);
        }
      });
      list.append(filter);
    }
    for (const project of overview.projects) {
      const pick=btn("",()=>choose(project.id),"ct-project");
      const changes = project.added + project.changed + project.removed;
      const detail = project.reviewedAt!=null && changes
        ? (project.added===changes ? changes+" new" : project.changed===changes ? changes+" edited" :
            project.removed===changes ? changes+" removed" : count(changes,"update"))
        : project.updatedAt!=null ? date(project.updatedAt) : "";
      pick.append(el("strong","",project.name),el("small","",count(project.conversationCount,"conversation")+
        (detail?" · "+detail:"")));
      pick.setAttribute("aria-pressed",String(project.id===selected));
      list.append(pick);
    }
    const all=btn(allLabel,()=>choose(null),"ct-project");
    all.setAttribute("aria-pressed",String(selected===null));
    list.append(all);
    if (actions.projects) list.append(btn("Manage projects",actions.projects,"ct-link"));
    rail.append(list);
    if (overview.suggestions.length || Continuity.state(snapshot).dismissed.length) {
      const hints=el("div","ct-ideas");
      hints.append(label("Suggested projects"));
      for (const idea of overview.suggestions) {
        const box=el("div","ct-idea");
        const dismiss=btn("Dismiss",async()=>{
          try { await save(Continuity.dismissed(snapshot,idea),"Suggestion dismissed."); }
          catch (e) { announce(e.message,true); }
        },"ct-link ct-dismiss");
        const review=btn("Review",()=>reviewSuggestion(idea),"ct-inspect");
        review.setAttribute("aria-label","Review "+idea.name);
        box.append(el("small","",idea.projectID?"Suggested addition":"New project"),
          el("strong","",idea.name),hint(reason(idea)),line(review,dismiss));
        hints.append(box);
      }
      if (Continuity.state(snapshot).dismissed.length) {
        hints.append(btn("Restore dismissed",async()=>{
          try { await save(Continuity.dismissed(snapshot),"Suggestions restored."); }
          catch (e) { announce(e.message,true); }
        },"ct-link ct-restore"));
      }
      rail.append(hints);
    }
    if (actions.library) {
      rail.append(btn(snapshot.records.length?"View dataset":"Import conversations",actions.library,"ct-link ct-library"));
    }
  }

  function choose(id,reset=false) {
    rail.parentElement.classList.remove("ct-browsing");
    rail.previousElementSibling.setAttribute("aria-expanded","false");
    if (id===selected && !reset) { field?.focus(); return; }
    if (job) job.abort();
    job=null;
    selected=id; turns=[]; context=[]; pinned.clear();
    renderRail();
    renderProject();
    announce("");
    field?.focus();
  }

  async function ask(question) {
    const data=snapshot, scope=selected;
    const value=question.trim().slice(0,1200);
    if (!value || composing) return;
    if (!valid(data)) { announce("Your evidence changed. Reopen Home to refresh.",true); return; }
    job?.abort();
    const op=job=new AbortController();
    field.value="";
    field.disabled=true;
    announce("Searching on this device…");
    const cancel=btn("Cancel",()=>{ op.abort(); field.disabled=false; field.value=value; announce(""); },"ct-link");
    alert.append(" ",cancel);
    try {
      const answer=await Continuity.run(ContinuityEngine.askSteps(data,value,{projectID:scope,context}),op.signal);
      if (op.signal.aborted || !valid(data) || scope!==selected) return;
      Continuity.bind(data, scope, answer.claims);
      context=answer.context;
      turns=[...turns,{question:value,answer}].slice(-12);
      renderAnswer();
      announce("");
      field.placeholder="Ask a follow-up…";
    } catch (e) {
      if (!op.signal.aborted) announce("Search couldn’t verify the source. Try refreshing the project.",true);
    } finally {
      if (op===job) {
        field.disabled=false; job=null;
        if (window.innerWidth > 700 && !actions.server) field.focus({preventScroll:true});
      }
    }
  }

  function renderAnswer() {
    stream.replaceChildren();
    const p=project(), last=turns.at(-1);
    if (last) {
      const prompts=focusPane.querySelector(".ct-suggestions");
      prompts.replaceChildren(...last.answer.followUps.map(q=>btn(q,()=>ask(q),"ct-prompt-link")));
      prompts.hidden=!last.answer.followUps.length;
      const request=el("div","ct-prompt",last.question);
      const answers=el("div","ct-answers");
      answers.append(request,el("p","ct-answer",last.answer.answer));
      stream.append(answers);
    } else if (p) {
      stream.append(label("Where you left off"));
      if (p.nextStep) stream.append(el("div","ct-step","Your next step · "+p.nextStep));
    }
    const claims=displayed();
    if (claims.length) stream.append(evidence(claims));
    else if (!last && p) {
      stream.append(hint(p.conversationCount?"No clear decision yet. Ask about a detail in the conversations."
        :"Include a conversation to see evidence here."));
    } else if (!last) {
      stream.append(hint("Ask about a phrase, a decision or something you tried. Answers quote your saved messages."));
    }
    const actionsRow=line();
    if (claims.length || pinned.size || p?.nextStep) actionsRow.append(btn(buttonLabel(),handoff,"primary ct-handoff-open"));
    if (p && p.messageCount) {
      actionsRow.append(btn("Save your place",()=>reviewPlace(p),"ct-review-place"));
      if (actions.brief) actionsRow.append(btn("Build brief",()=>actions.brief(snapshot,ProjectMembership.projectList(snapshot).find(item=>item.id===p.id)),"ct-brief"));
    }
    if (last) actionsRow.append(btn("Clear conversation",()=>choose(selected,true),"ct-link ct-reset"));
    stream.append(actionsRow);
    if (turns.length>1) {
      const past=el("details","ct-past");
      past.append(el("summary","","Earlier questions (" + (turns.length-1) + ")"));
      for (const item of turns.slice(0,-1).reverse()) {
        past.append(el("h3","",item.question),hint(item.answer.answer),evidence(item.answer.claims));
      }
      stream.append(past);
    }
  }
  function renderProject() {
    const p=project();
    focusPane.replaceChildren();
    if (!snapshot.records.length) {
      if (actions.server) {
        focusPane.append(heading("Start here","No entries in this context yet"),hint("Open Entries to add or view contributions. Home uses only entries you can read."));
        return;
      }
      focusPane.append(heading("Start here","Bring in your first conversation"),
        hint("Choose just the chats or notes you want to use. Home looks for related conversations and suggests projects for you to review."));
      if (actions.library) focusPane.append(btn("Choose sources",actions.library,"primary ct-import"));
      return;
    }
    const meta = p ? (p.reviewedAt!=null ? "Reviewed "+date(p.reviewedAt) : "Recent work") : actions.server ? "This context" : "Search your vault";
    focusPane.append(heading(meta,p?.name || allLabel));
    if (p) {
      const updates=[p.added && p.added+" new", p.changed && p.changed+" edited", p.removed && p.removed+" removed"].filter(Boolean);
      const summary=p.reviewedAt!=null
        ? (updates.length ? updates.join(" · ")+" since review" : "No changes since review")
        : count(p.messageCount,"message")+" · "+count(p.conversationCount,"conversation");
      const info=line(hint(summary));
      if (p.reviewedAt!=null) info.append(btn("What changed?",()=>ask("What changed since my last review?"),"ct-link ct-changes"));
      focusPane.append(info);
    }
    const form=el("form","ct-ask");
    form.autocomplete="off";
    field=el("input");
    field.type="text"; field.id="ct-question"; field.maxLength=1200; field.required=true;
    field.spellcheck=false;
    field.setAttribute("autocorrect","off");
    field.setAttribute("aria-label",p?"Ask about "+p.name:"Ask across conversations");
    field.placeholder=p?"Ask about this project…":"Ask across conversations…";
    const send=el("button","primary","Ask");send.type="submit";
    form.append(field,send);
    form.addEventListener("submit",event=>{event.preventDefault(); ask(field.value);});
    const prompts=line();
    prompts.classList.add("ct-suggestions");
    const example=actions.sample && p?.id==="23452345-a1a1-4b4b-8181-0123456789ab";
    for (const q of example?["Why did we move the release?","What still needs testing?","Who will retest it?"]
      : ["What did we decide?", "What is still open?", "Where did we leave off?"]) {
      prompts.append(btn(q,()=>ask(q),"ct-prompt-link"));
    }
    stream=el("div","ct-stream");
    stream.setAttribute("aria-live","polite");
    focusPane.append(form,prompts,stream);
    renderAnswer();
  }
  async function open(scope=selected, message="") {
    // Navigation, tag updates and brief caching do not change the evidence.
    // Keep the thread and pins only while every evidence collection is identical.
    if (composing && !message) return;
    const latest=actions.get();
    if (job && latest===snapshot && !message && scope===selected) return;
    if (overview && latest && scope===selected && !message) {
      if (latest===snapshot) return;
      if (["records","projects","recordProjects","projectEvidenceOverrides","continuity"]
          .every(key=>latest[key]===snapshot[key])) {
        hide();
        snapshot=latest;
        return;
      }
    }
    clear();
    snapshot=actions.get();
    const data=snapshot;
    if (!data) return;
    const op=job=new AbortController();
    const header=el("div","ct-homebar");
    const title=heading(actions.server?"Local session":actions.sample?"Sample · clears on exit":temporary()?"Reader · session only":"On this device","Pick up where you left off");
    header.append(title);
    if (actions.refresh) header.append(btn(actions.refreshLabel || "Refresh sources",actions.refresh,"ct-refresh"));
    alert=el("p","ct-alert");
    alert.setAttribute("role","status");
    const body=el("div","ct-layout");
    rail=el("aside","ct-rail");
    rail.setAttribute("aria-label","Choose a project");
    focusPane=el("section","ct-content");
    const browse=btn("",()=>{
      const expanded=body.classList.toggle("ct-browsing");
      browse.setAttribute("aria-expanded",String(expanded));
      if (!expanded) focusPane.scrollIntoView({block:"nearest"});
    },"ct-browse");
    browse.setAttribute("aria-expanded","false");
    body.append(browse,rail,focusPane);
    host.append(header,alert,body);
    announce("Finding recent work…");
    try {
      const result=await Continuity.run(ContinuityEngine.homeSteps(data),op.signal);
      if (op.signal.aborted || !valid(data) || op!==job) return;
      Continuity.bindHome(data,result.projects);
      job=null;
      overview=result;
      selected=overview.projects.some(p=>p.id===scope) || scope===null ? scope : overview.projects[0]?.id ?? null;
      browse.textContent="Switch project" + (overview.suggestions.length ? " · "+count(overview.suggestions.length,"suggestion") : "");
      renderRail();
      renderProject();
      const tip=actions.server?"Loaded entries only. Project choices and notes stay in this browser session.":actions.sample?"":temporary()?"Changes last until lock. This reader leaves the original file untouched.":"";
      if (actions.server && selected===null && data.records.length) await ask("Where did we leave off?");
      if (valid(data)) announce([message,tip].filter(Boolean).join(" "));
    } catch (e) {
      if (job===op) job=null;
      if (!op.signal.aborted) announce("Couldn’t open project evidence. Your dataset is still available.",true);
    }
  }
  return {open,hide,clear};
}
