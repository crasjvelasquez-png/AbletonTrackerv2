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
  const coverOptions=p=>button('colors','Choose gradient',p.key)+(p.release_info?.gradient?button('resetCover','Restore default',p.key):'');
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
    return `<article style="--tone:${CoverArt.tone(p.key,p.release_info)}">
      <div class="tile">${art(p)}${p.files.length?tool('play','play','Play latest export for '+p.title,p.key):''}</div>
      <div class="caption">${button('detail',p.title,p.key,'name')}${tool('options','more','Options for '+p.title,p.key,'aria-haspopup="dialog"')}</div>
      <div class="caption"><small>${query?esc(p.shelf)+' · ':''}${esc(stageText(p))} · ${duration(p.seconds)}</small>${position&&p.allowed_stages.length>1?`<small>${position}/${p.allowed_stages.length}</small>`:''}</div>
      ${stageMeter(p)}
      <div class="next-line">${p.steps.length?tool('complete','circle','Complete '+next(p),p.key):''}${button('detail',next(p),p.key,'task-text')}
        ${due(p)?`<small class="due-line">${dateText(p)}</small>`:''}</div>
    </article>`;
  }
  function optionsDialog(p,gradient=false){
    const dlg=document.createElement('dialog');
    dlg.className='studio studio-options';
    dlg.setAttribute('aria-label',p.title);
    const [a,b,angle]=CoverArt.colors(p.key,p.release_info);
    dlg.innerHTML=`<div class="line"><h3 class="grow">${esc(p.title)}</h3>${button('dismiss','Close')}</div>
      ${gradient?`<div class="color-preview"></div><div class="line"><input type="color" aria-label="First color" value="${a}"><input type="color" aria-label="Second color" value="${b}">${button('shuffle','Shuffle')}${button('saveColors','Save gradient',p.key,'primary')}</div>`:
        `<div class="menu-items">${coverOptions(p)}${selected===p.key?`${isSong(p)?button('advanced','Release & details',p.key):''}${p.shelf==='Finished'?'':button('finish','Mark finished',p.key)}`:button('detail','Project details',p.key)}${button('schedule','Reschedule',p.key)}${button('focus','Pin up next',p.key)}${button('immersive','Focus mode',p.key)}${open(p)}</div>`}`;
    root.append(dlg);
    dlg.onclose=()=>dlg.remove();
    dlg.onclick=e=>{
      if(e.target!==dlg)return;
      const box=dlg.getBoundingClientRect();
      if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)dlg.close();
    };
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
  async function writeCover(key,data){
    try{
      const result=await Library.post('planner',{action:'cover',key,data});
      const p=lookup(key);
      p.release_info=result.project.release_info;
      root.querySelectorAll('[data-art]').forEach(el=>{
        if(el.dataset.art!==key)return;
        const host=el.closest('article,.project-identity');
        host?.style.setProperty('--tone',CoverArt.tone(key,p.release_info));
        if(host?.matches('.project-identity'))root.querySelector('[data-library]')?.style.setProperty('--tone',CoverArt.tone(key,p.release_info));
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
      <div class="setList">${sets.map(({q,f})=>`<label class="line"><input type="checkbox" data-owner="${esc(q.key)}" value="${esc(f.name)}" data-seconds="${Number(f.seconds)||0}"><strong class="grow">${esc(f.name)}</strong><small>${esc(q.title)} · ${esc(q.shelf)}</small></label>`).join('')||'No other sets available.'}</div>
      <div class="line"><small class="grow"><b id="moveTotal" role="status"></b> Moves tracking history by set name. Files stay on disk.</small>${button('linkMany','Add selected',p.key,'primary')}</div></section>`;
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
    saveDraft();
    const id=++sequence;
    if(window.ProjectPage?.isOpen())ProjectPage.close();
    document.getElementById('boardRoot').hidden=true;
    root.hidden=false;
    if(!model)root.innerHTML='<p class="error" role="alert"></p>Loading projects…';
    try{
      const data=await api();
      if(id!==sequence)return false;
      model=data;
      draw();
      return true;
    }catch(e){if(id===sequence)error(e);return false}
  }
  const stageRoot=document.getElementById('boardRoot');
  let origin='board', returnY=0, returnKey='', scoped=false;
  const noteDrafts=new Map();
  let openGroups=[];
  const groups=()=>[...root.querySelectorAll(':scope > details, :scope > section > details')];
  function saveDraft(){
    const note=root.querySelector('#projectNotes');
    if(note)noteDrafts.set(note.dataset.key,note.value);
  }
  function restorePosition(){
    const target=origin==='stage'?stageRoot:origin==='activity'?past:root;
    if(origin==='board')groups().forEach((group,i)=>group.open=!!openGroups[i]);
    const match=[...target.querySelectorAll('[data-key]')].find(el=>el.dataset.key===returnKey&&el.matches('button,details'));
    (match?.matches('details')?match.querySelector('summary'):match)?.focus({preventScroll:true});
    window.scrollTo(0,returnY);
  }
  async function home({stage=false,restore=false}={}){
    saveDraft();
    const fromProject=!!selected;
    selected='';
    if(stage){
      ++sequence;
      root.hidden=true;
      stageRoot.hidden=false;
      await window.Board.show(restore||fromProject?undefined:query);
    }else await show();
    if(restore||fromProject&&origin===(stage?'stage':'board'))restorePosition();
    else window.scrollTo(0,0);
  }
  function fromBoard(search){
    if(typeof search==='string'&&search!==query){query=search;scoped=false}
    return setActiveView('board');
  }
  async function board(){
    if(location.hash!=='#stages')window.history.pushState(null,'','#stages');
    await setActiveView('board',{stage:true,fromLocation:true});
  }
  async function back(){
    saveDraft();
    if(origin==='activity'){
      selected='';
      await setActiveView('dashboard');
      await loadHistory();
      restorePosition();
    }else if(origin==='stage'){
      window.history.replaceState(null,'','#stages');
      await setActiveView('board',{stage:true,restore:true,fromLocation:true});
    }else await setActiveView('board',{restore:true});
  }
  async function openProject(key,add=false,opts={}){
    saveDraft();
    const from=opts.from;
    if(!selected || activeView!=='board' || opts.fromLocation){
      origin=opts.fromLocation ? from : from==='activity'||activeView==='dashboard'?'activity':!stageRoot.hidden?'stage':'board';
      returnY=opts.fromLocation?(window.history.state?.returnY||0):window.scrollY;
      returnKey=key;
      if(origin==='board')openGroups=groups().map(group=>group.open);
    }
    selected=key;
    await setActiveView('board',{openingProject:true});
    if(selected!==key||activeView!=='board')return;
    if(!await show()||activeView!=='board')return;
    if(opts.fallbackName&&(!lookup(key)||opts.fileName)){
      const owner=model.projects.find(p=>p.files.some(f=>f.name===opts.fallbackName));
      if(owner&&owner.key!==key){
        selected=key=owner.key;
        returnKey=key;
        draw();
      }
    }
    if(!lookup(key)){
      selected='';
      toast('This project is unavailable. Check the set name or refresh Projects.');
      return;
    }
    const hash='#project/'+encodeURIComponent(key)+(opts.openRelease?'/release':'');
    if(!opts.fromLocation&&location.hash!==hash)window.history.pushState({origin,returnY},'',hash);
    window.scrollTo(0,0);
    root.querySelector('[data-do=back]')?.focus({preventScroll:true});
    if(add)root.querySelector('[data-do=pick]')?.click();
    if(opts.openRelease)await ProjectPage.expand(key,opts);
  }
  window.addEventListener('board:changed',async event=>{
    if(!selected||selected!==event.detail?.key||root.closest('[hidden]'))return;
    const id=++sequence;
    try{
      const data=await api();
      if(id!==sequence||!selected)return;
      model=data;
      const p=lookup(selected);
      if(!p)return;
      root.querySelector('#projectTitleText').textContent=p.title;
      root.querySelector('#phase').innerHTML=stageSummary(p);
      root.querySelector('#stageMeter').innerHTML=stageMeter(p,true);
      root.querySelector('#shelfName').textContent=p.shelf;
      root.querySelector('#shelf').value=p.shelf;
      const latest=document.createElement('template');
      latest.innerHTML=p.steps.map((step,i)=>stepRow(step,i,p.key)).join('');
      const editor=root.querySelector('#stepEditor');
      if(editor.hidden){
        root.querySelectorAll('.step-row').forEach(row=>row.remove());
        editor.before(latest.content);
        editor.closest('section').querySelector('.section-row button').setAttribute('data-do',p.steps.length?'add':'editStep');
      }
      root.querySelector('#setRows').innerHTML=p.files.map(f=>fileRow(f,p)).join('');
      root.querySelector('#deadline').value=p.due_value||'';
      root.querySelector('#dueLabel').textContent=p.due_value?dateLabel(p.due_value):'Set date';
    }catch(e){error(e)}
  });
  function rows(){
    const list=model.projects.filter(p=>query?(!scoped||p.shelf===tab)&&[p.title,p.kind,stageText(p),...p.files.map(f=>f.name),...p.steps.map(t=>t.text)].join(' ').toLowerCase().includes(query.toLowerCase()):p.shelf===tab);
    const description=root.querySelector('#searchScope');
    description.hidden=!query;
    description.textContent=(scoped?tab:'All projects')+' · '+list.length+' match'+(list.length===1?'':'es');
    root.querySelectorAll('[data-do=tab]').forEach(el=>{
      const active=(!query||scoped)&&el.dataset.key===tab;
      el.classList.toggle('selected',active);
      el.setAttribute('aria-pressed',String(active));
    });
    const priority=root.querySelector('.panel.hero .sleeve')?.dataset.key;
    if(priority)list.sort((a,b)=>Number(b.key===priority)-Number(a.key===priority));
    const container=root.querySelector('#studioList');
    container.classList.toggle('records',gallery&&list.length>0);
    if(!list.length){
      container.innerHTML=`<p class="dim">${query?'No matching projects.':'No projects here yet.'}</p>`;
      return;
    }
    if(gallery){
      container.innerHTML=list.map(record).join('');
      return;
    }
    container.innerHTML=`<div class="studio-row dim"><b>Project</b><b>Stage</b><b>Next step</b><b>Due</b></div>`+
      list.map(p=>`<div class="studio-row"><div class="line" style="margin:0">${art(p)}<div class="grow">${button('detail',p.title,p.key,'name')}${p.kind||query?`<small class="workType">${esc(query?p.shelf:p.kind)}</small>`:''}</div>${p.files.length?tool('play','play','Play latest export for '+p.title,p.key):''}${tool('options','more','Options for '+p.title,p.key)}</div><span class="phase">${esc(stageText(p))}</span><span>${esc(next(p))}</span>${dateText(p)}</div>`).join('');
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
      const items=p.steps.flatMap((t,index)=>t.date?[{date:t.date,label:t.text,target:index}]:[]);
      if(p.due_value&&p.due_kind!=='suggested')items.push({date:p.due_value,label:'Project deadline',target:'deadline'});
      for(const date of [p.remind,p.shelf==='Waiting'&&p.hold_until]){
        if(date&&!items.some(item=>item.date===date))items.push({date,label:'Follow up',target:'reminder'});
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
        <button type="button" data-do="board" aria-label="Stage board" title="Stage board">Board</button></div>
      </div>
      <p id="searchScope" role="status" hidden></p><section class="panel" id="studioList"></section>
      ${fresh.length?`<section class="panel"><h3>New from Live · ${fresh.length}</h3>${fresh.map((p,i)=>`${i===1?'<details><summary>More sets ('+(fresh.length-1)+')</summary>':''}<div class="line">${button('detail',p.title,p.key,'grow name')}${p.repeats>1?`<small>${p.repeats} sessions · Revisit?</small>`:''}${button('potential','Save as potential',p.key)}${button('destination','Link to existing',p.key)}${button('hide','Keep in Activity',p.key)}</div>`).join('')}${fresh.length>1?'</details>':''}</section>`:''}
      ${suggestions.length?`<details class="panel"><summary>Possible file matches · ${suggestions.length}</summary>${suggestions.map(([p,q])=>`<div class="line" data-p="${esc(p.key)}" data-q="${esc(q.key)}"><span class="grow">${esc(p.title)} · ${esc(q.title)}</span>${q.files.length===1&&q.shelf==='New from Live'?button('combine','Add '+q.files[0].name+' to '+p.title,q.key):p.files.length===1&&p.shelf==='New from Live'?button('combine','Add '+p.files[0].name+' to '+q.title,p.key):button('pick','Review sets',p.key)}</div>`).join('')}</details>`:''}
      ${dates.length?`<details class="panel"><summary>Overdue & upcoming · ${dates.length}</summary>${dates.map(({p,date,label,target})=>`<div class="line" data-target="${target}">${button('detail',p.title,p.key,'grow name')}<span class="grow">${esc(label)}</span><span class="${date<model.today?'late':''}">${dateLabel(date)}</span></div>`).join('')}</details>`:''}`;
    rows();
  }
  function stageSummary(p){
    const position=p.allowed_stages.indexOf(p.stage)+1;
    return `<strong>${esc(stageText(p))}</strong>${position&&p.allowed_stages.length>1?`<small>Stage ${position} of ${p.allowed_stages.length}</small>`:''}`;
  }
  function stepRow(s,i,key){
    return `<div class="step-row">${tool('complete','circle','Complete '+s.text,key,'data-index="'+i+'"')}<button data-do="editStep" data-index="${i}" data-key="${esc(key)}">${esc(s.text)}</button><small>${s.date?dateLabel(s.date):''}</small></div>`;
  }
  function detail(p){
    const t=p.steps[0],date=t?.date||p.remind||(p.shelf==='Waiting'?p.hold_until:'')||'';
    root.innerHTML=`<div class="line project-navigation"><button data-do="back">${icon('back')}${origin==='stage'?'Stage board':origin==='activity'?'Activity':'All projects'}</button><span class="grow"></span>${model.undo?button('undo','Undo file link'):''}
      <label class="text-choice"><span id="shelfName">${esc(p.shelf)}</span><select id="shelf" aria-label="Project status">${options(shelves.includes(p.shelf)?shelves:[p.shelf,...shelves],p.shelf)}</select></label>
      <button data-do="advanced" data-key="${esc(p.key)}" aria-expanded="false" aria-controls="appProject">${isSong(p)?'Release & history':'Project history'}</button>
      ${tool('options','more','Project options',p.key)}</div>
      <p class="error" role="alert"></p><div id="choices"></div>
      <section class="project-identity" style="--tone:${CoverArt.tone(p.key,p.release_info)}">
        <div class="hero line"><div class="featured-art">${Library.art(p)}${tool('colors','edit','Edit cover',p.key)}</div>
        <div class="grow"><h2><button id="projectTitleText" data-do="rename" data-key="${esc(p.key)}" title="Rename project">${esc(p.title)}</button></h2>
          <div class="project-meta"><label class="text-choice"><span id="typeName">${esc(p.kind||'Set type')}</span><select id="kind" aria-label="Project type">${options(types,p.kind)}</select></label>
            <button class="tracked-time" data-do="sessions" data-key="${esc(p.key)}" title="${p.last_seen?'Last worked '+new Date(p.last_seen*1000).toLocaleDateString():''}">· ${duration(p.seconds)} tracked</button></div>
          <div class="stage-summary" id="phase">${stageSummary(p)}</div>
        </div>
        <div class="hero-actions">${button('immersive','Focus mode',p.key)}${open(p)}</div></div>
        <div id="stageMeter">${stageMeter(p,true)}</div>
      </section>
      <section class="panel" data-library style="--tone:${CoverArt.tone(p.key,p.release_info)}"></section>
      <div class="pair project-columns"><section>
        <div class="section-row"><h3>Next steps</h3>${button(t?'add':'editStep','＋ Add step',p.key)}</div>
        ${p.steps.map((step,i)=>stepRow(step,i,p.key)).join('')}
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
    if(noteDrafts.has(p.key))editNotes(p);
    preview();
  }
  function editNotes(p){
    const note=root.querySelector('.project-notes');
    note.hidden=true;
    root.querySelector('#noteEditor')?.remove();
    note.insertAdjacentHTML('afterend',`<div id="noteEditor"><textarea id="projectNotes" aria-label="Project notes" data-key="${esc(p.key)}">${esc(noteDrafts.get(p.key)??p.notes)}</textarea><div class="line">${button('saveNotes','Save notes',p.key,'primary')}${button('cancelNotes','Cancel',p.key)}</div></div>`);
  }
  function preview(){
    root.querySelector('#previewDate').textContent='Tracker · '+dateLabel(root.querySelector('#stepDate').value);
    root.querySelector('#previewText').textContent=root.querySelector('#stepText').value||'Follow up';
  }
  root.oninput=e=>{
    if(e.target.matches('.setList input')){
      const checked=[...root.querySelectorAll('.setList input:checked')];
      root.querySelector('#moveTotal').textContent=checked.length+' selected · '+duration(checked.reduce((total,item)=>total+Number(item.dataset.seconds),0))+'.';
    }
    if(e.target.id==='setSearch'){
      root.querySelectorAll('.setList label').forEach(row=>row.hidden=!row.textContent.toLowerCase().includes(e.target.value.toLowerCase()));
    }
    if(e.target.id==='projectQuery'){query=e.target.value;scoped=false;rows()}
    if(['stepText','stepDate'].includes(e.target.id))preview();
  };
  root.onchange=e=>changeProject(e.target.id,e.target.value);
  async function changeProject(action,value){
    if(!['kind','stage','shelf','deadline'].includes(action))return;
    const projectKey=selected;
    if(ProjectPage.isOpen())ProjectPage.close();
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
    if(result.paths)choice.innerHTML=`<div data-file="${esc(file)}">Choose the folder for ${esc(file)} ${result.paths.map(path=>button('path',path,p.key)).join('')}${button('cancel','Cancel')}</div>`;
    else choice.replaceChildren();
    if(result.paths)choice.scrollIntoView({block:'nearest'});
  }
  root.onclick=async e=>{
    const row=e.target.closest('#studioList article,#studioList .studio-row');
    const b=e.target.closest('[data-do]')||(!e.target.closest('button,input,select,summary,a')&&row?.querySelector('.name'));
    if(!b||editing)return;
    const {do:action,key}=b.dataset,p=lookup(key),t=p?.steps[Number(b.dataset.index||0)],line=b.closest('[data-file]');
    const field=id=>root.querySelector('#'+id);
    editing=true;
    try{
      const dlg=b.closest('.studio-options');
      if(dlg)dlg.close();
      if(action==='dismiss')return;
      if(action==='options'||action==='colors'){optionsDialog(p,action==='colors');return}
      if(action==='resetCover'){await writeCover(key,'');return}
      if(action==='saveColors'){await writeCover(key,dlg.colors().slice(0,2));return}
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
      if(action==='editStep'||action==='add'){
        root.querySelector('.reminders').open=false;
        const index=action==='add'?p.steps.length:Number(b.dataset.index||0);
        field('stepText').value=p.steps[index]?.text||'';
        field('stepDate').value=p.steps[index]?.date||(!index&&(p.remind||(p.shelf==='Waiting'&&p.hold_until)))||'';
        field('notify').checked=!!p.remind&&!index;
        field('reminderChoice').hidden=!!index;
        root.querySelector('[data-do=save]').dataset.index=index;
        field('stepEditor').hidden=false;
        field('stepText').focus();
        preview();return;
      }
      if(action==='gallery'){gallery=key==='grid';localStorage.setItem('studio.gallery',gallery?'1':'0');draw();return}
      if(action==='play'){Library.play(key).catch(e=>Library.notice(e.message));return}
      if(action==='immersive'){window.openFocus(p,show);return}
      if(action==='board'){await board();return}
      if(action==='tab'){tab=key;scoped=!!query;draw();return}
      if(action==='back'){await back();return}
      if(action==='detail'){
        const target=b.closest('[data-target]')?.dataset.target;
        const startStep=b.classList.contains('task-text')||b.textContent==='Add next step';
        await openProject(key);
        if(selected===key&&(startStep||target)){
          editing=false;
          if(target==='deadline')field('deadline').focus();
          else if(target==='reminder'){
            root.querySelector('.reminders').open=true;
            root.querySelector('.reminders summary').focus();
          }else if(target)root.querySelector(`.step-row [data-index="${target}"][data-do=editStep]`)?.click();
          else root.querySelector('.step-row [data-do=editStep],.section-row [data-do=editStep]')?.click();
        }
        return;
      }
      if(['advanced','sessions','rename'].includes(action)){
        if(action==='advanced'&&ProjectPage.isOpen())ProjectPage.close();
        else await ProjectPage.expand(key,{sessions:action==='sessions',rename:action==='rename'});
        return;
      }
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
      if(action==='notes'){if(!field('projectNotes'))editNotes(p);field('projectNotes').focus();return}
      if(action==='saveNotes'||action==='cancelNotes'){
        if(action==='saveNotes'){
          const text=field('projectNotes').value;
          await api({action:'notes',key,text});
          p.notes=text;
          root.querySelector('.project-notes').textContent=text||'No notes yet';
          toast('Notes saved');
        }
        noteDrafts.delete(key);
        field('noteEditor').remove();
        root.querySelector('.project-notes').hidden=false;
        root.querySelector('[data-do=notes]').focus();
        return;
      }
      if(action==='pick'){choose(picker(p));field('setSearch').focus();return}
      if(action==='combine'){
        const {p:a,q:c}=b.parentElement.dataset;
        const moved=await api({action:'move',key:key===a?c:a,fromKey:key,file:p.files[0].name});
        await openProject(moved.key);return;
      }
      if(action==='linkMany'){
        const items=[...field('setPicker').querySelectorAll('input:checked')];
        if(!items.length)throw Error('Choose at least one set.');
        for(const item of items){
          await api({action:'move',key,fromKey:item.dataset.owner,file:item.value});
          item.closest('label').remove();
        }
        await openProject(key);return;
      }
      if(['file','path','open'].includes(action)){await launch(p,line?.dataset.file||p.open_name||p.files[0].name,action==='path'?b.textContent:null);return}
      if(action==='schedule'){
        field('choices').innerHTML=`<div class="line">Reschedule ${esc(t&&(!due(p)||due(p)===t.date)?t.text:p.hold_until===due(p)&&p.shelf==='Waiting'?'follow-up':p.remind&&p.remind===due(p)?'reminder':'project deadline')} <input type="date" id="newDate"  value="${esc(due(p))}">${button('apply','Save date',key,'primary')}${button('cancel','Cancel')}</div>`;field('newDate').focus();return;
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
      }else if(action==='create'){
        field('choices').innerHTML=`<div class="line"><input class="grow" id="newText" placeholder="Project name">${button('createNow','Create project',key,'primary')}${button('cancel','Cancel')}</div>`;field('newText').focus();return;
      }else if(action==='createNow'){
        const text=field('newText').value;
        const result=await api({action:'create',title:text});
        await openProject(result.key);return;
      }else if(action==='move'||action==='split'){
        const target=action==='move'?line.querySelector('select').value:key;
        if(!target)throw Error('Choose a destination first.');
        const moved=await api({action,key:target,fromKey:key,file:line.dataset.file});
        await openProject(moved.key);return;
      }else if(['potential','finish','hide'].includes(action)){
        const value={potential:'Potential',finish:'Finished',hide:'Hidden'}[action];
        await api({action:'shelf',key,value});
        if(action==='finish')Library.notice('Finished · '+p.title);
        if(value!=='Hidden')tab=value;
        if(selected){await back();return}
      }else await api({...t,original:t?.text,action,key});
      await show();
    }catch(err){error(err)}finally{editing=false}
  };
  root.addEventListener('keydown',e=>{
    if(e.target.closest('dialog')||e.isComposing)return;
    if(e.key==='Escape'){
      const cancel=e.target.closest('#choices,#noteEditor,#stepEditor')?.querySelector('[data-do=cancel],[data-do=cancelNotes],[data-do=closeEditor]');
      if(cancel){e.preventDefault();cancel.click()}
    }
    if(e.key==='Enter'&&['newText','newDate','stepText'].includes(e.target.id)){
      e.preventDefault();
      e.target.closest('#choices,#stepEditor')?.querySelector('.primary')?.click();
    }
  });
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
          return `<span tabindex="${i===0?0:-1}" role="button" data-first="${new Date(first*dayMs).toISOString().slice(0,10)}" data-last="${new Date(last*dayMs).toISOString().slice(0,10)}" aria-label="${period} · ${duration(seconds)}" style="--level:${100*seconds/peak}%;--tone:${212+50*i/bins.length}"><i ${seconds||span===7?'':'hidden'}></i>${span===7?`<small>${seconds?duration(seconds):'0m'}</small><small>${new Date(first*dayMs).toLocaleDateString('en-US',{weekday:'short',timeZone:'UTC'})}</small>`:''}</span>`;
        }).join('')}
      </div>
      <div class="trend-axis"><span>${label(start)}</span>${span>1?`<span>${label(end)}</span>`:''}</div>
    </div>`;
  }
  let priorRange;
  function selectPeriod(first,last){
    const range=past.querySelector('#range');
    if(!range)return;
    const from=past.querySelector('#fromDay'),to=past.querySelector('#toDay');
    priorRange??=[range.value,from.value,to.value];
    range.value='Custom';
    from.value=first;to.value=last;
    past.querySelector('#restoreRange').hidden=false;
    renderHistory();
    past.querySelector('#restoreRange').focus({preventScroll:true});
    past.scrollIntoView({block:'start'});
  }
  function bindTimeline(){
    const bars=past.querySelector('.time-bars');
    if(!bars)return;
    const readout=past.querySelector('#barReadout');
    const describe=event=>readout.textContent=event.target.closest('[aria-label]')?.getAttribute('aria-label')||'';
    bars.onpointerover=bars.onfocusin=describe;
    bars.onpointerleave=bars.onfocusout=()=>readout.textContent='';
    bars.onclick=event=>{
      const bar=event.target.closest('[data-first]');
      if(bar)selectPeriod(bar.dataset.first,bar.dataset.last);
    };
    bars.onkeydown=event=>{
      const bar=event.target;
      if(['Enter',' '].includes(event.key)){event.preventDefault();bar.click();return}
      const next={ArrowLeft:bar.previousElementSibling,ArrowRight:bar.nextElementSibling,Home:bars.firstElementChild,End:bars.lastElementChild}[event.key];
      if(!next)return;
      event.preventDefault();
      bar.tabIndex=-1;
      next.tabIndex=0;
      next.focus();
    };
  }
  let historySessions=[],historyRaw='',historyDay='',historySeq=0;
  const splitDays=r=>{
    const entries=Object.entries(r.days||{}).filter(([,s])=>s>0);
    if(entries.length)return entries.map(([day,seconds])=>({...r,day,seconds}));
    return [{...r,day:localDay(new Date(r.start*1000)),seconds:r.days?0:r.seconds}];
  };
  const mergeSessions=files=>{
    const byId=new Map();
    for(const r of files){
      const existing=byId.get(r.id);
      if(existing)existing.seconds+=r.seconds;
      else byId.set(r.id,{...r});
    }
    return [...byId.values()];
  };
  function renderHistory(){
    const field=id=>past.querySelector('#'+id);
    const totals=field('totals');
    if(!totals)return;
    const moreOpen=!!totals.querySelector('.more-projects[open]');
    const openProjects=new Set([...totals.querySelectorAll('.time-project[open]')].map(el=>el.dataset.key));
    const openFiles=new Set([...totals.querySelectorAll('.time-project details[open]')].map(el=>`${el.closest('.time-project')?.dataset.key}\0${el.dataset.file}`));
    let focusTarget=null;
    const active=document.activeElement;
    if(active&&totals.contains(active)){
      if(active.matches('.time-bars > span')){
        focusTarget={type:'bar',index:[...totals.querySelectorAll('.time-bars > span')].indexOf(active)};
      }else if(active.matches('.more-projects > summary')){
        focusTarget={type:'more'};
      }else if(active.matches('.time-project > summary')){
        focusTarget={type:'project',key:active.parentElement.dataset.key};
      }else if(active.matches('.time-project details > summary')){
        focusTarget={type:'file',key:active.closest('.time-project')?.dataset.key,file:active.parentElement.dataset.file};
      }
    }
    const range=field('range').value,now=new Date(),week=new Date();
    week.setDate(now.getDate()-6);
    field('dates').hidden=range!=='Custom';
    const from=range==='Custom'?field('fromDay').value:range==='Today'?localDay(now):range==='This week'?currentWeekStartKey():range==='This month'?localDay(now).slice(0,7)+'-01':range==='Last 7 days'?localDay(week):'';
    const to=range==='Custom'?field('toDay').value:range==='All time'?'':localDay(now);
    const term=field('historySearch').value.toLowerCase();
    const rows=historySessions.filter(r=>{
      const d=r.day;
      return d>=from&&(!to||d<=to)&&[r.title,r.file,d,r.id].join(' ').toLowerCase().includes(term);
    });
    const stamp=t=>new Date(t*1000).toLocaleString();
    const projects=group(rows,'key');
    const longest=projects.length?sum(projects[0]):0;
    const sessionCount=new Set(rows.map(r=>r.id)).size;
    const activeDays=new Set(rows.filter(r=>r.seconds>0).map(r=>r.day)).size;
    const projectRow=g=>`<details class="time-project" data-key="${esc(g[0].key)}"${openProjects.has(g[0].key)?' open':''}>
      <summary tabindex="0">${CoverArt.html(g[0].key,model && lookup(g[0].key)?.release_info)}<b>${esc(g[0].title)}</b><span class="time-meter" aria-hidden="true"><i style="width:${100*sum(g)/(longest||1)}%"></i></span><strong>${duration(sum(g))}</strong></summary>
      ${g[0].key.startsWith('raw:')?'':`<button class="history-link" data-history-project="${esc(g[0].key)}">Open project</button>`}
      ${group(g,'file').map(files=>`<details data-file="${esc(files[0].file||'')}"${openFiles.has(`${g[0].key}\0${files[0].file||''}`)?' open':''}><summary tabindex="0">${esc(files[0].file||'Untitled')} <span class="right">${duration(sum(files))}</span></summary>
        ${mergeSessions(files).map(r=>`<div class="session">#${r.id} · ${stamp(r.start)} – ${r.end?stamp(r.end):'In progress'} <button data-session-note="${r.id}">Notes</button> <b class="right">${duration(r.seconds)}</b></div>`).join('')}</details>`).join('')}
    </details>`;
    totals.innerHTML=rows.length?`
      <section class="panel activity-overview">
        <div><small>Recorded time</small><div class="activity-total">${duration(sum(rows))}</div>
          <div class="activity-counts"><span><b>${sessionCount}</b> session${sessionCount===1?'':'s'}</span><span><b>${activeDays}</b> active day${activeDays===1?'':'s'}</span></div>
        </div>
        ${timeline(rows,from,to || (range==='Custom'?'':localDay(now)))}
      </section>
      <section class="panel time-projects"><h3>Time by project <small>${projects.length} project${projects.length===1?'':'s'}</small></h3>
        ${projects.slice(0,5).map(projectRow).join('')}
        ${projects.length>5?`<details class="more-projects"${moreOpen?' open':''}><summary tabindex="0">${projects.length-5} more project${projects.length===6?'':'s'}</summary>${projects.slice(5).map(projectRow).join('')}</details>`:''}
      </section>`:`<div class="panel" role="status">${term?'No matching sessions.':'No recorded sessions in this range.'}</div>`;
    bindTimeline();
    if(focusTarget){
      let el=null;
      if(focusTarget.type==='bar'){
        const bars=totals.querySelectorAll('.time-bars > span');
        if(focusTarget.index>=0&&bars.length){
          el=bars[Math.min(focusTarget.index,bars.length-1)]||null;
          if(el){
            bars.forEach(b=>{b.tabIndex=-1});
            el.tabIndex=0;
            const readout=totals.querySelector('#barReadout');
            if(readout)readout.textContent=el.getAttribute('aria-label')||'';
          }
        }
      }else if(focusTarget.type==='more'){
        el=totals.querySelector('.more-projects > summary');
      }else if(focusTarget.type==='project'){
        el=[...totals.querySelectorAll('.time-project')].find(d=>d.dataset.key===focusTarget.key)?.querySelector(':scope > summary')||null;
      }else if(focusTarget.type==='file'){
        const proj=[...totals.querySelectorAll('.time-project')].find(d=>d.dataset.key===focusTarget.key);
        el=proj?[...proj.querySelectorAll(':scope > details')].find(d=>d.dataset.file===focusTarget.file)?.querySelector(':scope > summary')||null:null;
      }
      el?.focus({preventScroll:true});
    }
  }
  async function loadHistory({background=false}={}){
    if(background&&(past.hidden||past.closest('[hidden]')))return;
    const id=++historySeq,today=localDay(new Date());
    let raw,sessions;
    try{
      const response=await fetch('/api/history',{cache:'no-store'});
      if(!response.ok)throw Error();
      raw=await response.text();
      sessions=JSON.parse(raw);
    }catch{
      if(id===historySeq&&!background&&!past.querySelector('#totals')){
        past.textContent='History unavailable. Reopen Activity to try again.';
      }
      return;
    }
    if(id!==historySeq)return;
    if(background&&(past.hidden||past.closest('[hidden]')))return;
    if(past.querySelector('#totals')&&raw===historyRaw&&today===historyDay)return;
    historyRaw=raw;historyDay=today;
    historySessions=sessions.flatMap(splitDays);
    if(!past.querySelector('#totals')){
      past.innerHTML=`<div class="line activity-tools">
        <h2>Activity</h2>
        <button id="activityRewind">Studio Rewind</button>
        <button id="jumpSessions">Session edits</button>
        <label class="search-box">${icon('search')}<input type="search" id="historySearch" aria-label="Search projects, files or sessions" placeholder="Search projects and sessions"></label>
        <select id="range" aria-label="Date range"><option>All time</option><option>Today</option><option>This week</option><option>This month</option><option>Last 7 days</option><option>Custom</option></select>
      </div>
      <div id="dates" hidden><button id="restoreRange" hidden>Previous range</button> <label>From <input type="date" id="fromDay"></label><label>To <input type="date" id="toDay"></label></div>
      <div id="totals"></div>`;
      past.oninput=e=>{
        if(e.target.id!=='historySearch'){priorRange=null;past.querySelector('#restoreRange').hidden=true}
        renderHistory();
      };
      past.querySelector('#restoreRange').onclick=()=>{
        if(!priorRange)return;
        ['range','fromDay','toDay'].forEach((id,i)=>past.querySelector('#'+id).value=priorRange[i]);
        priorRange=null;
        past.querySelector('#restoreRange').hidden=true;
        renderHistory();
        past.querySelector('#range').focus();
      };
      past.onclick=e=>{
        const target=e.target.closest('button');
        if(!target)return;
        if(target.dataset.historyProject)openProject(target.dataset.historyProject,false,{from:'activity'});
        if(target.dataset.sessionNote)editSessionNote(target.dataset.sessionNote);
        if(target.id==='activityRewind'){
          const date=past.querySelector('#range').value==='Custom'?past.querySelector('#fromDay').value:'';
          window.openRewind(date.slice(0,7));
        }
        if(target.id==='jumpSessions'){
          const list=document.querySelector('#sessionTools details');
          if(list){list.open=true;list.querySelector('summary').focus();list.scrollIntoView({block:'start'})}
        }
      };
    }
    renderHistory();
  }
  const history=()=>loadHistory({background:false});
  const refreshHistory=()=>loadHistory({background:true});
  // Refresh a resting home screen after a session without disrupting edits.
  setInterval(()=>{
    if(!document.hidden&&!root.hidden&&!root.closest('[hidden]')&&!selected&&!editing&&!query&&
       !root.contains(document.activeElement)&&!root.querySelector('details[open],dialog[open],#choices > *'))show();
  },60000);

  return {show,history,refreshHistory,openProject,home,board,fromBoard,selectPeriod,projects:()=>model?.projects||[]};
})();
