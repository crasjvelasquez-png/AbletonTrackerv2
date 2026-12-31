/* Release artwork shared by the Projects board and the project page.
   A project without uploaded art gets a gradient picked from its key, so it always looks the same. */
window.CoverArt = (() => {
  'use strict';

  const GRADIENTS = [
    ['#83d6ea', '#5a1fd6'],
    ['#fff6c9', '#bdb585'],
    ['#ffe03a', '#ff2a12'],
    ['#2fe59a', '#0b8f86'],
    ['#ffb7cf', '#c2255c'],
    ['#c7d2e0', '#3f4d63'],
    ['#ffc48a', '#7a3b1e'],
    ['#a5f0c5', '#2456c7'],
  ];

  const MAX_SIDE = 1000;
  const MAX_BASE64 = 900000;

  function gradient(key) {
    let hash = 0;
    for (const ch of String(key ?? '')) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    const [from, to] = GRADIENTS[hash % GRADIENTS.length];
    const x=15+(hash>>>4)%70, y=15+(hash>>>12)%70;
    return `repeating-radial-gradient(ellipse at ${x}% ${y}%,transparent 0 5%,#ffffff25 5.4%,transparent 6%),
      radial-gradient(circle at ${100-x}% ${y}%,${from},transparent 60%),
      linear-gradient(${hash%360}deg,${to},${from} 48%,${to} 75%,#141523)`;
  }

  function url(key, info) {
    return info?.cover ? `/api/cover?key=${encodeURIComponent(key)}&v=${encodeURIComponent(info.cover)}` : '';
  }

  /* Inner markup for a square cover. Every value placed in it is URL-encoded or from the list above. */
  function html(key, info) {
    const src = url(key, info);
    return `<span class="cover-art" style="background:${gradient(key)}" aria-hidden="true">${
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

  return { html, url, fromFile };
})();
