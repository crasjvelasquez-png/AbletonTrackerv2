// Projects owns all mutations. The history view only receives session facts.
window.Studio = (() => {
  const root = document.getElementById('studio'), past = document.getElementById('historyView');
  const esc = value => escapeHtml(String(value ?? '')).replaceAll('"','&quot;');
  const shelves = ['Active','Potential','Waiting','Finished','Archived'];
  let model, selected='', tab='Active', query='', editing=false, sequence=0;
  const button=(action,label,key='',style='')=>`<button type="button" data-do="${action}" data-key="${esc(key)}" class="${style}">${esc(label)}</button>`;
  const options=(choices,current)=>choices.map(v=>`<option ${v===current?'selected':''} value="${esc(v)}">${esc(v||'Type (optional)')}</option>`).join('');
  const duration=s=>{const m=Math.round(s/60);return m>=60?`${Math.floor(m/60)}h ${m%60}m`:m?m+'m':Math.round(s)+'s'};
  const sum=rows=>rows.reduce((n,r)=>n+r.seconds,0);
  const lookup=k=>model.projects.find(p=>p.key===k);
  let gallery=localStorage.getItem('studio.gallery')==='1';
  const art=p=>`<button class="sleeve" data-do="${p.files.length?'play':'detail'}" data-key="${esc(p.key)}" aria-label="${p.files.length?'Play latest bounce for':'Open'} ${esc(p.title)}">${Library.art(p)}</button>`;
  root.ondragover=e=>{if(e.target.closest('[data-art]'))e.preventDefault()};
  root.ondrop=async e=>{
    const target=e.target.closest('[data-art]');
    if(!target)return;
    e.preventDefault();
    const file=e.dataTransfer.files[0],key=target.dataset.art;
    if(!file?.type.startsWith('image/'))return Library.notice('Drop an image on the cover.');
    if(lookup(key).release_info.cover&&!confirm('Replace this cover?'))return;
    try{
      const result=await Library.post('planner',{action:'cover',key,data:await CoverArt.fromFile(file)});
      const p=lookup(key);
      p.release_info.cover=result.project.release_info.cover;
      root.querySelectorAll('[data-art]').forEach(el=>{if(el.dataset.art===key)el.outerHTML=Library.art(p)});
      tintHero();
    }catch(e){Library.notice(e.message)}
  };
  const dateLabel=d=>!d?'No date':d===model.today?'Today':new Date(d+'T12:00:00').toLocaleDateString(undefined,{month:'short',day:'numeric',year:d.slice(0,4)!==model.today.slice(0,4)?'numeric':undefined});
  const due=p=>[p.steps[0]?.date,p.due_kind==='suggested'?'':p.due_value,p.shelf==='Waiting'?p.hold_until:'',p.remind].filter(Boolean).sort()[0]||'';
  const next=p=>p.steps[0]?.text||(['Finished','Archived'].includes(p.shelf)?'—':'')||(p.shelf==='Waiting'?p.hold_reason||'Follow up':p.recent_end?'Capture next step':'Add next step');
  const dateText=p=>`<span class="${due(p)&&due(p)<model.today?'late':''}">${due(p)&&due(p)<model.today?'Overdue · ':''}${dateLabel(due(p))}</span>`;
  const open=p=>p.files.length?button('open','Open in Ableton',p.key,'primary'):'';
  const norm=v=>v.toLowerCase().replace(/\b(?:\d{1,2}\.\d{1,2}|session)\b/g,'').replace(/\b(?:v(?:ersion)?\s*\d+(?:\.\d+)*|mix(?:ing)?|master(?:ing)?|stems?|main|project|final|als)\b/g,'').replace(/[^\p{L}\p{N}]/gu,'');
  const targets=(file,p)=>{
    const choices=model.projects.filter(q=>q.key!==p.key&&q.shelf!=='Hidden');
    const match=q=>norm(file).length>=3&&[q.title,...q.files.map(f=>f.name)].some(n=>norm(n)===norm(file));
    return `<select aria-label="Link destination"><option value="">Link to existing…</option>${choices.sort((a,b)=>Number(match(b))-Number(match(a))||a.title.localeCompare(b.title)).map(q=>`<option value="${esc(q.key)}">${match(q)?'Suggested · ':''}${esc(q.title)} · ${esc(q.files[0]?.name||'Planned')} · ${duration(q.seconds)}</option>`).join('')}</select>`;
  };
  const types=['','Song','Mix','Master','Song + Mix','Song + Master','Mix + Master','Song + Mix + Master','Sample pack'];
  const stageText=p=>p.kind==='Sample pack'?p.files.length+' set'+(p.files.length===1?'':'s'):p.stage_label;
  const isSong=p=>!p.kind||p.kind.includes('Song');
  function controls(p){
    const stage=p.allowed_stages.length>1&&p.stage!=='released'
      ?'<select id="stage" aria-label="Current stage">'+p.allowed_stages.map(v=>`<option value="${v}" ${p.stage===v?'selected':''}>${v[0].toUpperCase()+v.slice(1)}</option>`).join('')+'</select>'
      :`<small>${esc(stageText(p))}</small>`;
    return stage;
  }
  function picker(p){
    const sets=model.projects.filter(q=>q.key!==p.key&&q.shelf!=='Hidden')
      .sort((a,b)=>Number(b.shelf==='New from Live')-Number(a.shelf==='New from Live')).flatMap(q=>q.files.map(f=>({q,f})));
    return `<section class="panel" id="setPicker"><div class="line"><h3 class="grow">Add sets to ${esc(p.title)}</h3>${button('cancel','Cancel')}</div>
      <input type="search" id="setSearch" placeholder="Search sets and projects" aria-label="Search sets and projects">
      <div class="setList">${sets.map(({q,f})=>`<label class="line"><input type="checkbox" data-owner="${esc(q.key)}" value="${esc(f.name)}"><strong class="grow">${esc(f.name)}</strong><small>${esc(q.title)} · ${esc(q.shelf)}</small></label>`).join('')||'No other sets available.'}</div>
      <div class="line"><small class="grow">Moves tracking history by set name. Files stay on disk.</small>${button('linkMany','Add selected',p.key,'primary')}</div></section>`;
  }
  function fileRow(f,p){
    const role=p.kind==='Sample pack'?'':({mixing:'Mix',mastering:'Master'}[f.stage]||(!isSong(p)?p.kind:'Song'));
    return `<div class="fileItem" data-file="${esc(f.name)}"><div class="line"><strong class="grow">${esc(f.name)}</strong><small>${p.files.length>1&&p.open_name===f.name?'Opens by default · ':''}${esc(role)} ${duration(f.seconds)}</small>${button('file','Open',p.key)}${button('manage','Manage',p.key)}</div>
      <div class="line manage" hidden>${button('move','Link',p.key)}${p.files.length>1?button('split','Split out',p.key):''}</div></div>`;
  }
  async function api(data){
    const res=await fetch('/api/studio',data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{cache:'no-store'});
    const result=await res.json();
    if(!res.ok)throw Error(result.error||'Projects unavailable');
    return result;
  }
  function error(e){root.querySelector('.error').textContent=e.message;root.querySelector('.error').scrollIntoView({block:'nearest'})}
  async function show(){
    const id=++sequence;
    document.getElementById('boardRoot').hidden=true;
    root.hidden=false;
    if(!model)root.innerHTML='<p class="error" role="alert"></p>Loading projects…';
    try{const data=await api();if(id!==sequence)return;model=data;draw()}catch(e){error(e)}
  }
  function tintHero(){
    const hero=root.querySelector('.hero');
    const cover=hero?.querySelector('.cover-art');
    if(!cover)return;
    const img=cover.querySelector('img');
    hero.style.setProperty('--artwork',img?'url("'+img.src+'")':cover.style.backgroundImage);
  }
  function rows(){
    const list=model.projects.filter(p=>query?[p.title,p.kind,stageText(p),...p.files.map(f=>f.name),...p.steps.map(t=>t.text)].join(' ').toLowerCase().includes(query.toLowerCase()):p.shelf===tab);
    const container=root.querySelector('#studioList');
    container.classList.toggle('records',gallery);
    if(gallery&&list.length){
      container.innerHTML=list.map(p=>`<article>${art(p)}${button('detail',p.title,p.key,'name')}<small>${esc(stageText(p))} · ${duration(p.seconds)}</small></article>`).join('');
      return;
    }
    container.innerHTML=`<div class="studio-row dim"><b>Project</b><b>Stage</b><b>Next step</b><b>Due</b></div>`+
      (list.map(p=>`<div class="studio-row"><div class="line" style="margin:0">${art(p)}<div class="grow">${button('detail',p.title,p.key,'name')}${p.kind?`<small class="workType">${esc(p.kind)}</small>`:''}</div></div><span class="phase">${esc(stageText(p))}</span><span>${esc(next(p))}</span>${dateText(p)}</div>`).join('')||'<p class="dim">No projects here yet.</p>');
  }
  function draw(){
    const current=lookup(selected);
    if(current){detail(current);return}
    selected='';
    const visible=model.projects.filter(p=>['Active','Waiting'].includes(p.shelf));
    const rank=p=>[due(p)||'9999',p.on_deck?'0':'1',p.steps.length?'0':'1'].join('|');
    const hero=visible.filter(p=>p.shelf==='Active'||due(p)&&due(p)<=model.today).sort((a,b)=>rank(a).localeCompare(rank(b)))[0];
    const fresh=model.projects.filter(p=>p.shelf==='New from Live').sort((a,b)=>b.last_seen-a.last_seen);
    const dates=visible.flatMap(p=>{
      const items=p.steps.filter(t=>t.date).map(t=>({date:t.date,label:t.text}));
      if(p.due_value&&p.due_kind!=='suggested')items.push({date:p.due_value,label:'Project deadline'});
      for(const date of [p.remind,p.shelf==='Waiting'&&p.hold_until]){
        if(date&&!items.some(item=>item.date===date))items.push({date,label:'Follow up'});
      }
      return items.map(item=>({...item,p}));
    }).sort((a,b)=>a.date.localeCompare(b.date));
    const suggestions=[];
    const candidates=model.projects.filter(p=>p.shelf!=='Hidden');
    for(const [i,p] of candidates.entries()){
      const base=norm(p.title);
      if(base.length<4)continue;
      const match=candidates.slice(i+1).find(q=>norm(q.title)===base);
      if(match)suggestions.push([p,match]);
    }
    const capture=model.projects.find(p=>p.recent_end&&!p.steps.length&&['Active','Potential','New from Live'].includes(p.shelf));
    root.innerHTML=`<div class="line"><input type="search" class="grow" id="projectQuery" placeholder="Search projects and sets" value="${esc(query)}">${button('create','+ New project')}${button('board','Stage board')}${button('rewind','Studio Rewind')}${model.undo?button('undo','Undo file link · '+model.undo):''}</div>
      <p role="alert" class="error"></p><div id="choices"></div>
      ${hero?`<section class="panel hero line">${art(hero)}<div class="grow"><div class="eyebrow">UP NEXT</div><h2>${esc(hero.title)}</h2><small>${esc(hero.kind||hero.shelf)} · ${duration(hero.seconds)}</small><div class="line">${hero.steps.length?button('complete','✓ Done',hero.key):''}${button('detail',next(hero),hero.key,'name')}${dateText(hero)}</div></div>${button('immersive','Focus mode',hero.key)}${open(hero)}${button('schedule','Reschedule',hero.key)}</section>`:'<section class="panel">Choose an active project to get started.</section>'}
      ${capture?`<div class="line">Last session · ${esc(capture.title)} ${button('detail','Add next step',capture.key)}</div>`:''}
      <div class="line tabs">${shelves.map(s=>button('tab',s,s,tab===s?'selected':'')).join('')}<span class="grow"></span>${button('gallery',gallery?'List':'Gallery')}</div>
      <section class="panel" id="studioList"></section>
      ${fresh.length?`<section class="panel"><h3>New from Live</h3>${fresh.map((p,i)=>`${i===1?'<details><summary>More sets ('+(fresh.length-1)+')</summary>':''}<div class="line">${button('detail',p.title,p.key,'grow name')}${p.repeats>1?`<small>${p.repeats} sessions · Revisit?</small>`:''}${button('potential','Save as potential',p.key)}${button('destination','Link to existing',p.key)}${button('hide','Keep in Activity',p.key)}</div>`).join('')}${fresh.length>1?'</details>':''}</section>`:''}
      ${suggestions.length?`<details class="panel"><summary>Possible file matches · ${suggestions.length}</summary>${suggestions.map(([p,q])=>`<div class="line" data-p="${esc(p.key)}" data-q="${esc(q.key)}"><span class="grow">${esc(p.title)} · ${esc(q.title)}</span>${q.files.length===1&&q.shelf==='New from Live'?button('combine','Add '+q.files[0].name+' to '+p.title,q.key):p.files.length===1&&p.shelf==='New from Live'?button('combine','Add '+p.files[0].name+' to '+q.title,p.key):button('pick','Review sets',p.key)}</div>`).join('')}</details>`:''}
      ${dates.length?`<details class="panel"><summary>Overdue & upcoming · ${dates.length}</summary>${dates.map(({p,date,label})=>`<div class="line">${button('detail',p.title,p.key,'grow name')}<span class="grow">${esc(label)}</span><span class="${date<model.today?'late':''}">${dateLabel(date)}</span></div>`).join('')}</details>`:''}`;
    tintHero();
    rows();
  }
  function detail(p){
    const t=p.steps[0], date=t?.date||p.remind||(p.shelf==='Waiting'?p.hold_until:'')||'';
    root.innerHTML=`<div class="line">${button('back','‹ All projects')}<span id="extras">${isSong(p)?button('advanced','Release & details',p.key):''}</span>${button('notes','Notes',p.key)}${button('immersive','Focus mode',p.key)}${button('focus',p.on_deck?'In focus':'Make focus',p.key)}${model.undo?button('undo','Undo file link'):''}</div>
      <p class="error" role="alert"></p><div id="choices"></div>
      <div class="hero line">${art(p)}<div class="grow"><h2>${esc(p.title)}</h2><small>${duration(p.seconds)} · ${esc(p.hold_reason||p.shelf)}${p.files.length&&p.last_seen?' · Last worked '+new Date(p.last_seen*1000).toLocaleDateString():''}</small></div>
      <select id="kind" aria-label="Project type">${options(types,p.kind)}</select>
      <span id="phase">${controls(p)}</span><select id="shelf" aria-label="Project status">${options(shelves.includes(p.shelf)?shelves:[p.shelf,...shelves],p.shelf)}</select>${open(p)}</div>
      <section class="panel" data-library></section>
      ${p.notes?`<p class="dim">${esc(p.notes)}</p>`:''}
      <div class="pair"><section class="panel"><h3>Next step</h3>
      <input id="stepText" style="width:100%" placeholder="Where should you pick up?" value="${esc(t?.text||'')}">
      <div class="line"><label for="stepDate">${p.shelf==='Waiting'?'Follow up':'Due'}</label><input class="grow" type="date" id="stepDate" value="${esc(date)}"></div>
      <div class="line">${['Tomorrow','Friday','Next week','Clear'].map(v=>button('quick',v,v)).join('')}</div>
      <label><input type="checkbox" id="notify" ${p.remind?'checked':''}> Remind me when Ableton is idle</label>
      <div class="line">${button('save','Save step',p.key,'primary')}${t?button('complete','Complete',p.key)+button('add','+ Another step',p.key):''}</div>
      ${p.steps.slice(1).map(s=>`<p>${esc(s.text)} · ${dateLabel(s.date)}</p>`).join('')}</section>
      <section class="panel"><h3>Reminder preview</h3><div class="preview"><small id="previewDate"></small><p><b>${esc(p.title)}</b></p><p id="previewText"></p><div class="line">${p.remind?button('snooze','Snooze 1 hour',p.key):'<small>Snooze 1 hour</small>'}</div></div>
      <div class="line">Project deadline <input type="date" id="deadline" value="${esc(p.due_value)}"></div>${p.snooze>Date.now()/1000?'<small>Snoozed for now</small>':''}</section></div>
      <section class="panel"><div class="line"><h3 class="grow">Linked Ableton sets</h3>${button('pick','+ Add sets',p.key)}</div><div id="setRows">${p.files.map(f=>fileRow(f,p)).join('')||'<small>Add a tracked set to open it from here.</small>'}</div></section>
      <div class="line"><span class="grow"></span>${p.shelf==='Finished'?'':button('finish','Mark finished',p.key)}</div>`;
    tintHero();
    Library.panel(root.querySelector("[data-library]"),p.key);
    preview();
  }
  function preview(){
    root.querySelector('#previewDate').textContent='Tracker · '+dateLabel(root.querySelector('#stepDate').value);
    root.querySelector('#previewText').textContent=root.querySelector('#stepText').value||'Follow up';
  }
  root.oninput=e=>{
    if(e.target.id==='setSearch'){
      root.querySelectorAll('.setList label').forEach(row=>row.hidden=!row.textContent.toLowerCase().includes(e.target.value.toLowerCase()));
    }
    if(e.target.id==='projectQuery'){query=e.target.value;rows()}
    if(['stepText','stepDate'].includes(e.target.id))preview();
  };
  root.onchange=async e=>{
    const action=e.target.id;
    if(!['kind','stage','shelf','deadline'].includes(action))return;
    try{
      if(action==='deadline')await api({action:'date',key:selected,date:e.target.value});
      else await api({action,key:selected,value:e.target.value});
      if(action==='shelf'){
        tab=e.target.value;
        root.querySelector('label[for="stepDate"]').textContent=tab==='Waiting'?'Follow up':'Due';
      }
      model=await api();
      const current=lookup(selected);
      if(current&&root.querySelector('#phase')){
        if(current.files.length&&['kind','stage'].includes(action))root.querySelector('#setRows').innerHTML=current.files.map(f=>fileRow(f,current)).join('');
        root.querySelector('#phase').innerHTML=controls(current);
        root.querySelector('#extras').innerHTML=isSong(current)?button('advanced','Release & details',selected):'';
      }
    }catch(err){error(err)}
  };
  async function launch(p,file,path){
    const result=await api({action:'open',key:p.key,file,path});
    const choice=root.querySelector('#choices');
    if(result.paths)choice.innerHTML=`<div data-file="${esc(file)}">Choose the exact folder ${result.paths.map(path=>button('path',path,p.key)).join('')}</div>`;
    else choice.replaceChildren();
    if(result.paths)choice.scrollIntoView({block:'nearest'});
  }
  root.onclick=async e=>{
    const b=e.target.closest('[data-do]');
    if(!b||editing)return;
    const {do:action,key}=b.dataset,p=lookup(key),t=p?.steps[0],line=b.closest('[data-file]');
    const field=id=>root.querySelector('#'+id);
    editing=true;
    try{
      if(action==='gallery'){gallery=!gallery;localStorage.setItem('studio.gallery',gallery?'1':'0');draw();return}
      if(action==='play'){Library.play(key).catch(e=>Library.notice(e.message));return}
      if(action==='immersive'){window.openFocus(p,show);return}
      if(action==='rewind'){window.openRewind();return}
      if(action==='board'){root.hidden=true;document.getElementById('boardRoot').hidden=false;window.Board.show();return}
      if(action==='tab'){tab=key;query='';draw();return}
      if(action==='back'||action==='detail'){selected=key;draw();window.scrollTo(0,0);return}
      if(action==='advanced'){window.ProjectPage.open(key,{from:'board',fallbackName:p.title});return}
      if(action==='quick'){
        const d=new Date(model.today+'T12:00:00');
        d.setDate(d.getDate()+(key==='Tomorrow'?1:key==='Friday'?(5-d.getDay()+7)%7||7:7));
        field('stepDate').value=key==='Clear'?'':localDay(d);preview();return;
      }
      const choose=html=>{field('choices').innerHTML=html;field('choices').scrollIntoView({block:'nearest'})};
      if(action==='cancel'){field('choices').replaceChildren();return}
      if(action==='manage'){
        const panel=line.querySelector('.manage');
        if(!panel.querySelector('select'))panel.insertAdjacentHTML('afterbegin',targets(line.dataset.file,p));
        panel.hidden=!panel.hidden;return;
      }
      if(action==='destination'){
        choose(`<section class="panel">${p.files.map(f=>fileRow(f,p)).join('')}${button('cancel','Cancel')}</section>`);
        field('choices').querySelectorAll('.manage').forEach(row=>{
          row.insertAdjacentHTML('afterbegin',targets(row.closest('[data-file]').dataset.file,p));
          row.hidden=false;
        });return;
      }
      if(action==='notes'){
        choose(`<div class="panel"><textarea id="projectNotes" aria-label="Project notes">${esc(p.notes)}</textarea>${button('saveNotes','Save notes',key,'primary')} ${button('cancel','Cancel')}</div>`);field('projectNotes').focus();return;
      }
      if(action==='saveNotes'){await api({action:'notes',key,text:field('projectNotes').value});await show();return}
      if(action==='pick'){choose(picker(p));field('setSearch').focus();return}
      if(action==='combine'){
        const {p:a,q:c}=b.parentElement.dataset;
        selected=(await api({action:'move',key:key===a?c:a,fromKey:key,file:p.files[0].name})).key;
        await show();return;
      }
      if(action==='linkMany'){
        const items=[...field('setPicker').querySelectorAll('input:checked')];
        if(!items.length)throw Error('Choose at least one set.');
        for(const item of items){
          await api({action:'move',key,fromKey:item.dataset.owner,file:item.value});
          item.closest('label').remove();
        }
        selected=key;await show();return;
      }
      if(['file','path','open'].includes(action)){await launch(p,line?.dataset.file||p.open_name||p.files[0].name,action==='path'?b.textContent:null);return}
      if(action==='schedule'){
        field('choices').innerHTML=`<div class="line">Reschedule <input type="date" id="newDate" value="${esc(due(p))}">${button('apply','Save date',key,'primary')}</div>`;return;
      }
      if(action==='apply'){
        const date=field('newDate').value;
        if(t&&(!due(p)||due(p)===t.date))await api({...t,original:t?.text,action:'reschedule',key,date});
        else if(p.shelf==='Waiting'&&p.hold_until&&due(p)===p.hold_until)await api({action:'followup',key,date});
        else if(p.remind&&due(p)===p.remind)await api({action:'remind',key,value:date,text:next(p)});
        else await api({action:'date',key,date});
      }else if(action==='save'){
        const text=field('stepText').value.trim(),date=field('stepDate').value,notify=field('notify').checked;
        if(!text||notify&&!date)throw Error('Enter a step and choose a date for reminders.');
        await api({...t,original:t?.text,action:t?'edit':'add',key,text,date});
        if(p.shelf==='Waiting'&&p.hold_until)await api({action:'followup',key,date});
        if(notify||p.remind)await api({action:'remind',key,text,value:notify?date:''});
        if(['New from Live','Hidden'].includes(p.shelf))await api({action:'shelf',key,value:'Active'});
      }else if(action==='create'||action==='add'){
        field('choices').innerHTML=`<div class="line"><input class="grow" id="newText" placeholder="${action==='create'?'Project name':'Another step'}">${button(action==='create'?'createNow':'addNow','Save',key,'primary')}</div>`;field('newText').focus();return;
      }else if(action==='createNow'||action==='addNow'){
        const text=field('newText').value;
        const result=await api({action:action==='createNow'?'create':'add',key,title:text,text});
        selected=result.key||key;
      }else if(action==='move'||action==='split'){
        const target=action==='move'?line.querySelector('select').value:key;
        if(!target)throw Error('Choose a destination first.');
        selected=(await api({action,key:target,fromKey:key,file:line.dataset.file})).key;
      }else if(['potential','finish','hide'].includes(action)){
        const value={potential:'Potential',finish:'Finished',hide:'Hidden'}[action];
        await api({action:'shelf',key,value});
        if(action==='finish')Library.notice('Finished · '+p.title);
        selected='';if(value!=='Hidden')tab=value;
      }else await api({...t,original:t?.text,action,key});
      await show();
    }catch(err){error(err)}finally{editing=false}
  };
  function localDay(d){return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')}
  const group=(rows,key)=>{
    const map=new Map();
    for(const r of rows){if(!map.has(r[key]))map.set(r[key],[]);map.get(r[key]).push(r)}
    return [...map.values()].sort((a,b)=>sum(b)-sum(a));
  };
  async function history(){
    let sessions;
    try {
      const response=await fetch('/api/history',{cache:'no-store'});
      if(!response.ok)throw Error();
      sessions=await response.json();
    } catch {
      past.textContent='History unavailable. Reopen Activity to try again.';
      return;
    }
    past.innerHTML=`<div class="line"><h2>Activity</h2><select id="range" aria-label="Date range"><option>All time</option><option>This month</option><option>Last 7 days</option><option>Custom</option></select><input type="search" class="grow" id="historySearch" placeholder="Search projects, files or sessions"></div><div id="dates" hidden>From <input type="date" id="fromDay"> to <input type="date" id="toDay"></div><div id="totals"></div>`;
    const field=id=>past.querySelector('#'+id);
    function filter(){
      const range=field('range').value,now=new Date(),week=new Date();
      week.setDate(now.getDate()-6);
      field('dates').hidden=range!=='Custom';
      const from=range==='Custom'?field('fromDay').value:range==='This month'?localDay(now).slice(0,7)+'-01':range==='Last 7 days'?localDay(week):'';
      const to=range==='Custom'?field('toDay').value:'';
      const term=field('historySearch').value.toLowerCase();
      const rows=sessions.filter(r=>{
        const d=localDay(new Date(r.start*1000));
        return d>=from&&(!to||d<=to)&&[r.title,r.file,d,r.id].join(' ').toLowerCase().includes(term);
      });
      const stamp=t=>new Date(t*1000).toLocaleString();
      field('totals').innerHTML=`<div class="line"><div class="stat">${duration(sum(rows))}<small>recorded</small></div><div class="stat">${rows.length}<small>sessions</small></div></div>
        <section class="panel"><h3>Time by project</h3>${group(rows,'key').map(g=>`<details><summary><b>${esc(g[0].title)}</b><strong class="right">${duration(sum(g))}</strong></summary>
          ${group(g,'file').map(files=>`<details><summary>${esc(files[0].file||'Untitled')} <span class="right">${duration(sum(files))}</span></summary>
            ${files.map(r=>`<div class="session">#${r.id} · ${stamp(r.start)} – ${r.end?stamp(r.end):'In progress'} <b class="right">${duration(r.seconds)}</b></div>`).join('')}</details>`).join('')}</details>`).join('')||'No recorded sessions in this range.'}</section>`;
    }
    past.oninput=filter;filter();
  }
  // Refresh a resting home screen after a session without disrupting edits.
  setInterval(()=>{
    if(!document.hidden&&!root.hidden&&!root.closest('[hidden]')&&!selected&&!editing&&!query&&
       !root.contains(document.activeElement)&&!root.querySelector('details[open],#choices > *'))show();
  },60000);
  document.addEventListener('DOMContentLoaded',()=>{if(!past.hidden)history()});
  return {show,history,async openProject(key,add=false){
    selected=key;
    await show();
    window.scrollTo(0,0);
    if(add)root.querySelector('[data-do="pick"]')?.click();
  }};
})();
