"use strict";

// A single in-memory project review. The host owns access to the current
// snapshot and the only operation that can replace or persist it.
const ProjectMatchView = (() => {
  let current;
  const number = n => n.toLocaleString();
  const count = (n, word) => number(n) + " " + word + (n === 1 ? "" : "s");

  function open(host) {
    if (current || host.get() !== host.data) return;
    const {data,project,temporary} = host;
    const defaults = ProjectMatch.settings(project,data);
    const dialog = document.createElement("dialog");
    dialog.id = "project-match";
    dialog.setAttribute("aria-labelledby","match-title");
    const {node,button,metadata,showSource} = ProjectSourceView(dialog);
    const active = () => current === review && dialog.open && host.get() === data;
    let savedData;
    const review = {dispose};
    current = review;
    let job, report, unmount, saving = false, saved = false, page = 0;
    const decisions = new Map();
    const scopeNote = host.sample ? "Fictional sample. Choices clear on exit." : temporary ? "Reader session only. Lock clears the results and choices." :
      "Save the encrypted vault after applying changes to keep them.";
    function check(text, className) {
      const label = node("label","pm-check"), input = node("input",className);
      input.type = "checkbox";
      label.append(input,text);
      return {label,input};
    }
    function phrases(id,title,placeholder,text) {
      const label = node("label","pm-field",title);
      const input = node("textarea");
      input.id = id;
      input.rows = 2;
      input.maxLength = 800;
      input.placeholder = placeholder;
      input.spellcheck = false;
      input.autocomplete = "off";
      input.setAttribute("autocorrect","off");
      input.setAttribute("autocapitalize","off");
      input.value = text;
      label.append(input);
      return {label,input};
    }
    const main = node("div","pm-main");
    const header = node("div","brief-header");
    const identity = node("div");
    const title = node("h2","","Find related chats");
    title.id = "match-title";
    const name = node("p","pm-project",project.name);
    name.title = project.name;
    identity.append(title,name);
    const close = button("brief-close","Close",()=>{ if (!saving) dispose(); });
    header.append(identity,close);
    const body = node("div","brief-scroll");
    const footer = node("div","pm-footer");
    const notice = node("p","pm-notice");
    notice.setAttribute("role","status");
    const activity = button("pm-activity","Model Activity",ModelActivity.open);
    const lock = button("pm-lock",host.sample ? "Exit sample" : "Lock vault",host.lock);
    const actions = node("div","pm-actions");
    main.append(header,body,footer);
    footer.append(notice,actions);
    dialog.append(main);

    // The review is a modal over Projects. It never requires an installation
    // to review text matches. Automatic changes require an explicit action.
    const setup = node("div","pm-setup");
    if (project.description.trim()) setup.append(node("p","pm-description",project.description));
    const modeLabel = node("label","pm-mode-label","Matching mode");
    const mode = node("select");
    mode.id = "match-mode";
    for (const [value,label] of [["manual","Manual"],["assisted","Assisted"],["automatic","Automatic"]]) {
      mode.add(new Option(label,value));
    }
    mode.value = defaults.mode;
    modeLabel.append(mode);
    const modeNote = node("p","pm-mode-note");
    modeNote.id = "match-mode-note";
    mode.setAttribute("aria-describedby",modeNote.id);
    const fields = node("div","pm-fields");
    const keywords = phrases("match-keywords","Project terms","e.g. Orchard, offline sync",defaults.keywords);
    const exclusions = phrases("match-exclusions","Terms to exclude","e.g. garden, fruit trees",defaults.exclusions);
    fields.append(keywords.label,exclusions.label);
    const useModel = check("Check candidates with local Qwen","pm-qwen");
    const installer = node("fieldset","model-installer");
    installer.id = "match-installer";
    installer.setAttribute("aria-label","Install local model for project matching");
    const broad = check("Check chats without a keyword match too","pm-broad");
    broad.input.checked=defaults.broad===true;
    const cost = node("p","brief-meta","Full scan · up to one model call per eligible chat. This can take a long time. Model-only matches always need review.");
    const force = check("Recheck unchanged chats with Qwen","pm-force");
    const modelBox = node("div","pm-model");
    const local = node("p","brief-meta");
    modelBox.append(local,installer,broad.label,cost,force.label);
    const confirm = check("Add strong matches to this project when the scan finishes.","pm-auto-consent");
    const notes = node("p","brief-meta","Matches cover entire conversations. Previous inclusions and exclusions are protected. "+scopeNote);
    setup.append(modeLabel,modeNote,fields,node("p","brief-meta","Optional. Separate phrases with commas or new lines. Included and excluded chats provide examples."),
      useModel.label,modelBox,confirm.label,notes);
    const start = button("primary pm-scan","Scan conversations",scan);
    const stop = button("pm-stop","Stop",cancel);
    const bar = node("progress","brief-progress");
    bar.setAttribute("aria-label","Project scan");
    const stage = node("h3","pm-stage");
    const loading = node("div","pm-loading");
    loading.append(stage,bar,node("p","brief-meta","Keep this window open. Stop discards this scan and leaves your project unchanged."));
    const modelFile = () => host.file?.() || ModelInstaller.file;
    const wantsModel = () => mode.value!=="manual" && useModel.input.checked;
    const auto = () => mode.value==="automatic";
    useModel.input.checked = Boolean(modelFile()) || auto();

    function setupState() {
      const manual=mode.value==="manual";
      modeNote.textContent = manual ? "Find literal project terms without Qwen. You choose each chat." :
        auto() ? "Only strong matches are added, and only when you start a scan. Requires local Qwen." :
        "Inspect the evidence and choose what belongs. No conversation is added until you apply your choices.";
      if (auto()) useModel.input.checked=true;
      useModel.label.hidden=manual;
      useModel.input.disabled=auto();
      confirm.label.hidden=!auto();
      modelBox.hidden=!wantsModel();
      cost.hidden=!broad.input.checked;
      installer.hidden=Boolean(host.file?.());
      local.textContent = host.file?.() ? "Using the temporary file selected for topic classification." :
        "Qwen2.5 1.5B Instruct · Q4_K_M GGUF. No uploads or downloads. Inspect the prompts and replies in Model Activity.";
      start.disabled = !data.records.length || (wantsModel() && !modelFile()) || (auto() && !confirm.input.checked);
      start.textContent = auto() ? "Scan & add strong matches" : "Scan conversations";
    }
    function showSetup() {
      if (!active() || job || saving) return;
      report = undefined;
      page = 0;
      decisions.clear();
      confirm.input.checked = false;
      body.replaceChildren(setup);
      actions.replaceChildren(lock,activity,start);
      say("");
      setupState();
      mode.focus();
    }
    function say(text,problem=false) {
      notice.textContent = text;
      notice.classList.toggle("pm-problem",problem);
    }
    function dispose() {
      if (current!==review) return;
      current = undefined;
      cancel();
      unmount?.();
      job = report = undefined;
      decisions.clear();
      keywords.input.value=exclusions.input.value="";
      dialog.close();
      dialog.replaceChildren();
      dialog.remove();
    }
    function cancel() {
      if (!job) return;
      const run=job;
      job=undefined;
      run.controller.abort();
      installer.disabled=false;
      run.call?.finish("Canceled");
      if (run.qwen) ModelActivity.projectProgress(null);
      if (current===review && active()) {
        showSetup();
        say("Scan stopped. No changes were applied.");
      }
    }
    async function scan() {
      if (!active() || job || saving || start.disabled) return;
      const settings = {mode:mode.value,keywords:keywords.input.value.trim(),exclusions:exclusions.input.value.trim(),
        broad:wantsModel() && broad.input.checked};
      const run = job = {controller:new AbortController(),qwen:wantsModel(),total:1,completed:0,
        message:"Screening conversations…",stop:cancel};
      const stillRunning=()=>active() && run===job;
      const progress = (completed,total) => {
        if (!stillRunning()) return;
        if (completed<run.completed || run.call) run.reranking = true;
        run.completed=completed;
        run.total=Math.max(total,1);
        bar.max=run.total;
        bar.value=completed;
        run.message=(run.reranking ? "Qwen" : "Screening")+" · "+number(completed)+" of "+number(total);
        stage.textContent=run.message;
        if (run.qwen) ModelActivity.projectProgress(run);
      };
      const receive = (i,event) => {
        if (!stillRunning()) return;
        if (run.callNumber!==i || !run.call) {
          run.callNumber=i;
          run.call=ModelActivity.start("project",project.name+" · Chat "+number(i));
        }
        run.call.receive(event);
        if (event.isComplete) {
          run.call.finish("Completed",event.response);
          run.call=undefined;
        }
      };
      installer.disabled=true;
      stage.textContent = run.message;
      bar.removeAttribute("value");
      body.replaceChildren(loading);
      actions.replaceChildren(lock,activity,stop);
      say("");
      stop.focus();
      if (run.qwen) ModelActivity.projectProgress(run);
      try {
        const file = run.qwen ? (host.file?.() || await ModelInstaller.resolve()) : null;
        if (!stillRunning()) return;
        const found=await ProjectMatch.scan({project,data,settings,file,force:run.qwen && force.input.checked,
          signal:run.controller.signal,progress,activity:receive});
        if (!stillRunning()) return;
        run.call?.finish("Completed");
        report=found;
      } catch {
        if (!stillRunning()) return;
        run.call?.finish("Failed");
      } finally {
        if (run===job) {
          installer.disabled=false;
          job=undefined;
          if (run.qwen) ModelActivity.projectProgress(null);
        }
      }
      if (!active()) return;
      if (!report) {
        showSetup();
        say("Couldn’t finish this scan. Check the model file or try Assisted without Qwen. Your previous choices are unchanged.",true);
      } else if (settings.mode==="automatic") {
        for (const item of report.rows) if (item.strong && item.verdict==="Related") decisions.set(item.key,"include");
        await apply();
      } else showResults();
    }

    const explain = node("p","pm-summary");
    const instructions = node("p","brief-meta");
    const list = node("ol","pm-results");
    const paging = node("div","pm-paging");
    const previous = button("pm-prev","Previous",()=>turn(-1));
    const next = button("pm-next","Next",()=>turn(1));
    const range = node("span","brief-meta");
    paging.append(previous,range,next);
    const save = button("primary pm-apply","Apply choices",apply);
    const again = button("pm-again","Change scan",showSetup);
    const pageSize=12;
    function turn(delta) {
      page+=delta;
      rows();
      body.scrollTop=0;
      list.querySelector("button")?.focus({preventScroll:true});
    }
    function summary() {
      const included=[...decisions.values()].filter(x=>x==="include").length;
      const excluded=decisions.size-included;
      say(number(included)+" to add · "+number(excluded)+" to exclude · "+number(report.rows.length-decisions.size)+" undecided");
      save.textContent=decisions.size ? "Apply choices" : "Keep scan settings";
    }
    function rows() {
      const offset=page*pageSize;
      list.start=offset+1;
      list.replaceChildren();
      const slice=report.rows.slice(offset,offset+pageSize);
      slice.forEach((item,index)=>{
        const row = node("li","pm-result");
        const line = node("div","pm-byline");
        const sourceData=saved ? savedData : data;
        const origin = ProjectMatch.resolve(item,sourceData);
        const source = button("brief-source","Source ["+(offset+index+1)+"]",()=>{
          if (current!==review || host.get()!==sourceData || saving) return;
          const passage=ProjectMatch.resolve(item,sourceData);
          if (!passage || passage.record.text.slice(passage.start,passage.end)!==item.quote) {
            say("The source has changed. Close and scan again.",true);
            return;
          }
          showSource(passage,offset+index+1,main,source,"Back to matches");
        });
        source.disabled=!origin;
        const label=item.verdict ? "Qwen · "+item.verdict : "Text match";
        line.append(node("strong","pm-strength",item.strong ? "Strong" : "Review"),
          node("span","brief-meta",label+" · "+number(item.score)+" evidence points"),source);
        const choiceLabel = node("label","pm-choice");
        const choice = node("select");
        choice.add(new Option("Undecided",""));
        choice.add(new Option("Include","include"));
        choice.add(new Option("Exclude","exclude"));
        choice.setAttribute("aria-label","Review chat "+(offset+index+1)+" · "+item.name);
        choice.disabled=!origin;
        choice.value=decisions.get(item.key) || "";
        choice.addEventListener("change",()=>{
          if (!active() || saving) return;
          if (choice.value) decisions.set(item.key,choice.value);
          else decisions.delete(item.key);
          summary();
        });
        choiceLabel.append(choice);
        const file=origin?.record.relativePath?.split(/[\\/]/).at(-1);
        const detail = count(item.messageCount,"message")+(origin ? " · "+metadata(origin.record) : "");
        const heading=node("h3","",file || origin?.record.sourceName || "Conversation "+(offset+index+1));
        const decision=decisions.get(item.key);
        row.append(line,heading,node("p","brief-meta",detail),
          node("blockquote","brief-excerpt",item.quote),node("p","pm-reason",item.reason),
          saved ? node("strong","pm-final",decision==="include" ? "Included" : decision==="exclude" ? "Excluded" : "Undecided") : choiceLabel);
        list.append(row);
      });
      paging.hidden=report.rows.length<=pageSize;
      previous.disabled=page===0;
      next.disabled=offset+pageSize>=report.rows.length;
      range.textContent=number(offset+1)+"–"+number(offset+slice.length)+" of "+number(report.rows.length);
    }
    function showResults() {
      const n=report.rows.length;
      explain.textContent=count(n,"candidate")+" · "+count(report.conversations,"conversation")+" · "+
        count(report.messages,"message")+" · "+number(report.skipped)+" protected · "+
        count(report.modelCalls,"Qwen call")+" · "+number(report.reused)+" reused";
      instructions.textContent=(n ? (report.rows.every(r=>r.score===0) ?
        "No matching terms. These are model-only guesses. Check the source before including a chat. " :
        "Choose Include or Exclude for each whole chat. Evidence points rank text matches and do not measure probability. ") :
        report.modelCalls===0 && !report.reused && wantsModel() && !broad.input.checked ?
        "No text candidates reached Qwen. Add specific project terms or enable the wider scan on New scan. " :
        "No new matches. Try a distinct project phrase or check the description. ") + scopeNote;
      body.replaceChildren(explain,instructions,list,paging);
      rows();
      actions.replaceChildren(lock,activity,again,save);
      summary();
      body.scrollTop=0;
      (list.querySelector("button") || again).focus({preventScroll:true});
    }
    async function apply() {
      if (!active() || !report || saving || saved) return;
      const include=[],exclude=[];
      for (const [key,value] of decisions) (value==="include" ? include : exclude).push(key);
      saving=true;
      close.disabled=true;
      actions.replaceChildren(lock,activity);
      say(temporary ? "Applying to this reader session…" : "Encrypting your choices…");
      try {
        const after=ProjectMatch.apply(report,include,exclude,data);
        await host.commit(data,after);
        if (current!==review) return;
        saved=true;
        savedData=host.get();
        const left=report.rows.length-decisions.size;
        body.replaceChildren(node("h3","",temporary ? "Applied for this session" : "Review applied"),
          node("p","pm-summary",number(include.length)+" added · "+number(exclude.length)+" excluded · "+number(left)+" undecided"),
          node("p","brief-meta",scopeNote));
        if (left) body.append(node("p","brief-meta","Open Find related chats in Assisted mode to review undecided matches."));
        if (report.rows.length) {
          page=0;
          rows();
          body.append(list,paging);
          body.scrollTop=0;
        }
        say("");
        close.textContent="Done";
        actions.replaceChildren(lock,activity);
      } catch {
        if (current!==review) return;
        if (active() && !auto()) showResults();
        else if (active()) showSetup();
        say("Couldn’t apply the review. Check your project and try again. No new choices were saved.",true);
      } finally {
        saving=close.disabled=false;
        if (current===review) close.focus();
      }
    }

    mode.addEventListener("change",()=>{confirm.input.checked=false;setupState();});
    useModel.input.addEventListener("change",setupState);
    broad.input.addEventListener("change",setupState);
    confirm.input.addEventListener("change",setupState);
    for (const control of [keywords.input,exclusions.input,broad.input,force.input]) {
      control.addEventListener("input",()=>{ if (auto()) { confirm.input.checked=false; setupState(); } });
    }
    dialog.addEventListener("cancel",event=>{
      event.preventDefault();
      const sourceBack=dialog.querySelector(".brief-back");
      if (sourceBack) sourceBack.click();
      else if (!saving) dispose();
    });
    dialog.addEventListener("close",dispose,{once:true});
    document.body.append(dialog);
    dialog.showModal();
    unmount=ModelInstaller.mount(installer,setupState);
    showSetup();
  }
  return {open,clear:()=>current?.dispose()};
})();
