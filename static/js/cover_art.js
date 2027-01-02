/* Stable project gradients shared across every view. */
window.CoverArt = (() => {
  'use strict';

  const palettes = [
    ['#78efc3','#259c7e'], ['#fce7b8','#ee80ae'], ['#96eafa','#6145de'],
    ['#b4abc9','#e2dbf0'], ['#fff0c5','#cabb97'], ['#ffbad9','#df66de'],
    ['#aabdfd','#605aca'], ['#ffd3ad','#f67e92'], ['#86e3e1','#60a5ef'],
    ['#dec4ff','#ee9abc'], ['#e1f3b2','#79b1a0'], ['#ecbca0','#ad86be']
  ];
  function hashKey(key) {
    let hash = 0;
    for (const ch of String(key)) hash = (Math.imul(hash,31)+ch.codePointAt(0)) >>> 0;
    return hash;
  }
  function colors(key, info) {
    const hash = hashKey(key);
    const angle = 120 + (hash >>> 8) % 100;
    const pair = info?.gradient;
    if (Array.isArray(pair) && pair.length === 2 && pair.every(c => /^#[0-9a-f]{6}$/i.test(c))) {
      return [...pair, angle];
    }
    // Spread similar set names across the palette, keeping the choice stable across shelves.
    const hue = (Math.imul(hash,0x9e3779b1) >>> 0) / 2**32;
    const [a,b] = palettes[Math.floor(hue * palettes.length)];
    // Slight per-channel variation differentiates projects sharing a palette.
    const tint=(color,bits)=>'#'+[1,3,5].map((offset,i)=>{
      const channel=parseInt(color.slice(offset,offset+2),16);
      const shift=((bits >>> (i*4)) & 15)-8;
      return Math.max(0,Math.min(255,channel+shift)).toString(16).padStart(2,'0');
    }).join('');
    return [tint(a,hash),tint(b,hash>>>12),angle];
  }
  const gradient = ([a,b,angle]) => `linear-gradient(${angle}deg,${a},${b})`;
  const tone = (key, info) => colors(key, info)[0];
  function html(key, info) {
    return `<span class="cover-art" style="background:${gradient(colors(key, info))}" aria-hidden="true"></span>`;
  }
  return { html, tone, colors, gradient, palettes };
})();
