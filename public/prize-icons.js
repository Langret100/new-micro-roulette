/* Prize pictures for the wheel slots and the win card.
   Hand-drawn flat SVG icons bundled with the app (no external images). A prize name is
   matched by keywords; anything unknown gets a gift box, so edited prize lists still look right. */
(() => {
  'use strict';
  const INK = '#3b2350';
  const S = `stroke="${INK}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"`;
  const ICONS = {
    keycap: `
      <path d="M13 18h38q3.5 0 4.3 3.4l3.8 26.6q.8 7-6.1 7H11q-6.9 0-6.1-7l3.8-26.6Q9.5 18 13 18z" fill="#c4323f" ${S}/>
      <path d="M8 46q24 5 48 0" fill="none" stroke="#8f1f2b" stroke-width="2" stroke-linecap="round" stroke-opacity=".6"/>
      <rect x="14" y="7" width="36" height="34" rx="8" fill="#f2616b" ${S}/>
      <path d="M19 12h18" stroke="#ffffff" stroke-opacity=".6" stroke-width="3" stroke-linecap="round"/>
      <path d="M32 15l8 13h-4.5l5 7H23.5l5-7H24z" fill="#2f9e5b" stroke="#1f6e3f" stroke-width="1.4" stroke-linejoin="round"/>
      <rect x="30" y="35" width="4" height="3" fill="#8a5a2b"/>
      <circle cx="32" cy="14.5" r="2.6" fill="#ffd34d" stroke="#c99a1c" stroke-width="1"/>`,
    squishy: `
      <path d="M32 11c15 0 26 12 26 25 0 13-11 19-26 19S6 49 6 36c0-13 11-25 26-25z" fill="#ffc3d7" ${S}/>
      <ellipse cx="21" cy="22" rx="7" ry="4.5" fill="#ffffff" fill-opacity=".75" transform="rotate(-25 21 22)"/>
      <circle cx="23" cy="35" r="3" fill="${INK}"/><circle cx="41" cy="35" r="3" fill="${INK}"/>
      <circle cx="24" cy="34" r="1" fill="#fff"/><circle cx="42" cy="34" r="1" fill="#fff"/>
      <path d="M28.5 41q3.5 3.5 7 0" fill="none" ${S}/>
      <ellipse cx="16.5" cy="42" rx="4" ry="2.6" fill="#ff8db0" fill-opacity=".8"/>
      <ellipse cx="47.5" cy="42" rx="4" ry="2.6" fill="#ff8db0" fill-opacity=".8"/>
      <path d="M40 5l1.6 3.4L45 10l-3.4 1.6L40 15l-1.6-3.4L35 10l3.4-1.6z" fill="#ffe27a" stroke="#d8a92a" stroke-width="1" stroke-linejoin="round"/>`,
    notebook: `
      <rect x="18" y="9" width="36" height="48" rx="4" fill="#ffffff" ${S}/>
      <rect x="12" y="6" width="36" height="48" rx="4" fill="#5cc4ef" ${S}/>
      <rect x="20" y="15" width="22" height="13" rx="2.5" fill="#ffffff" stroke="${INK}" stroke-width="1.8"/>
      <path d="M24 20h14M24 24h9" stroke="#8fb6c9" stroke-width="2" stroke-linecap="round"/>
      <circle cx="35" cy="41" r="6" fill="#ffd34d" stroke="${INK}" stroke-width="1.8"/>
      <circle cx="33" cy="40" r=".9" fill="${INK}"/><circle cx="37" cy="40" r=".9" fill="${INK}"/>
      <path d="M33.3 43q1.7 1.4 3.4 0" fill="none" stroke="${INK}" stroke-width="1.2" stroke-linecap="round"/>
      <g fill="none" stroke="${INK}" stroke-width="2"><path d="M8 13h8M8 21h8M8 29h8M8 37h8M8 45h8"/></g>`,
    snack: `
      <path d="M15 14h34l-1.5 6q4 15 0 30l1.5 6H15l1.5-6q-4-15 0-30z" fill="#ff9b3f" ${S}/>
      <path d="M15 14l3-4 3 4 3-4 3 4 3-4 3 4 3-4 3 4 3-4 3 4 3-4 3 4M15 56l3 4 3-4 3 4 3-4 3 4 3-4 3 4 3-4 3 4 3-4 3 4 3-4" fill="none" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/>
      <path d="M20 20q-2 14 0 30" stroke="#ffffff" stroke-opacity=".5" stroke-width="3" fill="none" stroke-linecap="round"/>
      <circle cx="33" cy="35" r="11" fill="#fff0b8" stroke="${INK}" stroke-width="2"/>
      <path d="M26 37q7-12 14-2q-7 8-14 2z" fill="#f5b53a" stroke="#c9861b" stroke-width="1.3" stroke-linejoin="round"/>
      <circle cx="31" cy="35" r=".9" fill="#c9861b"/><circle cx="35" cy="33.5" r=".9" fill="#c9861b"/>`,
    hotpack: `
      <rect x="7" y="17" width="30" height="40" rx="6" fill="#ffd8cc" ${S} transform="rotate(-9 22 37)"/>
      <rect x="25" y="9" width="32" height="44" rx="6" fill="#ffffff" ${S}/>
      <rect x="25" y="16" width="32" height="7" fill="#ff7a59" stroke="${INK}" stroke-width="2"/>
      <path d="M41 27c5 6 7 9 7 13a7 7 0 0 1-14 0c0-4 3-7 7-13z" fill="#ff6b4a" stroke="#c9432a" stroke-width="1.4" stroke-linejoin="round"/>
      <path d="M41 35c2.4 2.8 3.2 4 3.2 5.4a3.2 3.2 0 0 1-6.4 0c0-1.4 1-2.6 3.2-5.4z" fill="#ffd23f"/>
      <path d="M14 10q-2 3 0 6t0 6M21 8q-2 3 0 6t0 6" fill="none" stroke="#ff8a65" stroke-width="2.2" stroke-linecap="round"/>`,
    again: `
      <circle cx="32" cy="32" r="24" fill="#d9fbef" ${S}/>
      <path d="M44.5 24A14 14 0 1 0 46 36" fill="none" stroke="#1fa37b" stroke-width="5" stroke-linecap="round"/>
      <path d="M38.5 16.5l9.5 1.5-2 9.5z" fill="#1fa37b" stroke="#1fa37b" stroke-width="2" stroke-linejoin="round"/>
      <text x="32" y="37.5" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="900" font-size="14" fill="${INK}">+1</text>`,
    candy: `
      <path d="M17 32L6 22v20zM47 32l11-10v20z" fill="#ffa8c5" ${S}/>
      <circle cx="32" cy="32" r="15" fill="#ff6f91" ${S}/>
      <path d="M22 23q10 4 6 22M33 18q8 8 2 27M42 23q-6 9-3 20" fill="none" stroke="#ffffff" stroke-opacity=".8" stroke-width="3" stroke-linecap="round"/>`,
    drink: `
      <path d="M38 6l-4 14" stroke="${INK}" stroke-width="3" stroke-linecap="round"/>
      <path d="M17 20h30l-4 34q-.4 3-3.4 3H24.4q-3 0-3.4-3z" fill="#ffffff" ${S}/>
      <path d="M18.6 31h26.8l-2.6 23q-.3 2-2.3 2H23.5q-2 0-2.3-2z" fill="#8fd3ff"/>
      <rect x="14" y="16" width="36" height="6" rx="3" fill="#ff8fb1" ${S}/>
      <circle cx="28" cy="40" r="2.4" fill="#fff" fill-opacity=".85"/><circle cx="36" cy="46" r="1.8" fill="#fff" fill-opacity=".85"/>`,
    ticket: `
      <path d="M8 18h48v9a5 5 0 0 0 0 10v9H8v-9a5 5 0 0 0 0-10z" fill="#ffd34d" ${S} transform="rotate(-8 32 32)"/>
      <path d="M42 19.5l3.6 25" stroke="${INK}" stroke-width="2" stroke-dasharray="3 3" transform="rotate(-8 32 32)"/>
      <path d="M26 25l2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8z" fill="#ff7a59" stroke="#c9432a" stroke-width="1.2" stroke-linejoin="round"/>`,
    pencil: `
      <path d="M14 50l4-12L44 12l8 8-26 26z" fill="#ffd34d" ${S}/>
      <path d="M44 12l8 8 3-3q2-2 0-4l-4-4q-2-2-4 0z" fill="#ff8fb1" ${S}/>
      <path d="M18 38l8 8-12 4z" fill="#f7deb0" ${S}/>
      <path d="M14 50l2-6 4 4z" fill="${INK}"/>`,
    star: `
      <path d="M32 7l7.6 15.4 17 2.5-12.3 12 2.9 16.9L32 45.8l-15.2 8 2.9-16.9-12.3-12 17-2.5z" fill="#ffd34d" ${S}/>
      <circle cx="26" cy="31" r="1.8" fill="${INK}"/><circle cx="38" cy="31" r="1.8" fill="${INK}"/>
      <path d="M28.5 36q3.5 3 7 0" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round"/>`,
    gift: `
      <rect x="10" y="28" width="44" height="27" rx="3" fill="#9b7bff" ${S}/>
      <rect x="7" y="19" width="50" height="11" rx="3" fill="#b9a2ff" ${S}/>
      <path d="M29 19h6v36h-6z" fill="#ffd34d" stroke="${INK}" stroke-width="2"/>
      <path d="M32 19c-4-9-15-10-14-3 .6 3.8 7 3.8 14 3zM32 19c4-9 15-10 14-3-.6 3.8-7 3.8-14 3z" fill="#ffd34d" ${S}/>`
  };
  // Order matters: the first rule whose words appear in the name wins.
  const RULES = [
    ['again', /한\s*번\s*더|다시\s*한|재도전|꽝/],
    ['keycap', /키캡|키보드|keycap/i],
    ['squishy', /말랑|스퀴시|슬라임|모찌|찹쌀/],
    ['notebook', /연습장|노트|공책|수첩|다이어리|메모/],
    ['hotpack', /핫팩|손난로|보온/],
    ['candy', /사탕|캔디|젤리|막대/],
    ['snack', /과자|스낵|쿠키|초코|칩|간식|빼빼|비스킷/],
    ['drink', /음료|주스|커피|우유|라떼|차$|에이드/],
    ['ticket', /쿠폰|상품권|이용권|교환권|티켓|기프티/],
    ['pencil', /연필|볼펜|펜|필기|색연필|지우개|문구/],
    ['star', /스티커|별|배지|뱃지/]
  ];
  function keyFor(name) {
    const text = String(name || '');
    for (const [key, re] of RULES) if (re.test(text)) return key;
    return 'gift';
  }
  function svgFor(key) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="256" height="256">${ICONS[key] || ICONS.gift}</svg>`;
  }
  function urlFor(name) {
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgFor(keyFor(name)));
  }
  const images = new Map();
  // Returns a loaded Image for the canvas, or null while it is still loading.
  function image(name, onReady) {
    const key = keyFor(name);
    let entry = images.get(key);
    if (!entry) {
      entry = { img: null, ready: false, waiters: [] };
      images.set(key, entry);
      if (typeof Image === 'function') {
        const img = new Image();
        entry.img = img;
        img.onload = () => { entry.ready = img.naturalWidth > 0; const w = entry.waiters.splice(0); w.forEach(f => { try { f(); } catch (_) {} }); };
        img.onerror = () => { entry.waiters.length = 0; };
        img.src = urlFor(name);
      }
    }
    if (entry.ready) return entry.img;
    if (onReady && !entry.waiters.includes(onReady)) entry.waiters.push(onReady);
    return null;
  }
  const api = { keyFor, svgFor, urlFor, image, keys: Object.keys(ICONS) };
  if (typeof window !== 'undefined') window.PrizeIcons = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
