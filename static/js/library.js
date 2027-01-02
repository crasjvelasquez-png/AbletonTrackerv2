// Keep the audio node mounted while controls move between the project and footer.
window.Library = (() => {
  const esc = s => escapeHtml(String(s)).replaceAll('"','&quot;');
  const deck = document.createElement('aside');
  deck.id='deck';
  deck.className='studio';
  deck.hidden=true;
  const audio=document.createElement('audio');
  audio.id='mixAudio';
  document.body.append(audio);
  deck.innerHTML=`
    <div class="transport"><button id="toggleMix" aria-label="Play or pause">▶</button>
    <div class="mix-version"><b id="mixTitle"></b><select id="versions" aria-label="Mix version"></select></div>
    <div class="scrub"><canvas width="900" height="88"></canvas><canvas class="played" width="900" height="88"></canvas><div id="marks"></div>
    <input type="range" id="seekMix" min="0" max="1000" value="0" aria-label="Seek"></div>
    <output id="mixTime"></output><button id="closeMix" aria-label="Close player">×</button></div>
    <form><input id="cueText" placeholder="Note at playhead…" aria-label="Timed note" maxlength="500" required>
    <button id="cueSave">Add note</button><div id="cues"></div><button type="button" id="addCue">＋ Add note</button></form><small role="status"></small>`;
  document.body.append(deck);
  const $=s=>deck.querySelector(s), versions=$('#versions'), seek=$('#seekMix');
  let mix, request=0, decoding, prepared=false;
  function cueEditor(open){
    deck.classList.toggle('writing-cue',open);
    $('#addCue').textContent=open?'Cancel':'＋ Add note';
    if(open)$('#cueText').focus();
  }
  $('#addCue').onclick=()=>cueEditor(!deck.classList.contains('writing-cue'));
  function placePlayer(host){
    const parent=host||document.body;
    if(deck.parentElement!==parent){
      parent.append(deck);
      if(!$('#cueText').value)cueEditor(false);
      formatVersions();
    }
    document.body.style.setProperty('--deck-height',host||deck.hidden?'0px':deck.offsetHeight+'px');
  }
  function undock(){
    if(deck.parentElement===document.body)return;
    if(prepared)$('#closeMix').click();
    placePlayer();
  }
  new MutationObserver(()=>{
    if(!deck.isConnected||deck.closest('#appBoard[hidden],#studio[hidden]'))undock();
  }).observe(document.getElementById('appBoard'),{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});

  const clock=s=>Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
  async function post(url,data){
    const res=await fetch('/api/'+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const value=await res.json();
    if(!res.ok)throw Error(value.error||'Please try again');
    return value;
  }
  function art(p){
    return `<span class="art" data-art="${esc(p.key)}" title="Drop cover art here">${CoverArt.html(p.key,p.release_info)}</span>`;
  }
  // A deliberate hover previews a cover. Leaving stops it, a click keeps it playing.
  let preview, hoverTimer;
  const studio=document.getElementById('studio');
  studio.addEventListener('pointerover',e=>{
    const cover=e.target.closest('.records [data-do=play]');
    if(!cover||cover.contains(e.relatedTarget)||!deck.hidden||e.pointerType!=='mouse')return;
    clearTimeout(hoverTimer);
    hoverTimer=setTimeout(async()=>{
      if(!deck.hidden||!cover.matches(':hover'))return;
      const id=++request;
      try{
        const data=await post('library',{key:cover.dataset.key});
        if(request!==id||!deck.hidden||!cover.matches(':hover')||!data.versions.length)return;
        preview=cover;
        start(data);
      }catch{/* A click reports failures. */}
    },650);
  });
  studio.addEventListener('pointerout',e=>{
    const cover=e.target.closest('.records [data-do=play]');
    if(!cover||cover.contains(e.relatedTarget))return;
    clearTimeout(hoverTimer);
    if(preview===cover)$('#closeMix').click();
  });
  studio.addEventListener('click',e=>{
    if(preview&&preview.contains(e.target)){
      e.stopImmediatePropagation();preview=null;resume();
    }
  },true);
  function notice(text){
    const el=document.createElement('div');
    el.className='mixNotice';el.role='status';el.textContent=text;
    document.body.append(el);setTimeout(()=>el.remove(),3400);
  }
  function progress(){
    seek.value=audio.currentTime/(audio.duration||1)*1000;
    $('#mixTime').textContent=clock(audio.currentTime)+' / '+clock(audio.duration||0);
    $('.scrub').style.setProperty('--played',seek.value/10+'%');
  }
  function notes(){
    $('#cues').innerHTML=mix.cues.map(([id,t,text])=>
      `<button type="button" data-jump="${t}"><time>${clock(t)}</time> ${esc(text)}</button><button type="button" data-remove="${id}" aria-label="Remove note">×</button>`).join('');
    $('#marks').innerHTML=mix.cues.map(([,t,text])=>
      `<button type="button" data-jump="${t}" title="${esc(text)}" style="left:${100*t/(audio.duration||1)}%"></button>`).join('');
  }
  async function updateNote(data){
    const target=mix;
    try{
      target.cues=await post('cue',{id:target.id,...data});
      if(mix===target){notes();if(data.text){$('#cueText').value='';cueEditor(false)}}
    }catch(e){notice(e.message)}
  }
  $('form').onsubmit=e=>{
    e.preventDefault();
    updateNote({position:audio.currentTime,text:$('#cueText').value});
  };
  deck.onclick=e=>{
    const {jump,remove}=e.target.closest('button')?.dataset||{};
    if(jump)audio.currentTime=Number(jump);
    if(remove&&confirm('Remove this note?'))updateNote({remove});
  };
  seek.ondblclick=()=>cueEditor(true);
  seek.title='Seek, then double-click to write a note';
  seek.oninput=()=>{if(audio.duration)audio.currentTime=seek.value*audio.duration/1000};
  audio.ontimeupdate=progress;
  audio.onplay=()=>{prepared=false;$('#toggleMix').textContent='Ⅱ'};
  audio.onpause=()=>$('#toggleMix').textContent='▶';
  audio.onerror=()=>$('small').textContent='Unable to play this file. Check the drive or try another version.';
  const resume=()=>audio.play().catch(e=>{if(e.name==='NotAllowedError')$('small').textContent='Press play to start.'});
  const toggle=()=>audio.paused?resume():audio.pause();
  $('#toggleMix').onclick=toggle;
  $('#closeMix').onclick=()=>{
    preview=null;request++;audio.pause();audio.removeAttribute('src');audio.load();decoding?.abort();
    deck.hidden=true;document.body.style.removeProperty('--deck-height');
  };
  new ResizeObserver(()=>{if(!deck.hidden&&deck.parentElement===document.body)document.body.style.setProperty('--deck-height',deck.offsetHeight+'px')}).observe(deck);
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
      const name=option.title.split('/').pop();
      counts.set(name,(counts.get(name)||0)+1);
    }
    for(const option of versions.options){
      const name=option.title.split('/').pop();
      option.text=inline&&counts.get(name)===1?name:option.title;
    }
  }
  function start(data,index=0,autoplay=true){
    prepared=!autoplay;
    deck.hidden=false;
    $('#mixTitle').textContent=data.title;
    versions.replaceChildren(...data.versions.map((v,i)=>Object.assign(new Option(v.name,i),{title:v.name})));
    formatVersions();
    function load(i,at,play){
      mix=data.versions[i];versions.selectedIndex=i;
      $('small').textContent='';$('#cueText').value='';$('#marks').replaceChildren();$('#cues').replaceChildren();
      const url='/api/audio?id='+mix.id;
      audio.onloadedmetadata=()=>{
        audio.currentTime=Math.min(at,Math.max(0,audio.duration-.1));progress();notes();
      };
      audio.src=url;if(play)resume();waveform(url);
    }
    versions.onchange=()=>load(versions.selectedIndex,audio.currentTime,!audio.paused);
    load(index,0,autoplay);
  }
  async function play(key){
    const id=++request;
    const data=await post('library',{key});
    if(id!==request)return;
    if(data.offline.length&&!data.versions.length)return notice('Offline · Connect the drive to play this project.');
    if(!data.versions.length)return notice(data.warnings[0]||'No bounce found in the linked set folders.');
    start(data);
  }
  async function panel(el,key){
    el.textContent='Looking for bounces…';
    try{
      const data=await post('library',{key});
      if(!el.isConnected||el.closest('[hidden]'))return;

      el.innerHTML=`<div class="bounce-heading"><h3>Latest bounce</h3>
        <details data-bounce-menu><summary aria-label="Bounce options">•••</summary><div class="bounce-tools">
          <button data-refresh>Refresh</button>
          ${data.ids.length?'<button data-zip>Save ZIP to Downloads</button>':''}
          ${data.ids.length?`<details><summary>ZIP contents · ${data.versions.length} exports · ${data.stems.length} stems</summary>
            ${[...data.versions.map(v=>v.name),...data.stems].map(name=>`<p>${esc(name)}</p>`).join('')}</details>`:''}
        </div></details></div>
        <div class="inline-player"></div>
        ${data.versions.length?`<button class="bounce" data-mix="0">▶ Play ${esc(data.versions[0].name)}</button>`:
          data.offline.length?'':'<p class="empty-bounce">Export audio to the Live project folder or its Exports folder, then refresh.</p>'}
        ${data.offline.length?`<details data-offline><summary>Offline · Last known files (${data.offline.length})</summary>
          ${data.offline.map(v=>`<p>${esc(v.name)} · ${new Date(v.modified).toLocaleDateString()}</p>
            ${v.cues.map(([time,text])=>`<small>${clock(time)} · ${esc(text)}</small><br>`).join('')}`).join('')}
          </details><p>Reconnect the drive for playback and ZIPs, then refresh.</p>`:''}
        <small>${esc(data.warnings.join(' · '))}</small>
        ${data.warnings.some(w=>w.endsWith('missing'))?'<p>Connect the drive or <a href="#settings-projects">pin the folder in Settings</a>, then refresh.</p>':''}
        <p role="status"></p>`;
      const host=el.querySelector('.inline-player');
      const active=!deck.hidden&&data.versions.some(v=>v.id===mix?.id);
      if(data.versions.length&&(active||deck.hidden)){
        placePlayer(host);
        if(!active)start(data,0,false);
      }
      el.querySelector('[data-refresh]').onclick=()=>{undock();panel(el,key)};
      el.querySelectorAll('[data-mix]').forEach(b=>b.onclick=()=>{request++;placePlayer(host);start(data,+b.dataset.mix)});
      const zip=el.querySelector('[data-zip]');
      if(zip)zip.onclick=async()=>{
        el.querySelector('[data-bounce-menu]').open=false;
        const status=el.querySelector('p[role=status]');
        zip.disabled=true;status.textContent='Saving…';
        try{
          const result=await post('library',{key,action:'zip',ids:data.ids});
          status.textContent='Saved '+result.saved+' in Downloads';
        }catch(e){status.textContent=e.message}finally{zip.disabled=false}
      };
    }catch(e){el.textContent=e.message}
  }
  document.addEventListener('click',e=>{
    const menu=studio.querySelector('[data-bounce-menu][open]');
    if(menu&&!menu.contains(e.target))menu.open=false;
  });
  document.addEventListener('keydown',e=>{
    if(e.target.closest('input,textarea,select,button,[contenteditable]')||document.querySelector('dialog[open],.modal-backdrop.open')||e.metaKey||e.ctrlKey||e.altKey)return;
    if(e.code==='Space'&&!deck.hidden){e.preventDefault();toggle()}
    if(e.key==='/'&&document.querySelector('#projectQuery')?.offsetWidth){e.preventDefault();document.querySelector('#projectQuery').focus()}
  });
  return {art,play,panel,post,notice};
})();
