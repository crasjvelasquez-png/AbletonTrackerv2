// Keep the audio node mounted while controls move between the project and footer.
window.Library = (() => {
  const esc = s => escapeHtml(String(s)).replaceAll('"','&quot;');
  const PLAY_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l13 8-13 8Z"/></svg>';
  const PAUSE_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="6" y="4" width="4" height="16" rx="1.2"/><rect x="14" y="4" width="4" height="16" rx="1.2"/></svg>';
  const deck = document.createElement('aside');
  deck.id='deck';
  deck.className='studio';
  deck.hidden=true;
  const audio=document.createElement('audio');
  audio.id='mixAudio';
  document.body.append(audio);
  deck.innerHTML=`
    <div class="transport"><button type="button" id="toggleMix" aria-label="Play or pause">▶</button>
    <div class="mix-version"><b id="mixTitle"></b><select id="versions" aria-label="Export version"></select></div>
    <div class="scrub"><canvas width="900" height="88"></canvas><canvas class="played" width="900" height="88"></canvas><div id="marks"></div>
    <input type="range" id="seekMix" min="0" max="1000" value="0" aria-label="Seek"></div>
    <output id="mixTime"></output><button type="button" id="closeMix" aria-label="Close player">×</button></div>
    <form class="cue-bar"><input id="cueText" placeholder="Note at playhead…" aria-label="Timed note" maxlength="500" required>
    <button type="submit" id="cueSave">Add note</button><div id="cues"></div><button type="button" id="addCue">＋ Add note at 0:00</button></form><small role="status"></small>`;
  document.body.append(deck);
  const $=s=>deck.querySelector(s), versions=$('#versions'), seek=$('#seekMix'), cueInput=$('#cueText');
  let mix, activeKey='', activeTitle='', request=0, decoding, prepared=false, cueTime=null, savingCue=false;
  const clock=s=>Math.floor((Number(s)||0)/60)+':'+String(Math.floor((Number(s)||0)%60)).padStart(2,'0');
  const cueDirty=()=>Boolean(cueInput.value.trim());
  const shortVersionName=name=>{
    const raw=String(name||'');
    const tail=raw.split('/').pop()||raw;
    return tail.includes(' · ')?tail.split(' · ').pop():tail;
  };
  function formatExportDate(modified){
    const n=Number(modified);
    if(!Number.isFinite(n)||n<=0)return '';
    const ms=n>1e14?n/1e6:(n<1e11?n*1000:n);
    const d=new Date(ms);
    if(Number.isNaN(d.getTime()))return '';
    return d.toLocaleDateString(undefined,{month:'short',day:'numeric',year:d.getFullYear()!==new Date().getFullYear()?'numeric':undefined});
  }
  function updateAddCueLabel(){
    const writing=deck.classList.contains('writing-cue');
    const at=clock(writing&&cueTime!==null?cueTime:audio.currentTime);
    $('#addCue').textContent=writing?'Cancel':`＋ Add note at ${at}`;
    if(writing){
      cueInput.placeholder=`Note at ${at}…`;
      $('#cueSave').textContent=`Save at ${at}`;
    }else{
      cueInput.placeholder='Note at playhead…';
      $('#cueSave').textContent='Save note';
    }
  }
  function syncDeckHeight(){
    const docked=!deck.hidden&&deck.parentElement===document.body;
    document.body.style.setProperty('--deck-height',docked?deck.offsetHeight+'px':'0px');
  }
  function cueEditor(open){
    deck.classList.toggle('writing-cue',open);
    if(open){
      if(cueTime===null)cueTime=audio.currentTime;
      updateAddCueLabel();
      cueInput.focus();
    }else{
      cueTime=null;
      updateAddCueLabel();
    }
    syncDeckHeight();
  }
  async function confirmAction({title,body,confirmLabel,fallback}){
    if(typeof window.confirmDialog==='function'){
      return window.confirmDialog({title,body,confirmLabel});
    }
    return confirm(fallback||title);
  }
  async function confirmDiscardCue(actionText){
    if(!cueDirty())return true;
    const at=clock(cueTime!==null?cueTime:audio.currentTime);
    return confirmAction({
      title:'Discard timed note?',
      body:`You have an unsaved timed note at <strong>${esc(at)}</strong>. ${esc(actionText)}`,
      confirmLabel:'Discard note',
      fallback:`Discard unsaved timed note at ${at}?`,
    });
  }
  $('#addCue').onclick=async()=>{
    if(deck.classList.contains('writing-cue')){
      if(cueDirty()){
        const ok=await confirmDiscardCue('Cancel editing and discard this draft?');
        if(!ok){cueInput.focus();return}
      }
      cueInput.value='';
      cueEditor(false);
    }else{
      cueTime=audio.currentTime;
      cueEditor(true);
    }
  };
  cueInput.addEventListener('keydown',async e=>{
    if(e.key!=='Escape')return;
    e.preventDefault();
    e.stopPropagation();
    if(cueDirty()){
      const ok=await confirmDiscardCue('Cancel editing and discard this draft?');
      if(!ok){cueInput.focus();return}
    }
    cueInput.value='';
    cueEditor(false);
    $('#addCue').focus();
  });
  function syncInlineMeta(){
    const panelEl=deck.closest('[data-library]');
    const metaEl=panelEl?.querySelector('[data-export-meta]');
    if(!metaEl||!mix)return;
    const label=shortVersionName(mix.name);
    const date=formatExportDate(mix.modified);
    metaEl.textContent=date?`${label} · ${date}`:label;
    metaEl.title=mix.name||'';
  }
  function placePlayer(host){
    const parent=host||document.body;
    if(deck.parentElement!==parent){
      parent.append(deck);
      if(!cueDirty())cueEditor(false);
      formatVersions();
    }
    deck.classList.toggle('is-docked',!host);
    syncInlineMeta();
    syncDeckHeight();
  }
  function closePlayer(force=false){
    clearPreviewState();
    request++;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    decoding?.abort();
    mix=null;
    activeKey='';
    activeTitle='';
    prepared=false;
    cueTime=null;
    if(force||!cueDirty())cueInput.value='';
    deck.classList.remove('writing-cue','is-preview');
    deck.hidden=true;
    updateAddCueLabel();
    syncDeckHeight();
    syncCardState();
  }
  function undock(){
    if(deck.parentElement===document.body)return;
    if(prepared&&!cueDirty())closePlayer(true);
    placePlayer();
  }
  function hasOpenOverlay(){
    if(document.querySelector(
      'dialog[open],.modal-backdrop.show,.detail-modal-backdrop.is-open,.pp-modal-backdrop,#guideBackdrop.is-open,#guideBackdrop:not([hidden])'
    ))return true;
    try{if(document.querySelector(':popover-open'))return true}catch{/* Older engines */}
    return false;
  }

  // A deliberate hover previews a cover. Leaving stops it, a click keeps it playing.
  let preview=null, pendingPreview=null, hoverTimer=null;
  const studio=document.getElementById('studio');
  function clearPreviewState(){
    clearTimeout(hoverTimer);
    hoverTimer=null;
    preview=null;
    pendingPreview=null;
    deck.classList.remove('is-preview');
  }
  function syncCardState(){
    if(!studio)return;
    const buttons=studio.querySelectorAll('#studioList [data-do=play]');
    for(const btn of buttons){
      if(!btn.dataset.baseLabel){
        const raw=(btn.getAttribute('aria-label')||'Play latest export').replace(/\bbounce\b/i,'export');
        btn.dataset.baseLabel=raw;
      }
      const key=btn.dataset.key||'';
      const title=btn.dataset.baseLabel.replace(/^Play latest export for\s+/i,'')||activeTitle||'track';
      let nextState='idle';
      if(preview===btn)nextState='preview';
      else if(pendingPreview===btn)nextState='pending';
      else if(!deck.hidden&&!prepared&&activeKey&&key===activeKey){
        nextState=audio.paused?'paused':'playing';
      }
      if(btn.dataset.playback===nextState)continue;
      // Keep the pointer target attached while a hover becomes a click.
      const pause=nextState==='playing'||nextState==='preview';
      if(btn.dataset.pauseIcon!==String(pause)){
        btn.innerHTML=pause?PAUSE_ICON:PLAY_ICON;
        btn.dataset.pauseIcon=String(pause);
      }
      btn.dataset.playback=nextState;
      const article=btn.closest('article');
      const tile=btn.closest('.tile');
      article?.classList.toggle('is-active-track',nextState==='playing'||nextState==='paused');
      article?.classList.toggle('is-playing',nextState==='playing');
      article?.classList.toggle('is-previewing',nextState==='preview');
      article?.classList.toggle('is-preview-pending',nextState==='pending');
      btn.setAttribute('aria-pressed',nextState==='playing'||nextState==='preview'?'true':'false');
      if(nextState==='preview'){
        btn.title=`Previewing ${title} · Click to keep playing`;
        btn.setAttribute('aria-label',`Previewing ${title}, click to keep playing`);
        tile?.setAttribute('data-playback-hint','Previewing · Click to keep');
      }else if(nextState==='pending'){
        btn.title=`Hover to preview ${title} · Click to play`;
        btn.setAttribute('aria-label',`${btn.dataset.baseLabel} (hover to preview)`);
        tile?.setAttribute('data-playback-hint','Hover to preview…');
      }else if(nextState==='playing'){
        btn.title=`Pause ${title}`;
        btn.setAttribute('aria-label',`Pause ${title}`);
        tile?.setAttribute('data-playback-hint','Playing');
      }else if(nextState==='paused'){
        btn.title=`Resume ${title}`;
        btn.setAttribute('aria-label',`Resume ${title}`);
        tile?.setAttribute('data-playback-hint','Paused');
      }else{
        btn.title=`${btn.dataset.baseLabel} · Hover to preview`;
        btn.setAttribute('aria-label',`${btn.dataset.baseLabel}, hover to preview`);
        tile?.removeAttribute('data-playback-hint');
      }
    }
  }
  const appRoot=document.getElementById('app')||document.body;
  new MutationObserver(()=>{
    if(deck.parentElement!==document.body&&(!deck.isConnected||deck.parentElement?.closest('[hidden]')))undock();
    syncCardState();
  }).observe(appRoot,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});

  async function post(url,data){
    const res=await fetch('/api/'+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const value=await res.json();
    if(!res.ok)throw Error(value.error||'Please try again');
    return value;
  }
  function art(p){
    return `<span class="art" data-art="${esc(p.key)}">${CoverArt.html(p.key,p.release_info)}</span>`;
  }
  studio?.addEventListener('pointerover',e=>{
    const cover=e.target.closest('.records [data-do=play]');
    if(!cover||cover.contains(e.relatedTarget)||!deck.hidden||e.pointerType!=='mouse')return;
    clearTimeout(hoverTimer);
    pendingPreview=cover;
    syncCardState();
    hoverTimer=setTimeout(async()=>{
      if(!deck.hidden||!cover.matches(':hover')){
        if(pendingPreview===cover){pendingPreview=null;syncCardState()}
        return;
      }
      const id=++request;
      try{
        const data=await post('library',{key:cover.dataset.key});
        if(request!==id||!deck.hidden||!cover.matches(':hover')||!data.versions.length){
          if(pendingPreview===cover){pendingPreview=null;syncCardState()}
          return;
        }
        pendingPreview=null;
        preview=cover;
        deck.classList.add('is-preview');
        start(data,0,true,cover.dataset.key);
        $('small').textContent='Previewing · Move away to stop or click Play to keep.';
        syncCardState();
      }catch{
        if(pendingPreview===cover){pendingPreview=null;syncCardState()}
      }
    },650);
  });
  studio?.addEventListener('pointerout',e=>{
    const cover=e.target.closest('.records [data-do=play]');
    if(!cover||cover.contains(e.relatedTarget))return;
    clearTimeout(hoverTimer);
    hoverTimer=null;
    if(pendingPreview===cover){pendingPreview=null;syncCardState()}
    if(preview===cover)closePlayer(true);
  });
  studio?.addEventListener('click',e=>{
    if(preview&&preview.contains(e.target)){
      e.stopImmediatePropagation();
      preview=null;
      pendingPreview=null;
      deck.classList.remove('is-preview');
      if($('small').textContent.startsWith('Previewing'))$('small').textContent='';
      resume();
      syncCardState();
    }else if(pendingPreview&&pendingPreview.contains(e.target)){
      clearTimeout(hoverTimer);
      hoverTimer=null;
      pendingPreview=null;
      syncCardState();
    }
  },true);
  function notice(text){
    if(!text)return;
    if(typeof window.toast==='function'){
      window.toast(text);
      return;
    }
    const el=document.createElement('div');
    el.className='mixNotice';el.role='status';el.textContent=text;
    document.body.append(el);setTimeout(()=>el.remove(),3400);
  }
  function progress(){
    seek.value=audio.currentTime/(audio.duration||1)*1000;
    $('#mixTime').textContent=clock(audio.currentTime)+' / '+clock(audio.duration||0);
    $('.scrub').style.setProperty('--played',seek.value/10+'%');
    if(!deck.classList.contains('writing-cue'))updateAddCueLabel();
  }
  function notes(){
    if(!mix)return;
    $('#cues').innerHTML=mix.cues.map(([id,t,text])=>
      `<button type="button" data-jump="${t}"><time>${clock(t)}</time> ${esc(text)}</button><button type="button" data-remove="${id}" aria-label="Remove note at ${clock(t)}">×</button>`).join('');
    $('#marks').innerHTML=mix.cues.map(([,t,text])=>
      `<button type="button" data-jump="${t}" title="${esc(clock(t)+' · '+text)}" aria-label="Jump to ${clock(t)}: ${esc(text)}" style="left:${100*t/(audio.duration||1)}%"></button>`).join('');
  }
  async function updateNote(data){
    const target=mix;
    if(!target)return false;
    try{
      target.cues=await post('cue',{id:target.id,...data});
      if(mix===target){
        notes();
        if(data.text){
          cueInput.value='';
          cueEditor(false);
        }
      }
      return true;
    }catch(e){
      notice(e.message);
      return false;
    }
  }
  $('form').onsubmit=async e=>{
    e.preventDefault();
    if(savingCue)return;
    const text=cueInput.value.trim();
    if(!text){cueInput.focus();return}
    const position=cueTime!==null?cueTime:audio.currentTime;
    savingCue=true;
    $('#cueSave').disabled=true;
    try{
      const ok=await updateNote({position,text});
      if(ok)notice(`Note saved at ${clock(position)}`);
    }finally{
      savingCue=false;
      $('#cueSave').disabled=false;
    }
  };
  deck.onclick=async e=>{
    const {jump,remove}=e.target.closest('button')?.dataset||{};
    if(jump!==undefined){
      const t=Number(jump);
      if(Number.isFinite(t)){
        audio.currentTime=t;
        if(deck.classList.contains('writing-cue')){cueTime=t;updateAddCueLabel()}
      }
    }
    if(remove!==undefined){
      const cue=mix?.cues?.find(([id])=>String(id)===String(remove));
      const detail=cue?`<strong>${esc(clock(cue[1]))}</strong>${cue[2]?` (“${esc(cue[2])}”)`:''}`:'this timed note';
      const ok=await confirmAction({
        title:'Remove timed note',
        body:`Remove the note at ${detail}?`,
        confirmLabel:'Remove note',
        fallback:'Remove this timed note?',
      });
      if(ok){
        const removed=await updateNote({remove});
        if(removed)notice('Timed note removed');
      }
    }
  };
  seek.ondblclick=()=>{cueTime=audio.currentTime;cueEditor(true)};
  seek.title='Seek, or double-click to add a note at this time';
  seek.oninput=()=>{
    if(!audio.duration)return;
    audio.currentTime=seek.value*audio.duration/1000;
    if(deck.classList.contains('writing-cue')){cueTime=audio.currentTime;updateAddCueLabel()}
  };
  audio.ontimeupdate=progress;
  audio.onplay=()=>{
    prepared=false;
    $('#toggleMix').textContent='Ⅱ';
    $('#toggleMix').setAttribute('aria-label','Pause');
    syncCardState();
  };
  audio.onpause=()=>{
    $('#toggleMix').textContent='▶';
    $('#toggleMix').setAttribute('aria-label','Play');
    syncCardState();
  };
  audio.onerror=()=>$('small').textContent='Unable to play this file. Check the drive or try another version.';
  const resume=()=>audio.play().catch(e=>{if(e.name==='NotAllowedError')$('small').textContent='Press play to start.'});
  const toggle=()=>audio.paused?resume():audio.pause();
  $('#toggleMix').onclick=toggle;
  $('#closeMix').onclick=async()=>{
    if(!preview&&cueDirty()){
      const ok=await confirmDiscardCue('Close the player and discard this draft?');
      if(!ok){cueInput.focus();return}
    }
    closePlayer(true);
  };
  new ResizeObserver(()=>{syncDeckHeight()}).observe(deck);
  async function waveform(url){
    decoding?.abort();
    const controller=decoding=new AbortController();
    const ctx=$('canvas').getContext('2d');
    const played=$('canvas.played').getContext('2d');
    ctx.clearRect(0,0,900,88);
    played.clearRect(0,0,900,88);
    try {
      const res=await fetch(url,{signal:controller.signal});
      if(!res.ok||Number(res.headers.get('Content-Length'))>160000000){controller.abort();throw Error()}
      const buffer=await new OfflineAudioContext(1,1,12000).decodeAudioData(await res.arrayBuffer());
      if(controller!==decoding||deck.hidden)return;
      const samples=buffer.getChannelData(0);
      ctx.fillStyle='#828289';
      const style=getComputedStyle(deck);
      played.fillStyle=style.getPropertyValue('--tone').trim()||style.getPropertyValue('--accent').trim();
      for(let x=0;x<900;x+=4){
        let peak=0;
        for(let i=Math.floor(x*samples.length/900);i<(x+4)*samples.length/900;i++)peak=Math.max(peak,Math.abs(samples[i]));
        const h=Math.max(1,Math.min(44,peak*44));
        for(const target of [ctx,played]){
          target.beginPath();
          target.roundRect(x,44-h,2.6,2*h,1.3);
          target.fill();
        }
      }
    }catch(e){if(controller===decoding&&e.name!=='AbortError')$('small').textContent='Waveform unavailable. Use the seek bar.'}
  }
  function formatVersions(){
    const inline=deck.parentElement!==document.body;
    const counts=new Map();
    for(const option of versions.options){
      const name=shortVersionName(option.title);
      counts.set(name,(counts.get(name)||0)+1);
    }
    for(const option of versions.options){
      const name=shortVersionName(option.title);
      option.text=inline&&counts.get(name)===1?name:option.title;
    }
  }
  function start(data,index=0,autoplay=true,key=''){
    const sameProject=Boolean(key&&activeKey&&key===activeKey);
    prepared=!autoplay;
    activeKey=key||activeKey;
    activeTitle=data.title||'';
    deck.hidden=false;
    deck.classList.toggle('is-docked',deck.parentElement===document.body);
    $('#mixTitle').textContent=data.title;
    versions.replaceChildren(...data.versions.map((v,i)=>Object.assign(new Option(v.name,i),{title:v.name})));
    formatVersions();
    function load(i,at,play,keepDraft=false){
      mix=data.versions[i];versions.selectedIndex=i;
      if(!preview)$('small').textContent='';
      if(!keepDraft){
        cueInput.value='';
        cueTime=null;
        deck.classList.remove('writing-cue');
      }
      $('#marks').replaceChildren();$('#cues').replaceChildren();
      syncInlineMeta();
      const url='/api/audio?id='+mix.id;
      audio.onloadedmetadata=()=>{
        audio.currentTime=Math.min(at,Math.max(0,audio.duration-.1));progress();notes();updateAddCueLabel();
      };
      audio.src=url;
      if(play)resume();
      else {
        $('#toggleMix').textContent='▶';
        $('#toggleMix').setAttribute('aria-label','Play');
      }
      waveform(url);
      updateAddCueLabel();
      syncDeckHeight();
      syncCardState();
    }
    versions.onchange=()=>load(versions.selectedIndex,audio.currentTime,!audio.paused,true);
    load(index,0,autoplay,sameProject&&cueDirty());
  }
  async function play(key){
    if(!deck.hidden&&!prepared&&!preview&&activeKey&&activeKey===key&&mix){
      toggle();
      return;
    }
    if(activeKey&&activeKey!==key&&cueDirty()){
      const ok=await confirmDiscardCue('Switch tracks and discard this draft?');
      if(!ok){cueInput.focus();return}
    }
    const id=++request;
    const data=await post('library',{key});
    if(id!==request)return;
    if(data.offline.length&&!data.versions.length)return notice('Offline · Connect the drive to play this project.');
    if(!data.versions.length)return notice(data.warnings[0]||'No export found in the linked set folders.');
    clearPreviewState();
    start(data,0,true,key);
  }
  async function panel(el,key){
    el.textContent='Looking for exports…';
    try{
      const data=await post('library',{key});
      if(!el.isConnected||el.closest('[hidden]'))return;
      const latest=data.versions[0]||null;
      const latestLabel=latest?shortVersionName(latest.name):'';
      const latestDate=latest?formatExportDate(latest.modified):'';
      const totalFiles=data.ids.length;
      const fileCountText=`${totalFiles} ${totalFiles===1?'file':'files'}`;
      const zipSummary=`${data.versions.length} ${data.versions.length===1?'export':'exports'} · ${data.stems.length} ${data.stems.length===1?'stem':'stems'}`;

      el.innerHTML=`<div class="bounce-heading"><div class="bounce-title-group"><h3>Latest export</h3>
        ${latest?`<p class="export-meta" data-export-meta title="${esc(latest.name)}">${esc(latestDate?`${latestLabel} · ${latestDate}`:latestLabel)}</p>`:''}</div>
        <details data-bounce-menu><summary aria-label="Export options">•••</summary><div class="bounce-tools">
          <button type="button" data-refresh>Refresh</button>
          ${totalFiles?`<button type="button" data-zip>Save ZIP to Downloads (${fileCountText})</button>`:''}
          ${totalFiles?`<details><summary>ZIP contents · ${zipSummary}</summary>
            ${[...data.versions.map(v=>v.name),...data.stems].map(name=>`<p>${esc(name)}</p>`).join('')}</details>`:''}
        </div></details></div>
        <div class="inline-player"></div>
        ${data.versions.length?`<button type="button" class="bounce" data-mix="0">▶ Play ${esc(latestLabel)}</button>`:
          data.offline.length?'':'<div class="empty-bounce-row"><p class="empty-bounce">Export audio to the Live project folder or its Exports folder, then refresh.</p><button type="button" class="bounce-refresh" data-refresh>Refresh</button></div>'}
        ${data.offline.length?`<details data-offline><summary>Offline · Last known files (${data.offline.length})</summary>
          ${data.offline.map(v=>`<p>${esc(v.name)} · ${new Date(v.modified).toLocaleDateString()}</p>
            ${v.cues.map(([time,text])=>`<small>${clock(time)} · ${esc(text)}</small><br>`).join('')}`).join('')}
          </details><div class="empty-bounce-row"><p class="empty-bounce">Reconnect the drive for playback and ZIPs, then refresh.</p><button type="button" class="bounce-refresh" data-refresh>Refresh</button></div>`:''}
        <small>${esc(data.warnings.join(' · '))}</small>
        ${data.warnings.some(w=>w.endsWith('missing'))?'<p>Connect the drive or <a href="#settings-projects">pin the folder in Settings</a>, then refresh.</p>':''}
        <p role="status"></p>`;
      const host=el.querySelector('.inline-player');
      const active=!deck.hidden&&data.versions.some(v=>v.id===mix?.id);
      if(data.versions.length&&(active||deck.hidden)){
        placePlayer(host);
        if(!active)start(data,0,false,key);
      }
      el.querySelectorAll('[data-refresh]').forEach(btn=>{
        btn.onclick=()=>{undock();panel(el,key)};
      });
      el.querySelectorAll('[data-mix]').forEach(b=>b.onclick=async()=>{
        if(activeKey&&activeKey!==key&&cueDirty()){
          const ok=await confirmDiscardCue('Switch tracks and discard this draft?');
          if(!ok){cueInput.focus();return}
        }
        request++;
        clearPreviewState();
        placePlayer(host);
        start(data,+b.dataset.mix,true,key);
      });
      const zip=el.querySelector('[data-zip]');
      if(zip)zip.onclick=async()=>{
        el.querySelector('[data-bounce-menu]').open=false;
        const status=el.querySelector('p[role=status]');
        zip.disabled=true;status.textContent=`Saving ${fileCountText} to Downloads…`;
        try{
          const result=await post('library',{key,action:'zip',ids:data.ids});
          const msg=`Saved ${result.saved} to Downloads (${fileCountText})`;
          status.textContent=msg;
          window.DashboardExtras?.addRevealButton(status,result.saved);
          notice(msg);
        }catch(e){status.textContent=e.message;notice(e.message)}finally{zip.disabled=false}
      };
    }catch(e){el.textContent=e.message}
  }
  document.addEventListener('click',e=>{
    document.querySelectorAll('[data-bounce-menu][open]').forEach(menu=>{
      if(!menu.contains(e.target))menu.open=false;
    });
  });
  document.addEventListener('keydown',e=>{
    if(
      e.metaKey||e.ctrlKey||e.altKey||
      e.target.closest('input,textarea,select,button,summary,a[href],[contenteditable],[role="button"],[role="option"],[role="tab"]')||
      hasOpenOverlay()
    )return;
    if(e.code==='Space'&&!deck.hidden){e.preventDefault();toggle()}
    if(e.key==='/'){
      const queryInput=document.querySelector('#projectQuery');
      if(queryInput&&queryInput.offsetWidth>0&&!queryInput.closest('[hidden]')){
        e.preventDefault();
        queryInput.focus();
      }
    }
  });
  return {art,play,panel,post,notice};
})();
