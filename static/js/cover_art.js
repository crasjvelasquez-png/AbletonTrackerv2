/* Release artwork shared by the Projects board and the project page.
   A project without uploaded art gets a sleeve picked from its key, so it always looks the same. */
window.CoverArt = (() => {
  'use strict';

  const MAX_SIDE = 1000;
  const MAX_BASE64 = 900000;

  const palettes = [
    ['#78efc3','#259c7e'], ['#fce7b8','#ee80ae'], ['#96eafa','#6145de'],
    ['#b4abc9','#e2dbf0'], ['#fff0c5','#cabb97'], ['#ffbad9','#df66de'],
    ['#aabdfd','#605aca'], ['#ffd3ad','#f67e92'], ['#86e3e1','#60a5ef'],
    ['#dec4ff','#ee9abc'], ['#e1f3b2','#79b1a0'], ['#ecbca0','#ad86be']
  ];
  function colors(key) {
    let hash = 0;
    for (const ch of String(key)) hash = (Math.imul(hash,31)+ch.codePointAt(0)) >>> 0;
    // Spread similar set names across the palette, keeping the choice stable across shelves.
    const hue = (Math.imul(hash,0x9e3779b1) >>> 0) / 2**32;
    const [a,b] = palettes[Math.floor(hue * palettes.length)];
    // Slight per-channel variation differentiates projects sharing a palette.
    const tint=(color,bits)=>'#'+[1,3,5].map((offset,i)=>{
      const channel=parseInt(color.slice(offset,offset+2),16);
      const shift=((bits >>> (i*4)) & 15)-8;
      return Math.max(0,Math.min(255,channel+shift)).toString(16).padStart(2,'0');
    }).join('');
    return [tint(a,hash),tint(b,hash>>>12),120 + (hash >>> 8) % 100];
  }
  const gradient = ([a,b,angle]) => `linear-gradient(${angle}deg,${a},${b})`;
  // Store a chosen gradient through the same project artwork API as an upload.
  function swatch([a,b,angle]) {
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=MAX_SIDE;
    const ctx=canvas.getContext('2d'), r=angle*Math.PI/180;
    const x=Math.sin(r),y=-Math.cos(r), mid=MAX_SIDE/2, span=mid*(Math.abs(x)+Math.abs(y));
    const g=ctx.createLinearGradient(mid-x*span,mid-y*span,mid+x*span,mid+y*span);
    g.addColorStop(0,a);g.addColorStop(1,b);
    ctx.fillStyle=g;ctx.fillRect(0,0,MAX_SIDE,MAX_SIDE);
    return canvas.toDataURL('image/jpeg',.94).split(',')[1];
  }

  function url(key, info) {
    return info?.cover ? `/api/cover?key=${encodeURIComponent(key)}&v=${encodeURIComponent(info.cover)}` : '';
  }

  /* Inner markup for a square cover. Every value placed in it is URL-encoded or from the list above. */
  function html(key, info) {
    const src = url(key, info);
    return `<span class="cover-art" style="background:${src ? 'var(--surface)' : gradient(colors(key))}" aria-hidden="true">${
      src ? `<img src="${src.replace(/&/g, '&amp;').replace(/'/g, '&#39;')}" alt="" draggable="false">` : ''
    }</span>`;
  }

  /* Read an image file, crop it to a centred square and return base64 JPEG small enough to save. */
  async function fromFile(file) {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = objectUrl;
      try {
        await img.decode();
      } catch {
        throw new Error('That file is not an image Tracker can read.');
      }
      const crop = Math.min(img.naturalWidth, img.naturalHeight);
      if (!crop) throw new Error('That file is not an image Tracker can read.');
      const side = Math.min(crop, MAX_SIDE);
      const canvas = document.createElement('canvas');
      canvas.width = side;
      canvas.height = side;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, side, side);
      ctx.drawImage(img, (img.naturalWidth - crop) / 2, (img.naturalHeight - crop) / 2, crop, crop, 0, 0, side, side);
      for (const quality of [0.88, 0.75, 0.6, 0.4]) {
        const data = canvas.toDataURL('image/jpeg', quality).split(',')[1] || '';
        if (data && data.length <= MAX_BASE64) return data;
      }
      throw new Error('That image is too detailed to save. Try a smaller one.');
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  return { html, url, fromFile, colors, gradient, swatch, palettes };
})();
