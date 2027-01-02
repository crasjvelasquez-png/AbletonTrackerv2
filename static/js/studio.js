// Projects owns all mutations. The history view only receives session facts.
window.Studio = (() => {
  const root = document.getElementById('studio'), past = document.getElementById('historyView');
  const esc = value => escapeHtml(String(value ?? '')).replaceAll('"','&quot;');
  const shelves = ['Active','Potential','Waiting','Finished','Archived'];
  let model, selected='', tab='Active', query='', editing=false, sequence=0;
  const button=(action,label,key='',style='')=>`<button type="button" data-do="${action}" data-key="${esc(key)}" class="${style}"${action==='tab'?` aria-pressed="${style==='selected'}"`:''}>${action==='immersive'?icon('immersive'):''}${esc(label)}</button>`;
  const options=(choices,current)=>choices.map(v=>`<option ${v===current?'selected':''} value="${esc(v)}">${esc(v||'Type (optional)')}</option>`).join('');
  const duration=s=>{const m=Math.round(s/60);return m>=60?`${Math.floor(m/60)}h ${m%60}m`:m?m+'m':Math.round(s)+'s'};
  const sum=rows=>rows.reduce((n,r)=>n+r.seconds,0);
  const lookup=k=>model.projects.find(p=>p.key===k);
  let gallery=localStorage.getItem('studio.gallery')!=='0';
  const icons={
    immersive:'M3 9V4h5M16 4h5v5M3 15v5h5M16 20h5v-5',back:'m15 5-7 7 7 7',plus:'M4 12h16M12 4v16',file:'M5 3h9l5 5v13H5ZM14 3v6h5M9 15h6m-3-3v6',
    grid:'M3 3h7v7H3Zm11 0h7v7h-7ZM3 14h7v7H3Zm11 0h7v7h-7Z',
    list:'M3 5h18M3 12h18M3 19h18',calendar:'M4 6h16v15H4Zm4-3v5m8-5v5M4 11h16',
    play:'M6 4l13 8-13 8Z',more:'M5 12h.1M12 12h.1M19 12h.1',
    search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
    edit:'m4 16 12-12 4 4-12 12H4Zm10-10 4 4',circle:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0'
  };
  const icon=id=>`<svg aria-hidden="true" viewBox="0 0 24 24" fill="${id==='play'?'currentColor':'none'}" stroke="currentColor" stroke-width="${id==='more'?4:1.7}" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[id]}"/></svg>`;
  const tool=(action,id,label,key='',extra='')=>`<button type="button" class="tool ${id}" data-do="${action}" data-key="${esc(key)}" title="${esc(label)}" aria-label="${esc(label)}" ${extra}>${icon(id)}</button>`;
  const art=p=>`<button class="sleeve" data-do="detail" data-key="${esc(p.key)}" aria-label="Open ${esc(p.title)}">${Library.art(p)}</button>`;
  const coverLabel=p=>p.release_info?.cover?'Change cover':'Add cover';
  const coverOptions=p=>`${button('pickCover',coverLabel(p),p.key)}${button('colors','Choose gradient',p.key)}${p.release_info?.cover?button('resetCover','Restore default',p.key):''}`;
  function stageMeter(p,interactive=false){
    const stages=p.allowed_stages;
    if(stages.length<2)return '';
    const position=p.stage==='released'?stages.length:stages.indexOf(p.stage)+1;
    if(!position)return '';
    const label=`Stage ${position} of ${stages.length}`;
    return `<div class="stage-track" aria-label="${label}" title="${label}">${stages.map((s,i)=>{
      const text=s[0].toUpperCase()+s.slice(1);
      const mark=`<i class="${i<position?'lit':''}"></i>`;
      return interactive&&p.stage!=='released'?`<button data-do="setStage" data-key="${s}" ${i+1===position?'aria-current="step"':''}>${mark}${text}</button>`:mark;
    }).join('')}</div>`;
  }
  function record(p){
    const position=p.allowed_stages.indexOf(p.stage)+1;
    return `<article style="--tone:${CoverArt.colors(p.key)[0]}">
      <div class="tile">${art(p)}${p.files.length?tool('play','play','Play latest bounce for '+p.title,p.key):''}</div>
      <div class="caption">${button('detail',p.title,p.key,'name')}${tool('options','more','Options for '+p.title,p.key,'aria-haspopup="dialog"')}</div>
      <div class="caption"><small>${esc(stageText(p))} · ${duration(p.seconds)}</small>${position&&p.allowed_stages.length>1?`<small>${position}/${p.allowed_stages.length}</small>`:''}</div>
      ${stageMeter(p)}
      <div class="next-line">${p.steps.length?tool('complete','circle','Complete '+next(p),p.key):''}${button('detail',next(p),p.key,'task-text')}
        ${due(p)?`<small class="due-line">${dateText(p)}</small>`:''}</div>
    </article>`;
  }
  function optionsDialog(p,gradient=false){
    const dlg=document.createElement('dialog');
    dlg.className='studio studio-options';
    dlg.setAttribute('aria-label',p.title);
    const [a,b,angle]=CoverArt.colors(p.key);
    dlg.innerHTML=`<div class="line"><h3 class="grow">${esc(p.title)}</h3>${button('dismiss','Close')}</div>
      ${gradient?`<div class="color-preview"></div><div class="line"><input type="color" aria-label="First color" value="${a}"><input type="color" aria-label="Second color" value="${b}">${button('shuffle','Shuffle')}${button('saveColors','Save gradient',p.key,'primary')}</div>`:
        `<div class="menu-items">${coverOptions(p)}${selected===p.key?`${isSong(p)?button('advanced','Release & details',p.key):''}${p.shelf==='Finished'?'':button('finish','Mark finished',p.key)}`:button('detail','Project details',p.key)}${button('schedule','Reschedule',p.key)}${button('focus','Make focus',p.key)}${button('immersive','Focus mode',p.key)}${open(p)}</div>`}`;
    root.append(dlg);
    dlg.onclose=()=>dlg.remove();
    if(gradient){
      const fields=[...dlg.querySelectorAll('input')];
      dlg.colors=()=>[...fields.map(input=>input.value),angle];
      dlg.oninput=()=>dlg.querySelector('.color-preview').style.background=CoverArt.gradient(dlg.colors());
      dlg.oninput();
      dlg.querySelector('[data-do=shuffle]').onclick=event=>{
        event.stopPropagation();
        const choices=CoverArt.palettes.filter(pair=>pair[0]!==fields[0].value);
        const pair=choices[Math.floor(Math.random()*choices.length)];
        fields.forEach((input,i)=>input.value=pair[i]);dlg.oninput();
      };
    }
    dlg.showModal();
  }
  // Sample a small patch of saved artwork locally for the stage and player accents.
  root.addEventListener('load',event=>{
    const img=event.target;
    if(!img.matches('.cover-art img'))return;
    const host=img.closest('article,.project-identity');
    if(!host)return;
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=1;
    const ctx=canvas.getContext('2d');
    ctx.drawImage(img,0,0,1,1);
    const [r,g,b]=ctx.getImageData(0,0,1,1).data;
    const tone=`rgb(${r} ${g} ${b})`;
    host.style.setProperty('--tone',tone);
    if(host.matches('.project-identity'))root.querySelector('[data-library]')?.style.setProperty('--tone',tone);
  },true);
  root.ondragover=e=>{if(e.target.closest('[data-art]'))e.preventDefault()};
  root.ondrop=e=>{
    const target=e.target.closest('[data-art]');
    if(!target)return;
    e.preventDefault();
    saveCover(target.dataset.art,e.dataTransfer.files[0]);
  };
  async function saveCover(key,file){
    if(!file)return;
    if(!file?.type.startsWith('image/'))return Library.notice('Choose an image file.');
    await writeCover(key,()=>CoverArt.fromFile(file));
  }
  async function writeCover(key,read){
    if(lookup(key)?.release_info?.cover&&!confirm('Replace the current artwork? This removes the saved cover.'))return;
    try{
      const result=await Library.post('planner',{action:'cover',key,data:await read()});
      const p=lookup(key);
      p.release_info.cover=result.project.release_info.cover;
      root.querySelectorAll('[data-art]').forEach(el=>{
        if(el.dataset.art!==key)return;
        const host=el.closest('article,.project-identity');
        host?.style.setProperty('--tone',CoverArt.colors(key)[0]);
        if(host?.matches('.project-identity'))root.querySelector('[data-library]')?.style.setProperty('--tone',CoverArt.colors(key)[0]);
        el.outerHTML=Library.art(p);
      });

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
  function picker(p){
    const sets=model.projects.filter(q=>q.key!==p.key&&q.shelf!=='Hidden')
      .sort((a,b)=>Number(b.shelf==='New from Live')-Number(a.shelf==='New from Live')).flatMap(q=>q.files.map(f=>({q,f})));
    return `<section class="panel" id="setPicker"><div class="line"><h3 class="grow">Add sets to ${esc(p.title)}</h3>${button('cancel','Cancel')}</div>
      <input type="search" id="setSearch" placeholder="Search sets and projects" aria-label="Search sets and projects">
      <div class="setList">${sets.map(({q,f})=>`<label class="line"><input type="checkbox" data-owner="${esc(q.key)}" value="${esc(f.name)}"><strong class="grow">${esc(f.name)}</strong><small>${esc(q.title)} · ${esc(q.shelf)}</small></label>`).join('')||'No other sets available.'}</div>
      <div class="line"><small class="grow">Moves tracking history by set name. Files stay on disk.</small>${button('linkMany','Add selected',p.key,'primary')}</div></section>`;
  }
  function fileRow(f,p){
    const name=/\.als$/i.test(f.name)?f.name:f.name+'.als';
    return `<div class="fileItem" data-file="${esc(f.name)}"><div class="set-row">${icon('file')}${button('file',name,p.key)}<small>${p.files.length>1&&p.open_name===f.name?'Opens by default · ':''}${duration(f.seconds)}</small>${tool('manage','more','Manage '+name,p.key)}</div>
      <div class="line manage" hidden>${button('file','Open',p.key)}${button('move','Link',p.key)}${p.files.length>1?button('split','Split out',p.key):''}</div></div>`;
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
  function rows(){
    const list=model.projects.filter(p=>query?[p.title,p.kind,stageText(p),...p.files.map(f=>f.name),...p.steps.map(t=>t.text)].join(' ').toLowerCase().includes(query.toLowerCase()):p.shelf===tab);
    const priority=root.querySelector('.panel.hero .sleeve')?.dataset.key;
    if(priority)list.sort((a,b)=>Number(b.key===priority)-Number(a.key===priority));
    const container=root.querySelector('#studioList');
    container.classList.toggle('records',gallery&&list.length>0);
    if(gallery&&list.length){
      container.innerHTML=list.map(record).join('');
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
    const rank=p=>[p.on_deck?'0':'1',due(p)||'9999',p.steps.length?'0':'1'].join('|');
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
    const capture=model.projects.find(p=>p!==hero&&p.recent_end&&!p.steps.length&&['Active','Potential','New from Live'].includes(p.shelf));
    root.innerHTML=`<div class="line projects-top"><h2>Projects</h2><label class="grow search-box">${icon('search')}<input type="search" id="projectQuery" aria-label="Search projects and sets" placeholder="Search projects and sets" value="${esc(query)}"></label>${button('create','+ New project')}${model.undo?button('undo','Undo file link · '+model.undo):''}</div>
      <p role="alert" class="error"></p><div id="choices"></div>
      ${hero?`<section class="panel hero line">${art(hero)}<div class="grow"><small>Up next</small><h3>${button('detail',hero.title,hero.key,'name')}</h3><div class="next-line">${hero.steps.length?tool('complete','circle','Complete next step',hero.key):''}${button('detail',next(hero),hero.key,'task-text')}${due(hero)?dateText(hero):''}</div></div><div class="hero-actions">${button('immersive','Focus mode',hero.key)}${open(hero)}</div></section>`:'<section class="panel">Choose an active project to get started.</section>'}
      ${capture?`<div class="line">Last session · ${esc(capture.title)} ${button('detail','Add next step',capture.key)}</div>`:''}
      <div class="line tabs">${shelves.map(s=>button('tab',s,s,tab===s?'selected':'')).join('')}<span class="grow"></span>
        <div class="view-tools">${tool('gallery','grid','Gallery','grid','aria-pressed="'+gallery+'"')}${tool('gallery','list','List','list','aria-pressed="'+!gallery+'"')}
        <details class="more-tools"><summary aria-label="Project tools" title="Project tools">${icon('more')}</summary><div>${button('board','Stage board')}${button('rewind','Studio Rewind')}</div></details></div>
      </div>
      <section class="panel" id="studioList"></section>
      ${fresh.length?`<section class="panel"><h3>New from Live</h3>${fresh.map((p,i)=>`${i===1?'<details><summary>More sets ('+(fresh.length-1)+')</summary>':''}<div class="line">${button('detail',p.title,p.key,'grow name')}${p.repeats>1?`<small>${p.repeats} sessions · Revisit?</small>`:''}${button('potential','Save as potential',p.key)}${button('destination','Link to existing',p.key)}${button('hide','Keep in Activity',p.key)}</div>`).join('')}${fresh.length>1?'</details>':''}</section>`:''}
      ${suggestions.length?`<details class="panel"><summary>Possible file matches · ${suggestions.length}</summary>${suggestions.map(([p,q])=>`<div class="line" data-p="${esc(p.key)}" data-q="${esc(q.key)}"><span class="grow">${esc(p.title)} · ${esc(q.title)}</span>${q.files.length===1&&q.shelf==='New from Live'?button('combine','Add '+q.files[0].name+' to '+p.title,q.key):p.files.length===1&&p.shelf==='New from Live'?button('combine','Add '+p.files[0].name+' to '+q.title,p.key):button('pick','Review sets',p.key)}</div>`).join('')}</details>`:''}
      ${dates.length?`<details class="panel"><summary>Overdue & upcoming · ${dates.length}</summary>${dates.map(({p,date,label})=>`<div class="line">${button('detail',p.title,p.key,'grow name')}<span class="grow">${esc(label)}</span><span class="${date<model.today?'late':''}">${dateLabel(date)}</span></div>`).join('')}</details>`:''}`;
    rows();
  }
  function stageSummary(p){
    const position=p.allowed_stages.indexOf(p.stage)+1;
    return `<strong>${esc(stageText(p))}</strong>${position&&p.allowed_stages.length>1?`<small>Stage ${position} of ${p.allowed_stages.length}</small>`:''}`;
  }
  function detail(p){
    const t=p.steps[0],date=t?.date||p.remind||(p.shelf==='Waiting'?p.hold_until:'')||'';
    root.innerHTML=`<div class="line project-navigation"><button data-do="back">${icon('back')}All projects</button><span class="grow"></span>${model.undo?button('undo','Undo file link'):''}
      <label class="text-choice"><span id="shelfName">${esc(p.shelf)}</span><select id="shelf" aria-label="Project status">${options(shelves.includes(p.shelf)?shelves:[p.shelf,...shelves],p.shelf)}</select></label>
      ${tool('options','more','Project options',p.key)}</div>
      <p class="error" role="alert"></p><div id="choices"></div>
      <section class="project-identity" style="--tone:${CoverArt.colors(p.key)[0]}">
        <div class="hero line"><div class="featured-art">${Library.art(p)}${tool('options','edit','Edit cover',p.key)}</div>
        <div class="grow"><h2>${esc(p.title)}</h2>
          <div class="project-meta"><label class="text-choice"><span id="typeName">${esc(p.kind||'Set type')}</span><select id="kind" aria-label="Project type">${options(types,p.kind)}</select></label>
            <span title="${p.last_seen?'Last worked '+new Date(p.last_seen*1000).toLocaleDateString():''}">· ${duration(p.seconds)} tracked</span></div>
          <div class="stage-summary" id="phase">${stageSummary(p)}</div>
        </div>
        <div class="hero-actions">${button('immersive','Focus mode',p.key)}${open(p)}</div></div>
        <div id="stageMeter">${stageMeter(p,true)}</div>
      </section>
      <section class="panel" data-library style="--tone:${CoverArt.colors(p.key)[0]}"></section>
      <div class="pair project-columns"><section>
        <div class="section-row"><h3>Next steps</h3>${button(t?'add':'editStep','＋ Add step',p.key)}</div>
        ${p.steps.map((s,i)=>`<div class="step-row">${tool('complete','circle','Complete '+s.text,p.key,'data-index="'+i+'"')}<button data-do="editStep" data-index="${i}" data-key="${esc(p.key)}">${esc(s.text)}</button><small>${s.date?dateLabel(s.date):''}</small></div>`).join('')}
        <div id="stepEditor" hidden>
          <input id="stepText" aria-label="Next step" placeholder="Where should you pick up?" value="${esc(t?.text||'')}">
          <div class="line"><label for="stepDate">${p.shelf==='Waiting'?'Follow up':'Due'}</label><input class="grow" type="date" id="stepDate" value="${esc(date)}"></div>
          <div class="line">${['Tomorrow','Friday','Next week','Clear'].map(v=>button('quick',v,v)).join('')}</div>
          <label id="reminderChoice"><input type="checkbox" id="notify" ${p.remind?'checked':''}> Remind me when Ableton is idle</label>
          <div class="line">${button('save','Save step',p.key,'primary')}${button('closeEditor','Cancel',p.key)}</div>
        </div>
        <label class="deadline-row">${icon('calendar')}Project deadline
          <span class="text-choice"><span id="dueLabel">${p.due_value?dateLabel(p.due_value):'Set date'}</span><input type="date" aria-label="Project deadline" id="deadline" value="${esc(p.due_value)}"></span>
        </label>
        <details class="reminders"><summary>Reminders ${icon('more')}</summary><div class="preview"><small id="previewDate"></small><p><b>${esc(p.title)}</b></p><p id="previewText"></p><div class="line">${button('editStep','Edit reminder',p.key)}${p.remind?button('snooze','Snooze 1 hour',p.key):''}</div></div></details>${p.snooze>Date.now()/1000?'<small>Snoozed for now</small>':''}
      </section>
      <section><div class="section-row"><h3>Notes</h3>${tool('notes','edit','Edit notes',p.key)}</div>
        <p class="project-notes">${esc(p.notes||'No notes yet')}</p>
        <div class="section-row"><h3>Linked Ableton sets</h3>${tool('pick','plus','Add sets',p.key)}</div>
        <div id="setRows">${p.files.map(f=>fileRow(f,p)).join('')||'<small>Add a tracked set to open it from here.</small>'}</div>
      </section></div>`;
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
  root.onchange=e=>changeProject(e.target.id,e.target.value);
  async function changeProject(action,value){
    if(!['kind','stage','shelf','deadline'].includes(action))return;
    const projectKey=selected;
    try{
      if(action==='deadline')await api({action:'date',key:selected,date:value});
      else await api({action,key:selected,value});
      if(projectKey!==selected)return;
      if(action==='shelf'){
        tab=value;
        root.querySelector('label[for="stepDate"]').textContent=tab==='Waiting'?'Follow up':'Due';
      }
      const refreshed=await api();
      if(projectKey!==selected)return;
      model=refreshed;
      const current=lookup(selected);
      if(current&&root.querySelector('#phase')){
        if(current.files.length&&['kind','stage'].includes(action))root.querySelector('#setRows').innerHTML=current.files.map(f=>fileRow(f,current)).join('');
        root.querySelector('#phase').innerHTML=stageSummary(current);
        root.querySelector('#typeName').textContent=current.kind||'Set type';
        root.querySelector('#shelfName').textContent=current.shelf;
        root.querySelector('#dueLabel').textContent=current.due_value?dateLabel(current.due_value):'Set date';
        root.querySelector('#stageMeter').innerHTML=stageMeter(current,true);

      }
    }catch(err){error(err)}
  }
  async function launch(p,file,path){
    const result=await api({action:'open',key:p.key,file,path});
    const choice=root.querySelector('#choices');
    if(result.paths)choice.innerHTML=`<div data-file="${esc(file)}">Choose the exact folder ${result.paths.map(path=>button('path',path,p.key)).join('')}</div>`;
    else choice.replaceChildren();
    if(result.paths)choice.scrollIntoView({block:'nearest'});
  }
  document.addEventListener('click',e=>{
    const menu=root.querySelector('.more-tools[open]');
    if(menu&&!menu.contains(e.target))menu.open=false;
  });
  root.onclick=async e=>{
    const b=e.target.closest('[data-do]');
    if(!b||editing)return;
    const {do:action,key}=b.dataset,p=lookup(key),t=p?.steps[Number(b.dataset.index||0)],line=b.closest('[data-file]');
    const field=id=>root.querySelector('#'+id);
    editing=true;
    try{
      const dlg=b.closest('.studio-options');
      if(dlg)dlg.close();
      if(action==='dismiss')return;
      if(action==='options'||action==='colors'){optionsDialog(p,action==='colors');return}
      if(action==='resetCover'){await writeCover(key,()=>'');return}
      if(action==='saveColors'){await writeCover(key,()=>CoverArt.swatch(dlg.colors()));return}
      if(action==='setStage'){
        if(lookup(selected).stage!==key)await changeProject('stage',key);
        return;
      }
      if(action==='closeEditor'){
        field('stepEditor').hidden=true;
        field('stepText').value=t?.text||'';
        field('stepDate').value=t?.date||p.remind||(p.shelf==='Waiting'?p.hold_until:'')||'';
        preview();return;
      }
      if(action==='editStep'){
        root.querySelector('.reminders').open=false;
        const index=Number(b.dataset.index||0);
        field('stepText').value=t?.text||'';
        field('stepDate').value=t?.date||(!index&&(p.remind||(p.shelf==='Waiting'&&p.hold_until)))||'';
        field('notify').checked=!!p.remind&&!index;
        field('reminderChoice').hidden=!!index;
        root.querySelector('[data-do=save]').dataset.index=index;
        field('stepEditor').hidden=false;
        field('stepText').focus();
        preview();return;
      }
      if(action==='pickCover'){
        const picker=document.createElement('input');
        picker.type='file';
        picker.accept='image/*';
        picker.onchange=()=>saveCover(key,picker.files[0]);
        picker.click();
        return;
      }
      if(action==='gallery'){gallery=key==='grid';localStorage.setItem('studio.gallery',gallery?'1':'0');draw();return}
      if(action==='play'){Library.play(key).catch(e=>Library.notice(e.message));return}
      if(action==='immersive'){window.openFocus(p,show);return}
      if(action==='rewind'){b.closest('details').open=false;window.openRewind();return}
      if(action==='board'){b.closest('details').open=false;root.hidden=true;document.getElementById('boardRoot').hidden=false;window.Board.show();return}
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
        field('choices').innerHTML=`<div class="line">Reschedule <input type="date" id="newDate" value="${esc(due(p))}">${button('apply','Save date',key,'primary')}</div>`;field('newDate').focus();return;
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
        if(!Number(b.dataset.index)&&p.shelf==='Waiting'&&p.hold_until)await api({action:'followup',key,date});
        if(!Number(b.dataset.index)&&(notify||p.remind))await api({action:'remind',key,text,value:notify?date:''});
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
  // Use UTC only for calendar arithmetic so daylight saving never shifts a bar.
  function timeline(rows,from,to){
    const dayMs=86400000;
    const day=key=>Date.parse(key)/dayMs;
    const dates=rows.map(r=>day(r.day));
    const start=from?day(from):dates.reduce((a,b)=>Math.min(a,b));
    const end=dates.reduce((a,b)=>Math.max(a,b),to?day(to):dates[0]);
    const span=end-start+1;
    const step=span<=84?1:7*Math.ceil(span/(84*7));
    const bins=Array(Math.ceil(span/step)).fill(0);
    rows.forEach((r,i)=>bins[Math.floor((dates[i]-start)/step)]+=r.seconds);
    const peak=Math.max(1,...bins);
    const label=d=>new Date(d*dayMs).toLocaleDateString('en-US',{
      timeZone:'UTC',month:'short',day:'numeric',year:span>365?'numeric':undefined
    });
    const caption=step===1?'Daily time':step===7?'Weekly time':`Time per ${step/7} weeks`;
    return `<div class="activity-trend${span===7?' week':''}">
      <div class="trend-caption"><b>${caption}</b><span id="barReadout"></span></div>
      <div class="time-bars" role="group" aria-label="${caption}">
        ${bins.map((seconds,i)=>{
          const first=start+i*step,last=Math.min(end,first+step-1);
          const period=label(first)+(first===last?'':' – '+label(last));
          return `<span tabindex="${i===0?0:-1}" role="img" aria-label="${period} · ${duration(seconds)}" style="--level:${100*seconds/peak}%;--tone:${212+50*i/bins.length}"><i ${seconds||span===7?'':'hidden'}></i>${span===7?`<small>${seconds?duration(seconds):'0m'}</small><small>${new Date(first*dayMs).toLocaleDateString('en-US',{weekday:'short',timeZone:'UTC'})}</small>`:''}</span>`;
        }).join('')}
      </div>
      <div class="trend-axis"><span>${label(start)}</span>${span>1?`<span>${label(end)}</span>`:''}</div>
    </div>`;
  }
  function bindTimeline(){
    const bars=past.querySelector('.time-bars');
    if(!bars)return;
    const readout=past.querySelector('#barReadout');
    const describe=event=>readout.textContent=event.target.closest('[aria-label]')?.getAttribute('aria-label')||'';
    bars.onpointerover=bars.onfocusin=describe;
    bars.onpointerleave=bars.onfocusout=()=>readout.textContent='';
    bars.onkeydown=event=>{
      const bar=event.target;
      const next={ArrowLeft:bar.previousElementSibling,ArrowRight:bar.nextElementSibling,Home:bars.firstElementChild,End:bars.lastElementChild}[event.key];
      if(!next)return;
      event.preventDefault();
      bar.tabIndex=-1;
      next.tabIndex=0;
      next.focus();
    };
  }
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
    sessions=sessions.map(r=>({...r,day:localDay(new Date(r.start*1000))}));
    past.innerHTML=`<div class="line activity-tools">
      <h2>Activity</h2>
      <label class="search-box">${icon('search')}<input type="search" id="historySearch" aria-label="Search projects, files or sessions" placeholder="Search projects and sessions"></label>
      <select id="range" aria-label="Date range"><option>All time</option><option>This month</option><option>Last 7 days</option><option>Custom</option></select>
    </div>
    <div id="dates" hidden><label>From <input type="date" id="fromDay"></label><label>To <input type="date" id="toDay"></label></div>
    <div id="totals"></div>`;
    const field=id=>past.querySelector('#'+id);
    function filter(){
      const range=field('range').value,now=new Date(),week=new Date();
      week.setDate(now.getDate()-6);
      field('dates').hidden=range!=='Custom';
      const from=range==='Custom'?field('fromDay').value:range==='This month'?localDay(now).slice(0,7)+'-01':range==='Last 7 days'?localDay(week):'';
      const to=range==='Custom'?field('toDay').value:range==='All time'?'':localDay(now);
      const term=field('historySearch').value.toLowerCase();
      const rows=sessions.filter(r=>{
        const d=r.day;
        return d>=from&&(!to||d<=to)&&[r.title,r.file,d,r.id].join(' ').toLowerCase().includes(term);
      });
      const stamp=t=>new Date(t*1000).toLocaleString();
      const projects=group(rows,'key');
      const longest=projects.length?sum(projects[0]):0;
      const activeDays=new Set(rows.filter(r=>r.seconds>0).map(r=>r.day)).size;
      const projectRow=g=>`<details class="time-project">
        <summary tabindex="0">${CoverArt.html(g[0].key,model && lookup(g[0].key)?.release_info)}<b>${esc(g[0].title)}</b><span class="time-meter" aria-hidden="true"><i style="width:${100*sum(g)/(longest||1)}%"></i></span><strong>${duration(sum(g))}</strong></summary>
        ${group(g,'file').map(files=>`<details><summary>${esc(files[0].file||'Untitled')} <span class="right">${duration(sum(files))}</span></summary>
          ${files.map(r=>`<div class="session">#${r.id} · ${stamp(r.start)} – ${r.end?stamp(r.end):'In progress'} <b class="right">${duration(r.seconds)}</b></div>`).join('')}</details>`).join('')}
      </details>`;
      field('totals').innerHTML=rows.length?`
        <section class="panel activity-overview">
          <div><small>Recorded time</small><div class="activity-total">${duration(sum(rows))}</div>
            <div class="activity-counts"><span><b>${rows.length}</b> session${rows.length===1?'':'s'}</span><span><b>${activeDays}</b> active day${activeDays===1?'':'s'}</span></div>
          </div>
          ${timeline(rows,from,to || (range==='Custom'?'':localDay(now)))}
        </section>
        <section class="panel time-projects"><h3>Time by project <small>${projects.length} project${projects.length===1?'':'s'}</small></h3>
          ${projects.slice(0,5).map(projectRow).join('')}
          ${projects.length>5?`<details class="more-projects"><summary>${projects.length-5} more project${projects.length===6?'':'s'}</summary>${projects.slice(5).map(projectRow).join('')}</details>`:''}
        </section>`:`<div class="panel" role="status">${term?'No matching sessions.':'No recorded sessions in this range.'}</div>`;
      bindTimeline();
    }
    past.oninput=filter;filter();
  }
  // Refresh a resting home screen after a session without disrupting edits.
  setInterval(()=>{
    if(!document.hidden&&!root.hidden&&!root.closest('[hidden]')&&!selected&&!editing&&!query&&
       !root.contains(document.activeElement)&&!root.querySelector('details[open],dialog[open],#choices > *'))show();
  },60000);
  document.addEventListener('DOMContentLoaded',()=>{if(!past.hidden)history()});
  return {show,history,async openProject(key,add=false){
    selected=key;
    await show();
    window.scrollTo(0,0);
    if(add)root.querySelector('[data-do="pick"]')?.click();
  }};
})();
