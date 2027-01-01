"use strict";

// One local, read-only model selection can serve every inference feature.
// Only a user-approved file handle may persist. No GGUF bytes, file paths,
// vault contents or inference history enter browser storage.
const ModelInstaller = (() => {
  let active = false, generation = 0, pending = null, saved = null, file = null;
  let status = "", error = false, useFileInput = false, transaction;
  const views = new Set();
  const canceled = () => new DOMException("Model selection canceled", "AbortError");
  function check(ticket) {
    if (!active || generation !== ticket) throw canceled();
  }
  function supportsLink() {
    try {
      // The standalone desktop renderer uses a disposable, permission-denying partition.
      return !useFileInput && !globalThis.bymyselfAIHistories && typeof globalThis.showOpenFilePicker === "function"
        && Boolean(globalThis.indexedDB);
    } catch { return false; }
  }
  function link(ticket, action, value) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("bymyself-offline-model", 1);
      let blocked = false;
      request.onblocked = () => { blocked = true; reject(new Error("Storage busy")); };
      request.onupgradeneeded = () => request.result.createObjectStore("links");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) { db.close(); return; }
        try {
          check(ticket);
          const tx = transaction = db.transaction("links", action === "get" ? "readonly" : "readwrite");
          tx.onabort = () => reject(tx.error || canceled());
          const store = tx.objectStore("links");
          const op = action === "put" ? store.put(value, "qwen") : store[action]("qwen");
          tx.oncomplete = () => resolve(op.result);
        } catch (e) { reject(e); }
        finally { db.close(); }
      };
    });
  }
  function refresh(message = "", failed = false, installed = false) {
    status = message;
    error = failed;
    for (const update of views) update(installed);
  }
  async function validate(candidate, ticket) {
    check(ticket);
    if (!NarrativeModel.supportsSize(candidate.size)) throw new Error(NarrativeModel.formatError);
    const header = await candidate.slice(0, NarrativeModel.headerBytes).arrayBuffer();
    check(ticket);
    // Validate the same tensor layout, file bounds and tokenizer used at inference.
    try {
      ProjectNarrative.classificationPlan(new Uint8Array(header), candidate.size, ProjectNarrative.topicLabels());
    } catch { throw new Error(NarrativeModel.formatError); }
  }
  function invalidate() {
    ++generation;
    try { transaction?.abort(); } catch {} // Already committed.
    transaction = null;
    pending = null;
  }
  function lock() {
    active = false;
    invalidate();
    file = saved = null;
    refresh();
  }
  async function select(source, owner) {
    if (!active || pending) return;
    const ticket = ++generation;
    pending = owner;
    refresh("Checking local model…");
    let found, handle;
    try {
      if (source === "restore") {
        try { handle = await link(ticket, "get"); } catch { return; }
        check(ticket);
        if (!handle || handle.kind !== "file") return;
        saved = handle;
        if (await handle.queryPermission({mode:"read"}) !== "granted") return;
      } else if (source === "reconnect") {
        handle = saved;
        if (await handle.requestPermission({mode:"read"}) !== "granted") throw new Error();
      } else if (source === "install") {
        try { [handle] = await globalThis.showOpenFilePicker({multiple:false}); }
        catch (e) {
          check(ticket);
          if (e?.name === "AbortError") return;
          useFileInput = true;
          error = true;
          status = "File linking is blocked. Choose Install model again for this session.";
          return;
        }
      }
      check(ticket);
      found = handle ? await handle.getFile() : source;
      await validate(found, ticket);
      if (handle && source === "install") {
        try {
          await link(ticket, "put", handle);
          check(ticket);
          saved = handle;
        } catch { check(ticket); } // Storage may be disabled, full, or ephemeral.
      }
      check(ticket);
      file = found;
    } catch (e) {
      if (generation !== ticket) return;
      if (e?.name !== "AbortError") {
        error = true;
        status = e?.message === NarrativeModel.formatError ? NarrativeModel.formatError :
          saved ? "The saved file is unavailable. Reconnect or remove the link and install again."
          : "Couldn’t open that local file. Try again or choose a file for one run.";
      }
    } finally {
      if (generation === ticket) {
        pending = transaction = null;
        refresh(error ? status : "", error, Boolean(file && source !== "restore"));
      }
    }
  }
  async function unlock() {
    if (active) return;
    active = true;
    if (supportsLink()) await select("restore", "restore");
    else refresh();
  }
  async function remove() {
    if (!active || pending) return;
    const ticket = ++generation;
    pending = "remove";
    refresh("Removing model link…");
    try {
      if (saved) await link(ticket, "delete");
      check(ticket);
      file = saved = null;
      pending = transaction = null;
      refresh("Model removed. Your file is unchanged.");
    } catch {
      if (generation !== ticket) return;
      pending = transaction = null;
      refresh("Couldn’t remove the saved link. Check browser storage and try again.", true);
    }
  }
  async function resolve() {
    if (!active || !file) throw canceled();
    if (!saved) return file;
    const ticket = generation, handle = saved;
    try {
      if (await handle.queryPermission({mode:"read"}) !== "granted") throw new Error();
      check(ticket);
      // A fresh File guards against stale snapshots after a change on disk.
      const latest = await handle.getFile();
      check(ticket);
      if (latest.lastModified !== file.lastModified || latest.size !== file.size) {
        throw new Error();
      }
      return latest;
    } catch {
      check(ticket);
      file = null;
      refresh("Model access or file contents changed. Reconnect to verify the file again.", true);
      throw new Error(status);
    }
  }
  function mount(host, changed = () => {}) {
    const install = document.createElement("button");
    install.type = "button";
    install.className = "install-model";
    const forget = document.createElement("button");
    forget.type = "button";
    forget.className = "remove-model";
    forget.textContent = "Remove model";
    forget.title = "Remove the model link without deleting the GGUF file";
    const state = document.createElement("span");
    state.className = "install-state";
    state.setAttribute("role", "status");
    const input = document.createElement("input");
    input.type = "file";
    input.className = "install-file";
    input.hidden = true;
    let pickerTicket;
    install.addEventListener("click", () => {
      if (!active || pending) return;
      if (saved) return select("reconnect", host);
      if (supportsLink()) return select("install", host);
      pickerTicket = generation;
      input.click();
    });
    input.addEventListener("change", () => {
      const picked = input.files[0];
      input.value = "";
      if (picked && pickerTicket === generation) return select(picked, host);
    });
    forget.addEventListener("click", remove);
    function update(installed) {
      install.textContent = saved ? "Reconnect" : "Install model";
      install.hidden = Boolean(file);
      forget.hidden = !saved && !file;
      install.disabled = forget.disabled = !active || Boolean(pending);
      state.classList.toggle("install-error", error);
      state.textContent = status || (file ? saved ? "Installed · linked in this browser." :
        "Installed for this session · clears on lock or exit." :
        saved ? "Reconnect to allow read access to the installed model." :
        supportsLink() ? "Choose a local GGUF. This browser will try to remember a read-only link." :
        "Choose a local GGUF once for this session. Clears on lock or exit.");
      changed(installed);
    }
    host.append(install, forget, state, input);
    views.add(update);
    update(false);
    return () => {
      views.delete(update);
      if (pending === host) {
        invalidate();
        refresh();
      }
    };
  }
  return { mount, unlock, lock, resolve, get file() { return file; } };
})();

