"use strict";

// In-memory controls shared by portable, desktop and the encrypted reader.
// Search a folded copy. Always display the untouched message and UTF-16 spans.
const DatasetSearch = (() => {
  const fold = value => value.normalize("NFD").replace(/\p{M}+/gu,"").toLowerCase();
  const roles = ["user","assistant","transcript"];
  const quotes = new Map([['"','"'],["“","”"],["«","»"],["‘","’"],["'","'"]]);
  const plain = value => !value || value==="any" ? "" : value;
  const title = value => value[0].toUpperCase()+value.slice(1);
  // A speaker describes the outer record. A Codex approval history may
  // contain many quoted turns. Only recognize the same envelopes as Home.
  const isReview = record => typeof ProjectBriefEngine!=="undefined" &&
    typeof record.text==="string" && ProjectBriefEngine.isReview(record.text);
  const speaker = record => [record.role,isReview(record) && "Review history"].filter(Boolean).join(" · ");
  function parse(value,role,topic,scope,labels,history) {
    let text=value.trim(), conflictField="";
    const typed={role:"",topic:"",history:""};
    while (text) {
      const part=/^(role|topic|history):(\S+)(?:\s+|$)/i.exec(text);
      if (!part) break;
      const key=fold(part[2]);
      const field=part[1].toLowerCase();
      let choice=key;
      if (field==="role") {
        if (!roles.includes(key) && key!=="any") break;
      } else if (field==="history") {
        if (key!=="hide" && key!=="only") break;
      } else {
        choice=key==="any" ? "any" : key==="unclassified" ? "Unclassified" :
          key==="not-evaluated" || key==="unevaluated" ? "Not evaluated" :
            labels.find(label=>fold(label)===key);
        if (!choice) break;
      }
      // A repeated selector cannot silently replace the earlier one.
      // "Any" adds no restriction, regardless of its position.
      if (choice!=="any") {
        if (typed[field] && typed[field]!==choice) conflictField ||= field;
        else typed[field]=choice;
      }
      text=text.slice(part[0].length);
    }
    for (const [field,value] of Object.entries({role,topic,history})) {
      if (typed[field] && plain(value) && typed[field]!==value) conflictField ||= field;
    }
    const {role:typedRole,topic:typedTopic,history:typedHistory}=typed;
    const quoted=text.length>1 && quotes.get(text[0])===text.at(-1);
    if (quoted) text=text.slice(1,-1);
    const needle=fold(text);
    return {role:typedRole || plain(role),topic:typedTopic || plain(topic),history:typedHistory || plain(history),typedHistory,
      messages:scope==="messages" || quoted,quoted,typedRole,typedTopic,needle,
      conflict:Boolean(conflictField),conflictField,empty:Boolean(!needle && (quoted || text))};
  }
  function topicNames(tags) {
    return !Array.isArray(tags) ? ["Not evaluated"] : tags.length ? tags : ["Unclassified"];
  }
  function matchValue(record, query, tags, projects, foldedText) {
    if (query.conflict || query.empty || (query.role && query.role!==record.role?.toLowerCase())) return null;
    const topics=topicNames(tags);
    if (query.topic && !topics.some(name=>typeof name==="string" && name.toLowerCase()===query.topic.toLowerCase())) return null;
    const reason=[query.role && "Role · "+title(query.role),query.topic && "Topic · "+query.topic].filter(Boolean).join(" · ");
    if (!query.needle) return {index:-1,reason};
    const index=(foldedText ? foldedText(record) : fold(record.text)).indexOf(query.needle);
    if (index>=0) return {index,reason:""};
    if (query.messages) return null;
    for (const [label,values] of [["Role",[record.role]],["Source",[record.sourceName]],
      ["File",[record.relativePath]],["Topic",Array.isArray(tags) ? topics : []],["Project",projects(record)]]) {
      const hit=values.find(v=>typeof v==="string" && fold(v).includes(query.needle));
      if (hit) return {index:-1,reason:label+" · "+hit};
    }
    return null;
  }
  function match(record,query,tags,projects,foldedText,tally) {
    const found=matchValue(record,query,tags,projects,foldedText);
    if (!found) return null;
    // Count after all other filters, so a hidden history is counted only
    // when switching back to All records would actually bring it back.
    const review=isReview(record);
    if (review && tally) tally.histories++;
    return query.history && review!==(query.history==="only") ? null : found;
  }

  // Decomposed accents and composed Hangul can change the number of code
  // units on either side of a match. Map only the visible spans, never a
  // per-character offset table for the whole vault.
  function sourceRange(text,start,length) {
    const end=start+length;
    if (/^[\x00-\x7f]*$/.test(text)) return {start,end};
    let offset=0, sourceStart;
    for (const part of text.matchAll(/[\x00-\x7f]+(?!\p{M})|\P{M}\p{M}*|\p{M}+/gu)) {
      const raw=part[0], size=fold(raw).length;
      if (sourceStart===undefined && start<offset+size) {
        sourceStart=part.index+(raw.length===size ? start-offset : 0);
      }
      if (end<=offset+size) return {start:sourceStart,
        end:part.index+(raw.length===size ? end-offset : raw.length)};
      offset+=size;
    }
    return null;
  }

  // Count every non-overlapping occurrence. A sparse index bounds memory and
  // jumps to a hit without scanning the entire message on every click.
  function occurrences(text,needle,normalized=fold(text)) {
    const blocks=[], step=256;
    let total=0;
    if (needle) {
      for (let at=normalized.indexOf(needle);at>=0;at=normalized.indexOf(needle,at+needle.length)) {
        if (total%step===0) blocks.push(at);
        total++;
      }
    }
    function range(index) {
      if (!Number.isInteger(index) || index<0 || index>=total) return null;
      let pos=blocks[Math.floor(index/step)];
      for (let n=index%step;n>0;n--) pos=normalized.indexOf(needle,pos+needle.length);
      return sourceRange(text,pos,needle.length);
    }
    return {total,range};
  }

  function write(node,text,span,limit) {
    if (!span) {
      if (limit && /[\ud800-\udbff]/.test(text[limit-1])) limit--;
      node.textContent=limit && text.length>limit ? text.slice(0,limit)+"…" : text;
      return null;
    }
    let from=limit ? Math.max(0,span.start-32) : 0;
    let to=limit ? Math.min(text.length,Math.max(from+limit,span.end+30)) : text.length;
    if (from && /[\udc00-\udfff]/.test(text[from])) from--;
    if (to<text.length && /[\udc00-\udfff]/.test(text[to])) to++;
    const mark=node.ownerDocument.createElement("mark");
    mark.className="ds-hit";
    mark.textContent=text.slice(span.start,span.end);
    node.replaceChildren((from?"…":"")+text.slice(from,span.start),mark,text.slice(span.end,to)+(to<text.length?"…":""));
    return mark;
  }

  function attach(byId,textID,labels,conversationKey,onChange) {
    const search=byId("search"), role=byId("search-role"), topic=byId("search-topic"), scope=byId("search-scope");
    const history=byId("search-history"), histories=byId("matching-histories");
    const reset=byId("clear-search"), info=byId("search-applied"), conversations=byId("matching-conversations");
    const message=byId(textID), bar=byId("search-hits"), label=byId("search-hit-position");
    const prev=byId("search-hit-prev"), next=byId("search-hit-next");
    let query, matches=new WeakMap(), cache=new WeakMap(), used=0, selection=null, emptyHint="";
    for (const name of labels) {
      const option=topic.ownerDocument.createElement("option");
      option.textContent=option.value=name;
      topic.append(option);
    }
    function clear() {
      closeThread();
      emptyHint=search.value="";
      role.value=topic.value=history.value="any";
      scope.value="all";
      byId("search-tips").open=false;
      byId("only-corrections").checked=false;
      info.textContent=label.textContent=message.textContent=conversations.textContent=histories.textContent="";
      info.hidden=bar.hidden=reset.hidden=true;
      query=selection=null;
      matches=new WeakMap();
      cache=new WeakMap();
      used=0;
    }
    function normalized(record) {
      const saved=cache.get(record);
      if (saved?.original===record.text) return saved.text;
      const text=fold(record.text);
      if (used+text.length<=12*1024*1024) {
        cache.set(record,{original:record.text,text});
        used+=text.length;
      }
      return text;
    }
    function filter(records,tags,projects,admit,extra=false) {
      query=parse(search.value,role.value,topic.value,scope.value,labels,history.value);
      matches=new WeakMap();
      const active=Boolean(search.value.trim() || query.role || query.topic || query.history || extra);
      reset.hidden=!active && !query.messages;
      const implied=[query.typedRole && "Role · "+title(query.typedRole),query.typedTopic && "Topic · "+query.typedTopic,
        query.typedHistory && (query.typedHistory==="hide" ? "Hide review histories" : "Review histories only"),
        query.quoted && "Quoted phrase · messages only"].filter(Boolean);
      if (query.conflict) {
        const field=query.conflictField==="history" ? "Record type" : title(query.conflictField);
        info.textContent=field+" filters conflict. Keep one value or clear the filters.";
      } else info.textContent=query.empty ? "Enter text between the quotes." : implied.join(" · ");
      info.hidden=!info.textContent;
      const tally={histories:0};
      const rows=!active ? records : records.filter(record=>{
        if (!admit(record)) return false;
        const found=match(record,query,tags(record),projects,normalized,tally);
        if (found) matches.set(record,found);
        return Boolean(found);
      });
      const keys=new Set();
      for (const row of rows) {
        keys.add(conversationKey(row));
        if (!active && isReview(row)) tally.histories++;
      }
      const total=keys.size;
      conversations.textContent=!total ? "" : total.toLocaleString()+(total===1?" conversation":" conversations");
      histories.textContent=query.conflict || query.empty || (!query.history && !tally.histories) ? "" :
        tally.histories.toLocaleString()+(tally.histories===1 ? " review history" : " review histories")+
          (query.history==="hide" ? " hidden" : "");
      emptyHint="";
      if (!rows.length && query.history==="hide" && tally.histories) {
        emptyHint="Only review histories matched. "+(query.typedHistory==="hide" ?
          "Remove history:hide or clear the filters to see them." : "Choose All records to see them.");
      }
      return rows;
    }
    function snippet(record,node,limit=160) {
      const found=matches.get(record);
      const span=found?.index>=0 ? sourceRange(record.text,found.index,query.needle.length) : null;
      write(node,record.text,span,limit);
      return found?.reason || "";
    }
    function draw() {
      if (!selection) return;
      const {text,hits,index}=selection;
      label.textContent="Match "+(index+1).toLocaleString()+" of "+hits.total.toLocaleString();
      prev.disabled=index===0;
      next.disabled=index+1===hits.total;
      const mark=write(message,text,hits.range(index));
      if (mark) center();
    }
    function center() {
      const mark=message.querySelector("mark");
      if (selection && mark) message.scrollTop=Math.max(0,mark.offsetTop-(message.clientHeight-mark.offsetHeight)/2);
    }
    // Keep the search field still while typing. Only a deliberate selection
    // or previous/next action should scroll the surrounding document.
    function reveal() {
      if (selection) {
        center();
        message.scrollIntoView?.({block:"nearest"});
      } else if (!bar.hidden) bar.scrollIntoView?.({block:"nearest"});
    }
    if (typeof ResizeObserver==="function") new ResizeObserver(center).observe(message);
    function detail(record) {
      const found=record && matches.get(record);
      const reason=found?.reason || "";
      selection=null;
      bar.hidden=!reason;
      label.textContent=reason;
      prev.hidden=next.hidden=true;
      message.scrollTop=0;
      if (record && found?.index>=0) {
        const hits=occurrences(record.text,query.needle,normalized(record));
        if (hits.total) {
          bar.hidden=false;
          prev.hidden=next.hidden=hits.total===1;
          selection={record,text:record.text,hits,index:0};
          draw();
          return;
        }
      }
      message.textContent=record?.text ?? "";
    }
    for (const [button,step] of [[prev,-1],[next,1]]) button.addEventListener("click",()=>{
      if (!selection || button.disabled) return;
      selection.index+=step;
      draw();
      reveal();
    });
    for (const select of [role,topic,scope,history]) select.addEventListener("change",()=>onChange(false));
    reset.addEventListener("click",()=>{
      clear();
      onChange(true);
      search.focus();
    });
    function openTopic(name) {
      clear();
      topic.value=name;
      onChange(true);
      topic.focus({preventScroll:true});
      topic.scrollIntoView({block:"center"});
    }
    // Build a sparse index only when the user opens a conversation. The
    // paragraph remains exactly where it was in Dataset when they return.
    const threadBar=byId("conversation-hits"), threadLabel=byId("conversation-hit-position");
    const older=byId("conversation-hit-prev"), newer=byId("conversation-hit-next"), jump=byId("conversation-hit-jump");
    let thread=null;
    function closeThread() {
      thread=null;
      threadBar.hidden=jump.hidden=true;
      threadLabel.textContent="";
    }
    function openThread(messages,record,goTo) {
      closeThread();
      if (!query?.needle || !selection || selection.record!==record) return;
      const members=[], key=conversationKey(record);
      let total=0, group=-1;
      for (let index=0;index<messages.length;index++) {
        const item=messages[index];
        // Surrounding messages remain available for context. Only matching
        // rows from this exact source and file may supply a navigation stop.
        if (conversationKey(item)!==key || !(matches.get(item)?.index>=0)) continue;
        const hits=item===record ? selection.hits : occurrences(item.text,query.needle,normalized(item));
        if (!hits.total) continue;
        if (item===record) group=members.length;
        members.push({record:item,index,hits,base:total});
        total+=hits.total;
      }
      if (group<0) return;
      thread={members,total,group,index:selection.index,goTo};
      threadBar.hidden=false;
      updateThread();
    }
    function updateThread() {
      const absolute=thread.members[thread.group].base+thread.index;
      threadLabel.textContent="Conversation hit "+(absolute+1).toLocaleString()+" of "+thread.total.toLocaleString();
      older.disabled=absolute===0;
      newer.disabled=absolute+1===thread.total;
      older.hidden=newer.hidden=thread.total===1;
    }
    function paintThread(record,pre) {
      const current=thread?.members[thread.group];
      if (!current || current.record!==record) return false;
      write(pre,record.text,current.hits.range(thread.index));
      return true;
    }
    function revealThread(list,scroll) {
      if (!thread) return;
      const mark=list.querySelector("mark.ds-hit");
      jump.hidden=Boolean(mark);
      if (mark && scroll) mark.scrollIntoView?.({block:"center"});
    }
    for (const [button,step] of [[older,-1],[newer,1],[jump,0]]) button.addEventListener("click",()=>{
      if (!thread || button.disabled) return;
      thread.index+=step;
      if (thread.index<0) {
        thread.group--;
        thread.index=thread.members[thread.group].hits.total-1;
      } else if (thread.index>=thread.members[thread.group].hits.total) {
        thread.group++;
        thread.index=0;
      }
      updateThread();
      thread.goTo(thread.members[thread.group].index);
    });
    return {filter,snippet,detail,reveal,clear,openTopic,openThread,closeThread,paintThread,revealThread,
      get emptyHint() { return emptyHint; }};
  }
  return {parse,match,speaker,sourceRange,occurrences,attach};
})();
