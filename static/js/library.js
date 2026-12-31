// The deck lives outside the routed views, so navigation never interrupts a mix.
window.Library = (() => {
  const esc = s => escapeHtml(String(s)).replaceAll('"','&quot;');
  const deck = document.createElement('aside');
  deck.id='deck';
  deck.className='studio';
  deck.hidden=true;
  deck.innerHTML=`<audio></audio>
    <div class="transport"><button id="toggleMix" aria-label="Play or pause">▶</button>
    <div><b id="mixTitle"></b><select id="versions" aria-label="Mix version"></select></div>
    <div class="scrub"><canvas width="900" height="88"></canvas><div id="marks"></div>
    <input type="range" id="seekMix" min="0" max="1000" value="0" aria-label="Seek"></div>
    <output id="mixTime"></output><button id="closeMix" aria-label="Close player">×</button></div>
    <form><input id="cueText" placeholder="Note at playhead…" aria-label="Timed note" maxlength="500" required>
    <button id="cueSave">Add note</button><div id="cues"></div></form><small role="status"></small>`;
  document.body.append(deck);
  const $=s=>deck.querySelector(s), audio=$('audio'), versions=$('#versions'), seek=$('#seekMix');
  let mix, request=0, decoding;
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
      `<button type="button" data-jump="${t}">${clock(t)} · ${esc(text)}</button><button type="button" data-remove="${id}" aria-label="Remove note">×</button>`).join('');
    $('#marks').innerHTML=mix.cues.map(([,t,text])=>
      `<button type="button" data-jump="${t}" title="${esc(text)}" style="left:${100*t/(audio.duration||1)}%"></button>`).join('');
  }
  async function updateNote(data){
    const target=mix;
    try{
      target.cues=await post('cue',{id:target.id,...data});
      if(mix===target){notes();if(data.text)$('#cueText').value=''}
    }catch(e){notice(e.message)}
  }
  $('form').onsubmit=e=>{
    e.preventDefault();
    updateNote({position:audio.currentTime,text:$('#cueText').value});
  };
  deck.onclick=e=>{
    const {jump,remove}=e.target.dataset;
    if(jump)audio.currentTime=Number(jump);
    if(remove&&confirm('Remove this note?'))updateNote({remove});
  };
  seek.ondblclick=()=>$('#cueText').focus();
  seek.title='Seek, then double-click to write a note';
  seek.oninput=()=>{if(audio.duration)audio.currentTime=seek.value*audio.duration/1000};
  audio.ontimeupdate=progress;
  audio.onplay=()=>$('#toggleMix').textContent='Ⅱ';
  audio.onpause=()=>$('#toggleMix').textContent='▶';
  audio.onerror=()=>$('small').textContent='Unable to play this file. Check the drive or try another version.';
  const resume=()=>audio.play().catch(e=>{if(e.name==='NotAllowedError')$('small').textContent='Press play to start.'});
  const toggle=()=>audio.paused?resume():audio.pause();
  $('#toggleMix').onclick=toggle;
  $('#closeMix').onclick=()=>{
    preview=null;request++;audio.pause();audio.removeAttribute('src');audio.load();decoding?.abort();
    deck.hidden=true;document.body.style.removeProperty('--deck-height');
  };
  new ResizeObserver(()=>{if(!deck.hidden)document.body.style.setProperty('--deck-height',deck.offsetHeight+'px')}).observe(deck);
  async function waveform(url){
    decoding?.abort();
    const controller=decoding=new AbortController();
    const ctx=$('canvas').getContext('2d');
    ctx.clearRect(0,0,900,88);
    try {
      const res=await fetch(url,{signal:controller.signal});
      if(!res.ok||Number(res.headers.get('Content-Length'))>160000000){controller.abort();throw Error()}
      const buffer=await new OfflineAudioContext(1,1,12000).decodeAudioData(await res.arrayBuffer());
      if(controller!==decoding||deck.hidden)return;
      const samples=buffer.getChannelData(0);
      ctx.fillStyle='#8697b4';
      for(let x=0;x<900;x+=4){
        let peak=0;
        for(let i=Math.floor(x*samples.length/900);i<(x+4)*samples.length/900;i++)peak=Math.max(peak,Math.abs(samples[i]));
        const h=Math.max(1,Math.min(44,peak*44));
        ctx.fillRect(x,44-h,3,2*h);
      }
    }catch(e){if(controller===decoding&&e.name!=='AbortError')$('small').textContent='Waveform unavailable. Use the seek bar.'}
  }
  function start(data,index=0){
    deck.hidden=false;
    $('#mixTitle').textContent=data.title;
    versions.replaceChildren(...data.versions.map((v,i)=>new Option(v.name,i)));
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
    load(index,0,true);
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
      const folders=new Set();
      el.innerHTML=`<div class="line"><b class="grow">Bounces</b><button data-refresh>Refresh</button>
        ${data.ids.length?'<button data-zip>Save ZIP to Downloads</button>':''}</div>
        ${data.versions.map((v,i)=>{
          if(folders.has(v.folder))return '';
          folders.add(v.folder);
          return `<button class="bounce" data-mix="${i}">▶ Latest · ${esc(v.name)}</button>`;
        }).join('')||(data.offline.length?'':'<small>No bounce found. Export to the Live project folder or its Exports folder.</small>')}
        ${data.ids.length?`<details><summary>ZIP contents · ${data.versions.length} exports · ${data.stems.length} stems</summary>
        ${[...data.versions.map(v=>v.name),...data.stems].map(name=>`<p>${esc(name)}</p>`).join('')}</details>`:''}
        ${data.offline.length?`<details data-offline><summary>Offline · Last known files (${data.offline.length})</summary>
          ${data.offline.map(v=>`<p>${esc(v.name)} · ${new Date(v.modified).toLocaleDateString()}</p>
            ${v.cues.map(([time,text])=>`<small>${clock(time)} · ${esc(text)}</small><br>`).join('')}`).join('')}
          </details><p>Reconnect the drive for playback and ZIPs, then refresh.</p>`:''}
        <small>${esc(data.warnings.join(' · '))}</small>
        ${data.warnings.some(w=>w.endsWith('missing'))?'<p>Connect the drive or <a href="#settings-projects">pin the folder in Settings</a>, then refresh.</p>':''}
        <p role="status"></p>`;
      el.querySelector('[data-refresh]').onclick=()=>panel(el,key);
      el.querySelectorAll('[data-mix]').forEach(b=>b.onclick=()=>{request++;start(data,+b.dataset.mix)});
      const zip=el.querySelector('[data-zip]');
      if(zip)zip.onclick=async()=>{
        const status=el.querySelector('[role=status]');
        zip.disabled=true;status.textContent='Saving…';
        try{
          const result=await post('library',{key,action:'zip',ids:data.ids});
          status.textContent='Saved '+result.saved+' in Downloads';
        }catch(e){status.textContent=e.message}finally{zip.disabled=false}
      };
    }catch(e){el.textContent=e.message}
  }
  document.addEventListener('keydown',e=>{
    if(e.target.closest('input,textarea,select,button,[contenteditable]')||document.querySelector('dialog[open],.modal-backdrop.open')||e.metaKey||e.ctrlKey||e.altKey)return;
    if(e.code==='Space'&&!deck.hidden){e.preventDefault();toggle()}
    if(e.key==='/'&&document.querySelector('#projectQuery')?.offsetWidth){e.preventDefault();document.querySelector('#projectQuery').focus()}
  });
  return {art,play,panel,post,notice};
})();