// Corrections belong to a single message. They do not change project scope,
// earlier evaluations or the latest classifier result. [] is an explicit choice.
const TopicCorrections = (() => {
  let editor;
  function get(data, record) {
    const topics = data?.manualTopics;
    if (!topics || !record || !Object.hasOwn(topics,record.id)) return null;
    const values = topics[record.id];
    return Array.isArray(values) ? values : null;
  }
  function apply(data, record, values, labels) {
    if (!data?.records?.includes(record) || data.records.some(r=>r!==record && r.id===record.id)) {
      throw new Error("This message changed. Reopen it in Dataset.");
    }
    if (values !== null && (!Array.isArray(values) || values.length>3 ||
        new Set(values).size!==values.length || values.some(tag=>!labels.includes(tag)))) {
      throw new Error("Choose up to three supported topics.");
    }
    const manualTopics = Object.assign(Object.create(null),data.manualTopics);
    if (values === null) delete manualTopics[record.id];
    else manualTopics[record.id]=values.slice();
    const next={...data,manualTopics};
    if (!Object.keys(manualTopics).length) delete next.manualTopics;
    return next;
  }
  function close() {
    if (!editor) return;
    const previous=editor;
    editor=null;
    previous.close();
    previous.replaceChildren();
    previous.remove();
  }
  function open({data,record,model,labels,temporary,commit}) {
    if (editor || !data || !record) return;
    const dialog=editor=document.createElement("dialog");
    dialog.id="topic-review";
    dialog.setAttribute("aria-labelledby","topic-review-title");
    const el=(type,text,cls)=>{
      const node=document.createElement(type);
      if (text) node.textContent=text;
      if (cls) node.className=cls;
      return node;
    };
    const button=(label,id,action)=>{
      const control=el("button",label);
      control.type="button";
      control.id=id;
      control.addEventListener("click",action);
      return control;
    };
    const title=el("h2","Edit topics");
    title.id="topic-review-title";
    const previous=get(data,record);
    const selected=previous ?? model;
    const summary=Array.isArray(model) ? model.join(" · ") || "Unclassified" : "No result yet";
    const original=el("p","Last model result · "+summary,"topic-note");
    const excerpt=el("p",record.text.slice(0,240)+(record.text.length>240?"…":""),"topic-message");
    const note=el("p",temporary ? "For this session only. Changes clear on lock or exit." :
      "Save the encrypted vault to keep your correction.","topic-note");
    const choices=el("fieldset");
    choices.append(el("legend","Choose up to three topics for this message"));
    const grid=el("div","","topic-grid");
    const inputs=[];
    for (const name of [...labels,"Unclassified"]) {
      const input=document.createElement("input");
      input.type="checkbox";
      input.value=name;
      input.checked=Array.isArray(selected) && (name==="Unclassified" ? !selected.length : selected.includes(name));
      const label=el("label");
      label.append(input,document.createTextNode(name));
      grid.append(label);
      inputs.push(input);
    }
    choices.append(grid);
    const none=inputs.at(-1);
    // Preserve the user's priority order, including corrections made on Mac.
    const selectedValues=new Set(Array.isArray(selected) ? selected.filter(tag=>labels.includes(tag)) : []);
    let saving=false;
    const feedback=el("p","","topic-note");
    feedback.setAttribute("role","status");
    const cancel=button("Cancel","topic-cancel",close);
    const submit=button(temporary ? "Apply for session" : "Apply correction","topic-apply",()=>save([...selectedValues]));
    submit.className="primary";
    const revert=button("Use model result","topic-revert",()=>save(null));
    revert.hidden=previous===null;
    const actions=el("div","","topic-actions");
    actions.append(submit,revert,cancel);
    function refresh() {
      const count=selectedValues.size;
      for (const input of inputs) input.disabled=input!==none && !input.checked && count>=3;
      feedback.textContent=none.checked ? "Unclassified selected." :
        count===3 ? "Three topics selected. Deselect one to choose another." : count+" of 3 topics selected.";
      submit.disabled=saving || (!count && !none.checked);
    }
    for (const box of inputs) box.addEventListener("change",()=>{
      if (box===none && box.checked) {
        for (const item of inputs) if (item!==none) item.checked=false;
        selectedValues.clear();
      } else if (box.checked) {
        none.checked=false;
        selectedValues.add(box.value);
      } else selectedValues.delete(box.value);
      refresh();
    });
    async function save(values) {
      if (saving || editor!==dialog || !dialog.open || (values!==null && submit.disabled)) return;
      saving=true;
      choices.disabled=submit.disabled=revert.disabled=cancel.disabled=true;
      feedback.textContent="Applying…";
      try {
        await commit(apply(data,record,values,labels));
        if (editor===dialog) close();
      } catch {
        if (editor!==dialog) return;
        saving=choices.disabled=revert.disabled=cancel.disabled=false;
        refresh();
        feedback.textContent="Couldn’t apply the correction. Your previous topics are unchanged.";
      }
    }
    dialog.addEventListener("cancel",event=>{ event.preventDefault(); if (!saving) close(); });
    dialog.addEventListener("close",()=>{ if (editor===dialog) close(); },{once:true});
    dialog.append(title,excerpt,original,choices,feedback,
      el("p","Both classifiers skip your corrections. “Use model result” restores the previous result and lets you classify this message again. Projects stay unchanged.","topic-note"),
      note,actions);
    document.body.append(dialog);
    refresh();
    dialog.showModal();
    (inputs.find(item=>item.checked) || inputs[0]).focus();
  }
  return {get,apply,open,close};
})();

// One instance per document. Model text is never attached to the vault or exported.
const ModelActivity = (() => {
  const calls = [], active = new Set(), labelCounts = new Map();
  let ui, selected = null, choose, options = {}, pageEnd = 0, state = "", issue = "", keep = false;
  let projectRun;
  let filter = "", matches = [], cleared = false, lastClassification = null;
  const pageSize = 40;
  const time = new Intl.DateTimeFormat(undefined, {hour:"numeric", minute:"2-digit", second:"2-digit"});
  const visible = () => filter ? matches : calls;
  const following = () => !filter && !selected;
  function el(tag, text, cls) {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (cls) item.className = cls;
    return item;
  }
  function button(text, action, cls) {
    const b = el("button", text, cls);
    b.type = "button";
    b.addEventListener("click", action);
    return b;
  }
  function updateText(node,value) {
    if (node.textContent !== value) node.textContent = value;
  }
  // Event arrays are immutable vault snapshots or append-only in-flight runs.
  // No records, prompts, or labels enter the memoized counters.
  const totals = new WeakMap();
  function countEvents(events) {
    let result = totals.get(events);
    if (!result || events.length < result.length) {
      result = {length:0, builtin:0, qwen:0, invalid:0, skipped:0, terms:0, input:0, output:0};
      totals.set(events,result);
    }
    while (result.length < events.length) {
      const event = events[result.length++];
      const input = Number.isSafeInteger(event?.inputTokens) ? event.inputTokens : 0;
      if (event?.engine === "qwen") {
        if (event.skipped) result.skipped++;
        else {
          result.qwen++;
          if (event.invalidOutput) result.invalid++;
        }
        result.input += input;
        result.output += Number.isSafeInteger(event.outputTokens) ? event.outputTokens : 0;
      } else {
        result.builtin++;
        result.terms += input;
      }
    }
    return result;
  }
  function summary(parts) {
    const result = {length:0, builtin:0, qwen:0, invalid:0, skipped:0, terms:0, input:0, output:0};
    for (const part of parts) {
      if (!Array.isArray(part)) continue;
      const values = countEvents(part);
      for (const field of Object.keys(result)) result[field] += values[field];
    }
    return result;
  }
  // Coverage is per message. History is per evaluation. The call log only
  // covers this session. Cache counts, never a second copy of record text.
  const coverageMemo=new WeakMap();
  function coverage(data,temporary) {
    const saved=data && coverageMemo.get(data);
    if (saved) return saved.result;
    const result={total:0,manual:0,qwen:0,builtin:0,unchecked:0,unclassified:0,skipped:0,pending:0};
    if (!data) return result;
    // Use the fixed topic list, never free-form strings or counts from the
    // evaluation history. A corrected multi-topic record can occupy several
    // categories, but can only add one to any individual count.
    const labels=new Map((options.labels ?? []).map(name=>[name.toLowerCase(),name]));
    const byTopic=new Map();
    for (const record of data.records) {
      result.total++;
      const id=record.id;
      const manual=TopicCorrections.get(data,record);
      const temporaryResult=temporary?.get(id);
      const tags=manual ?? temporaryResult ?? (data.recordTags && Object.hasOwn(data.recordTags,id)
        ? data.recordTags[id] : undefined);
      const engine=temporaryResult ? "qwen" : data.recordTagEngines?.[id];
      if (Array.isArray(tags) && !tags.length) result.unclassified++;
      if (Array.isArray(tags) && tags.length) {
        const seen=tags.length>1 ? new Set() : null;
        for (const tag of tags) {
          const name=typeof tag==="string" && labels.get(tag.toLowerCase());
          if (!name || seen?.has(name)) continue;
          seen?.add(name);
          byTopic.set(name,(byTopic.get(name) ?? 0)+1);
        }
      }
      if (manual!==null) { result.manual++; continue; }
      if (engine==="qwen-skipped") result.skipped++;
      if (!Array.isArray(tags)) result.unchecked++;
      else if (engine==="qwen") result.qwen++;
      else result.builtin++;
    }
    result.pending=result.total-result.manual-result.qwen-result.skipped;
    byTopic.set("Unclassified",result.unclassified);
    byTopic.set("Not evaluated",result.unchecked);
    coverageMemo.set(data,{result,byTopic});
    return result;
  }
  // Build the small set of links only on demand. Keep no message references
  // on controls, and wait for the batch snapshot before offering navigation.
  function topicPanel(byId,select) {
    const panel=byId("current-topics"), list=byId("current-topic-grid"), note=byId("current-topic-note");
    let shown;
    function clear() {
      shown=null;
      panel.open=false;
      list.replaceChildren();
      note.textContent="";
    }
    function refresh() {
      const data=options.data?.();
      panel.hidden=!data?.records?.length;
      if (panel.hidden || !panel.open) { if (shown) clear(); return; }
      if (options.run?.()) {
        if (shown!==true) {
          shown=true;
          list.replaceChildren();
          note.textContent="Current topics will refresh when this run ends.";
        }
        return;
      }
      coverage(data,options.temporary?.());
      const {byTopic}=coverageMemo.get(data);
      if (shown===byTopic) return;
      shown=byTopic;
      note.textContent="Choose a topic to replace the Dataset filters. Corrections take priority. "+
        "A message can count in several topics. Unclassified means no topic was assigned. Not evaluated means no result yet.";
      const rows=[...byTopic].sort(([a,n],[b,m])=>m-n || a.localeCompare(b));
      list.replaceChildren(...rows.map(([name,n])=>{
        const count=n.toLocaleString();
        const link=button(name,()=>{
          if (!panel.open || shown!==byTopic || options.run?.() || !list.contains(link)) return;
          panel.open=false;
          select(name);
        });
        link.dataset.topic=name;
        link.disabled=n===0;
        link.setAttribute("aria-label",name+" · "+count+(n===1 ? " message" : " messages")+" · Show in Dataset");
        link.append(el("strong",count));
        return link;
      }));
    }
    panel.addEventListener("toggle",refresh);
    return {refresh,clear};
  }
  function describe(data,history,run,reader=false,temporary=null) {
    const n=coverage(data,temporary);
    const total=n.total.toLocaleString()+(n.total===1?" message":" messages");
    const remaining=n.pending.toLocaleString()+" remaining for Qwen";
    const title=total+" · "+remaining+(n.manual ? " · "+n.manual.toLocaleString()+" protected" : "");
    const current="Latest topics by message · "+n.builtin.toLocaleString()+" built-in · "+n.qwen.toLocaleString()+
      " Qwen · "+n.manual.toLocaleString()+" manual · "+n.unchecked.toLocaleString()+" without a result. "+
      n.unclassified.toLocaleString()+" marked Unclassified.";
    const events=history.length.toLocaleString()+(reader ? " saved" : "")+(history.length===1 ? " evaluation" : " evaluations")+
      " · "+history.builtin.toLocaleString()+" built-in · "+history.qwen.toLocaleString()+" Qwen"+
      (history.invalid ? " (including "+history.invalid.toLocaleString()+" invalid)" : "")+
      " · "+history.skipped.toLocaleString()+" skipped.";
    const callsText=calls.length.toLocaleString()+(calls.length===1 ? " Qwen call" : " Qwen calls")+
      " in this log. Raw prompts and replies clear on lock.";
    const explanation="Checking the same message again adds to history. Skipped messages make no model call. "+
      "Narrative calls appear only in this log. Manual corrections stay protected."+
      (n.skipped ? " "+n.skipped.toLocaleString()+" messages without input are outside the remaining queue." : "")+
      (reader ? " The reader can recheck filtered messages. New labels last until lock." : "")+
      (run ? " Coverage updates when this run ends." : "");
    return {title,current,events,callsText,explanation};
  }
  // Only estimate a long Qwen batch once there is enough observed active
  // processing time. Model loading, paused time and skipped-only runs cannot
  // supply a useful estimate. Run objects are never retained by this timer.
  const clocks = new WeakMap();
  function estimate(run) {
    if (!run?.qwen || run.canceled || run.saving || run.completed >= run.total) return "";
    const now = Date.now();
    let clock = clocks.get(run);
    if (!clock) {
      clock = {time:0, last:null};
      clocks.set(run,clock);
    }
    if (clock.last !== null) clock.time += Math.max(0,now - clock.last);
    clock.last = run.paused || run.completed === 0 ? null : now;
    const observed = run.completed - 1;
    if (run.paused || observed < 8 || clock.time < 5000 || run.skipped > observed / 4) return "";
    const seconds = clock.time * (run.total - run.completed) / observed / 1000;
    const approx = seconds >= 3600 ? (Math.round(seconds/360) / 10).toLocaleString() + " h" :
      seconds >= 60 ? Math.ceil(seconds/60) + " min" : Math.max(1,Math.ceil(seconds)) + " sec";
    return "About " + approx + " left";
  }

  function build() {
    const dialog = el("dialog");
    dialog.id = "model-activity-dialog";
    dialog.setAttribute("aria-label", "Model Activity");
    const bar = el("div", undefined, "ma-bar");
    const status = el("p", undefined, "ma-status");
    const counts = el("p", undefined, "ma-counts");
    const history = el("div",undefined,"ma-bar ma-history");
    const totals = el("span");
    const evaluations = button("View evaluations",()=>{ dialog.close(); options.evaluations?.(); },"ma-evaluations");
    history.append(totals,evaluations);
    const breakdown=el("details",undefined,"ma-breakdown");
    const coverageTitle=el("summary"), coverageText=el("p");
    breakdown.append(coverageTitle,coverageText);
    const runBar = el("div",undefined,"ma-bar ma-run");
    const runState = el("span");
    const progress = el("progress");
    progress.setAttribute("aria-label","Classification progress");
    const pause = button("Pause",()=>options.pause?.(),"ma-pause");
    const stop = button("Stop",()=>projectRun ? projectRun.stop() : options.stop?.(),"ma-stop");
    runBar.append(runState,progress,pause,stop);
    const list = el("div", undefined, "ma-list");
    const detail = el("div", undefined, "ma-detail");
    const selector = el("select");
    selector.setAttribute("aria-label", "Model call");
    selector.addEventListener("change", () => {
      inspect(calls[Number(selector.value)]);
      browse(false);
    });
    const search = el("input",undefined,"ma-search");
    search.type = "search";
    search.placeholder = "Label, excerpt, source or #";
    search.setAttribute("aria-label","Find a call by label, excerpt, source or number");
    search.autocomplete="off";
    search.spellcheck=false;
    search.maxLength=140;
    search.setAttribute("autocorrect","off");
    search.value=filter;
    search.addEventListener("input",()=>findCalls(search.value));
    const follow = button("Follow latest", () => findCalls(""), "ma-follow");
    const clearButton = button("Clear log", () => {
      if (clearButton.disabled) return;
      forgetCalls();
      cleared = true;
      render();
    }, "ma-clear");
    clearButton.title="Clear Qwen prompts and replies in this session. Evaluation history is unchanged.";
    const setup = button("Set up classification", () => { dialog.close(); choose?.(); }, "ma-setup");
    const install = el("div", undefined, "model-installer");
    install.id = "activity-installer";
    const setupHint=el("p");
    const unmount = ModelInstaller.mount(install,()=>{
      setup.textContent=ModelInstaller.file ? "Open classification" : "Set up classification";
      setupHint.textContent=ModelInstaller.file ?
        "Qwen is ready on this device. Open classification and try one message to see its exact prompt and reply." :
        "To try a message, install the local Qwen2.5 1.5B Instruct Q4_K_M file (about 940 MiB), then open classification.";
    });
    const close = button("Back", () => dialog.close(), "ma-close");
    close.autofocus = true;
    const body = el("div", undefined, "ma-body");
    const side = el("div", undefined, "ma-side");
    const toggle = button("Find",()=>browse(!side.classList.contains("ma-browsing")),"ma-browse");
    toggle.setAttribute("aria-expanded","false");
    toggle.setAttribute("aria-label","Search and page through calls");
    function browse(show) {
      side.classList.toggle("ma-browsing",show);
      toggle.setAttribute("aria-expanded",String(show));
      toggle.textContent=show ? "Done" : "Find";
      if (show) search.focus();
    }
    const paging = el("div", undefined, "ma-bar ma-paging");
    const older = button("Older", () => movePage(-1),"ma-older");
    const newer = button("Newer", () => movePage(1),"ma-newer");
    const range = el("span",undefined,"ma-range");
    const opt = el("label");
    const check = el("input");
    check.type = "checkbox";
    check.checked = keep;
    check.addEventListener("change", () => { keep = check.checked; if (!keep) closeBrief(true); });
    opt.append(check, " Keep narrative text until lock");
    bar.append(el("h2","Model Activity"), follow, clearButton);
    const lock = document.getElementById("lock");
    if (lock && !lock.hidden && !lock.disabled) bar.append(button("Lock vault", () => lock.click(), "ma-lock"));
    bar.append(close);
    paging.append(older,range,newer);
    side.append(toggle,selector,search,list,paging);
    body.append(side, detail);
    const foot = el("div", undefined, "ma-bar");
    foot.append(el("small","Classification prompts and replies stay in memory until cleared or locked."), opt);
    dialog.append(bar, breakdown, history, runBar, status, counts, body, foot);
    dialog.addEventListener("close", () => {
      if (ui?.dialog !== dialog || dialog.open) return;
      unmount();
      dialog.replaceChildren();
      dialog.remove();
      ui = null;
      // Keep the user's place until lock, explicit clear, or Follow latest.
    });
    document.body.append(dialog);
    return {dialog,install,unmount,list,detail,selector,status,counts,follow,clearButton,setup,setupHint,
      older,newer,paging,range,search,history,totals,evaluations,runBar,progress,runState,pause,stop,
      breakdown,coverageTitle,coverageText};
  }
  function inspect(call,end=following() ? visible().length : pageEnd) {
    selected = call;
    pageEnd = end || visible().length;
    if (ui) ui.detail.scrollTop = 0;
    render();
  }
  function movePage(direction) {
    const view=visible();
    const end = following() ? view.length : pageEnd;
    const target = Math.min(view.length,end + direction*pageSize);
    if (target <= 0 || target === end) return;
    inspect(view[target-1],target);
    ui.list.scrollTop=0;
  }
  function excerpt(call) {
    return (call.kind === "classification" && call.passes.get(1)?.preview) || call.title;
  }
  function findCalls(value) {
    filter=value.trim();
    const query=filter.startsWith("#") ? filter.replace(/[,\s]/g,"") : filter.toLocaleLowerCase();
    // Search is an intentional snapshot, keeping results steady during a run.
    matches=filter ? calls.filter(c=>query.startsWith("#") ? "#"+(c.index+1)===query :
      [c.title,c.label,excerpt(c)].some(s=>s?.toLocaleLowerCase().includes(query))) : [];
    ui.rowCount = -1;
    if (!filter) ui.search.value="";
    inspect(matches.at(-1) || null,matches.length);
    ui.list.scrollTop=0;
  }
  function updateRows(current) {
    const view=visible();
    const end=following() ? view.length : pageEnd, lo=Math.max(0,end-pageSize);
    if (ui.first !== view[lo] || ui.last !== view[end-1] || ui.rowCount !== end-lo) {
      ui.first=view[lo];
      ui.last=view[end-1];
      ui.rowCount=end-lo;
      ui.list.replaceChildren();
      ui.selector.replaceChildren();
      ui.rows=[];
      for (let i=end-1;i>=lo;i--) {
        const call=view[i];
        const node=button("",()=>inspect(call),"ma-call");
        const title=el("strong"), preview=el("span",undefined,"ma-excerpt"), stamp=el("small");
        const option=new Option("",String(call.index));
        node.title=call.title;
        node.append(title,preview,stamp);
        ui.list.append(node);
        ui.selector.add(option);
        ui.rows.push({call,node,title,preview,stamp,option});
      }
      if (following()) ui.list.scrollTop=0;
    }
    for (const row of ui.rows) {
      const call=row.call;
      if (row.version!==call.version) {
        row.version=call.version;
        const text="#" + (call.index+1) + " · " + (call.label || call.state);
        updateText(row.title,text);
        updateText(row.preview,excerpt(call));
        updateText(row.stamp,time.format(call.when) + (call.label ? " · " + call.state : ""));
        updateText(row.option,text+" · "+excerpt(call));
      }
      if (row.selected !== (call===current)) {
        row.selected=call===current;
        row.node.setAttribute("aria-pressed",String(row.selected));
        row.option.selected=row.selected;
      }
    }
    ui.selector.hidden=!view.length;
    ui.search.hidden=!calls.length;
    ui.older.disabled=lo===0;
    ui.newer.disabled=end===view.length;
    ui.paging.hidden=view.length<=pageSize && !filter;
    const pageLabel = filter ? (view.length-end+1).toLocaleString()+"–"+(view.length-lo).toLocaleString()+" of "+view.length.toLocaleString()
      : "#"+(lo+1)+(lo+1===end ? "" : "–"+end);
    updateText(ui.range,view.length ? pageLabel : "0 matches");
    ui.dialog.classList.toggle("ma-empty", !calls.length);
  }

  function render(refreshList = true) {
    if (!ui?.dialog.open) return;
    const current = following() ? calls.at(-1) : selected;
    const run = projectRun || options.run?.();
    const latest = active.values().next().value;
    const busy = Boolean(run || state || latest);
    ui.clearButton.disabled = busy || !calls.length;
    ui.follow.disabled = following();
    ui.follow.hidden = !calls.length;
    ui.clearButton.hidden = !calls.length;
    const view = following() ? "" : filter ? " · Search snapshot · " + visible().length.toLocaleString() + (visible().length===1 ? " match" : " matches") :
      " · Viewing #" + (current.index+1).toLocaleString();
    const now = run?.canceled ? "Stopping" : run?.paused ? "Paused" : state || latest?.state || (run?.qwen && !run.saving ? "Running" : "Idle");
    updateText(ui.status,"Qwen2.5 1.5B · " + (run && !run.qwen && !latest ? "Idle" : now) + " · " +
      calls.length.toLocaleString() + (calls.length === 1 ? " session call" : " session calls") + view + (issue ? " · "+issue : ""));
    ui.runBar.hidden = !run;
    ui.pause.hidden = Boolean(projectRun);
    if (run) {
      const eta = estimate(run);
      updateText(ui.runState, projectRun ? projectRun.message : (run.qwen ? "Qwen" : "Built-in") + " · " +
        (run.saving ? "Saving" : run.canceled ? "Stopping" : run.paused ? "Paused" : "Checked") + " " +
        run.completed.toLocaleString() + " of " + run.total.toLocaleString() + (eta ? " · " + eta : ""));
      ui.progress.max = run.total;
      ui.progress.value = run.completed;
      ui.stop.disabled = ui.pause.disabled = Boolean(run.saving || run.canceled);
      updateText(ui.pause,run.paused ? "Resume" : "Pause");
    }
    if (refreshList) {
      const history=summary(options.history?.() || []);
      const snapshot=options.data?.();
      const counts=describe(snapshot,history,run,options.reader,options.temporary?.());
      ui.breakdown.hidden=!snapshot;
      updateText(ui.coverageTitle,(projectRun || current?.kind==="project" ? "Topic classification · " : "")+counts.title);
      updateText(ui.coverageText,[counts.current,counts.explanation,"Project scans leave message topics unchanged."].join(" "));
      ui.history.hidden=!history.length;
      updateText(ui.totals,counts.events);
      ui.evaluations.hidden=!options.evaluations || Boolean(document.querySelector("#brief-dialog[open],#project-match[open]"));
      ui.counts.hidden = !labelCounts.size;
      updateText(ui.counts, !labelCounts.size ? "" : "Labels in this log · " + [...labelCounts]
        .sort(([a, n], [b, m]) => m - n || a.localeCompare(b))
        .map(([label, count]) => label + " " + count.toLocaleString()).join(" · "));
      updateRows(current);
    }
    if (!current) {
      const heading = filter ? "No matching calls" : run && !run.qwen ? "Built-in classification" :
        run?.paused ? "Classification paused" : state || (cleared ? "Qwen log cleared" : "No Qwen calls yet");
      if (ui.emptyState === heading && ui.emptyBusy === busy) return;
      ui.emptyState = heading;
      ui.emptyBusy = busy;
      ui.current=null;
      ui.passes=null;
      ui.info=ui.label=null;
      ui.detail.replaceChildren(el("h3",heading));
      if (filter) {
        ui.detail.append(el("p","Try another label, source or excerpt. Follow latest to view all calls."));
        return;
      }
      ui.detail.append(el("p","Built-in tagging runs without Qwen. Evaluation history keeps labels and counts. Only Qwen prompts and replies from this session appear here."));
      if (!busy) {
        ui.detail.append(ui.setupHint,ui.install);
        if (choose && !document.querySelector("#brief-dialog[open],#project-match[open]")) ui.detail.append(ui.setup);
      }
      return;
    }
    ui.emptyState=null;
    // Keep selectable prompt text, focus and scroll position intact as the
    // model emits tokens. New passes are prepended without touching old ones.
    if (ui.current===current && ui.version===current.version) return;
    if (ui.current!==current || ui.redacted!==current.redacted) {
      ui.detail.scrollTop=0;
      ui.current=current;
      ui.redacted=current.redacted;
      ui.info=el("p","","ma-info");
      ui.label=el("strong","","ma-label");
      ui.passes=new Map();
      ui.detail.replaceChildren(ui.label,el("h3",current.title),ui.info);
      if (current.redacted) ui.detail.append(el("p","Narrative text cleared when the brief closed."));
    }
    ui.version=current.version;
    ui.label.hidden=!current.label;
    updateText(ui.label,current.label || "");
    updateText(ui.info,time.format(current.when)+" · "+current.state+
      (current.comparison ? " · "+current.comparison : "")+
      (current.detail && !current.label ? " · "+current.detail : ""));
    for (const pass of current.passes.values()) {
      let row=ui.passes.get(pass.index);
      if (!row) {
        row={heading:el("h4"),response:el("pre","","ma-response"),prompt:el("pre","","ma-prompt")};
        ui.passes.set(pass.index,row);
        const elements=[row.heading];
        if (!current.redacted) {
          elements.push(el("strong",current.kind==="classification" ?
            "Response · one topic or Unclassified" : current.kind==="project" ? "Response · project match" : "Raw response"),row.response,
            el("strong","Exact prompt"),row.prompt);
        }
        // The model emits passes in ascending order. Place them newest first.
        (current.redacted ? ui.info.nextElementSibling : ui.info).after(...elements);
      }
      updateText(row.heading,"Pass "+pass.index+" of "+pass.total+" · "+pass.inputTokens+
        " input · "+pass.outputTokens+(pass.outputTokens===1 ? " output token" : " output tokens")+
        (pass.cleaned ? " · wrapper removed" : "")+(pass.truncated ? " · shortened input" : ""));
      if (current.redacted) continue;
      updateText(row.response,pass.response || (pass.isComplete || current.done ?
        "No text returned." : "Waiting for the first token…"));
      updateText(row.prompt,pass.prompt);
    }
  }
  function open() {
    ui ??= build();
    if (!ui.dialog.open) ui.dialog.showModal();
    render();
    ui.list.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:"nearest"});
  }
  function start(kind, title) {
    issue="";
    const call = {kind, title: (kind === "classification" ? "Classification · " : kind === "project" ? "Project match · " : "Narrative · ") + title,
      state: kind === "classification" ? "Preparing input" : "Loading model", when: new Date(), passes: new Map(),
      index:calls.length,version:0};
    calls.push(call);
    active.add(call);
    options.onLogChange?.();
    render();
    return {
      receive(snapshot) {
        if (call.done) return;
        call.passes.set(snapshot.index, snapshot);
        call.version++;
        const prev = call.state;
        call.state = snapshot.isComplete ? "Checking result" : snapshot.outputTokens ? "Generating" : "Reading prompt";
        render(prev !== call.state);
      },
      finish(status, detail = "") {
        if (call.done) return;
        call.done = true;
        active.delete(call);
        call.version++;
        call.state = status;
        call.detail = detail;
        // Count the validated label once per completed classification. Raw model
        // text, narratives and interrupted or rejected responses are not outcomes.
        if (kind === "project" && status === "Completed") call.label = detail;
        if (kind === "classification" && status === "Completed" && detail) {
          call.label = detail;
          const previous=lastClassification;
          const prompt=call.passes.get(1)?.prompt, prior=previous?.passes.get(1)?.prompt;
          if (previous?.label===detail && prompt && prior) {
            call.comparison="Same topic as call "+(previous.index+1).toLocaleString()+" · "+
              (prior===prompt ? "identical prompt. The original messages may differ." : "different prompt.");
          }
          lastClassification=call;
          labelCounts.set(detail, (labelCounts.get(detail) || 0) + 1);
        }
        render();
      }
    };
  }
  function closeBrief(onlyFinished = false) {
    for (const call of calls) {
      if (call.kind !== "narrative" || call.redacted || (onlyFinished && !call.done)) continue;
      if (!call.done) { call.done = true; call.state = "Canceled"; active.delete(call); }
      if (!keep) {
        call.redacted = true;
        for (const [i,p] of call.passes) call.passes.set(i, {...p, response:"",prompt:"",preview:""});
      }
      call.version++;
    }
    render();
  }
  function forgetCalls() {
    for (const call of calls) { call.done = true; call.passes.clear(); }
    active.clear();
    calls.length = 0;
    labelCounts.clear();
    options.onLogChange?.();
    lastClassification=null;
    selected = null;
    pageEnd = 0;
    filter = issue = "";
    matches = [];
    if (ui) ui.search.value="";
  }
  function clear() {
    projectRun = null;
    forgetCalls();
    keep = false;
    cleared = false;
    state = "";
    const previous = ui;
    ui = null;
    if (previous) {
      previous.unmount();
      previous.dialog.close();
      previous.dialog.replaceChildren();
      previous.dialog.remove();
    }
  }
  return {start,open,clear,closeBrief,summary,estimate,coverage,topicPanel,describe,invalidateCoverage:data=>coverageMemo.delete(data),
    topics:TopicCorrections,refresh:()=>render(),
    projectProgress(run) { projectRun=run; render(false); },
    configure(action,host={}) { choose=action; options=host; },
    loading(message) { issue=""; state=message || "Loading model"; render(); },
    idle(message) { state=""; issue=message || ""; render(); }
  };
})();
