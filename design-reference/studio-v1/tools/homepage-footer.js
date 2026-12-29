// The homepage footer (v1.16, Astra's "Refined, final"): every link works and is easy to hit, the typed link name goes along
// to the Studio, the logo catches the light once, and the bar above matches the black it stands on. On homepage-v2/index.html.
module.exports = async (t) => {
  const out = [], expect = (what, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + what + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) out.push(what); };
  const W = await t.ev('return innerWidth'), url = await t.ev('return document.URL');
  const Z = `const Z=ms=>new Promise(r=>setTimeout(r,ms)),e=document.querySelector('footer.end'),lit=e.querySelector('.end-emblem');`;
  const end = `scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'});`;
  // — The light —
  const light = await t.ev(`${Z} let n=0;lit.addEventListener('animationstart',()=>n++);const before=lit.classList.contains('end-lit');${end}await Z(1400);const once=n;scrollTo({top:0,behavior:'instant'});await Z(300);${end}await Z(900);
    return {before,once,again:n,left:lit.classList.contains('end-lit'),ray:getComputedStyle(e.querySelector('.end-ray')).visibility}`);
  expect('the logo catches the light once, when it’s reached, and never again', !light.before && light.once === 1 && light.again === 1 && !light.left && light.ray === 'hidden', light);

  // — The links —
  const links = await t.ev(`${Z} ${end}await Z(300);const a=[...e.querySelectorAll('a')];return a.map(x=>{const r=x.getBoundingClientRect(),h=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2),href=x.getAttribute('href');return {name:(x.getAttribute('aria-label')||x.textContent).trim(),href,w:r.width,h:r.height,hit:!!h&&x.contains(h),x:Math.round(r.x),y:Math.round(r.y+r.height/2),there:href[0]!=='#'||href==='#top'||!!(document.getElementById(href.slice(1))||{getClientRects:()=>[]}).getClientRects().length,safe:!/^http/.test(href)||(x.target==='_blank'&&/noopener/.test(x.rel))}})`);
  expect('13 links, each named, at least 44 by 44, and nothing on top of them', links.length === 13 && links.every((l) => l.name && l.w >= 44 && l.h >= 43.9 && l.hit), links.filter((l) => !(l.name && l.w >= 44 && l.h >= 43.9 && l.hit)));
  expect('every link to a part of this page leads to something that shows at this size', links.every((l) => l.there), links.filter((l) => !l.there));
  expect('links that leave the site are safe', links.every((l) => l.safe), links.filter((l) => !l.safe));
  const gap = links.every((a, i) => links.every((b, j) => i >= j || a.x + a.w <= b.x + 0.5 || b.x + b.w <= a.x + 0.5 || Math.abs(a.y - b.y) >= 43.5));
  expect('no two links share a spot', gap, links.map((l) => [l.name, l.x, l.y, l.w, l.h]));
  const fit = await t.ev(`${Z} return {over:document.documentElement.scrollWidth-document.documentElement.clientWidth,h:e.offsetHeight,type:Math.min(...[...e.querySelectorAll('a,span')].filter(x=>x.getClientRects().length&&x.textContent.trim()).map(x=>parseFloat(getComputedStyle(x).fontSize)))}`);
  expect('nothing runs off the side; it stays short; no text under 12px', fit.over <= 0 && fit.h < 380 && fit.type >= 12, fit);
  // Tab goes through them in the order they're read: down the page, and along each row.
  await t.ev(`document.querySelector('#claimForm button').focus({preventScroll:true});return 1`);
  const order = [], rings = [];
  for (let i = 0; i < 13; i++) { await t.key('Tab'); const f = await t.ev(`const a=document.activeElement,r=a.getBoundingClientRect(),c=getComputedStyle(a);return {n:(a.getAttribute('aria-label')||a.textContent).trim(),inside:!!a.closest('footer.end'),ring:c.outlineStyle!=='none'&&parseFloat(c.outlineWidth)>=2}`); order.push(f.n); rings.push(f.inside && f.ring); }
  const social = order.indexOf('Athlesite on Instagram');
  expect('Tab reaches all 13 with a clear ring, in the order they’re read', rings.every(Boolean) && new Set(order).size === 13 && (W - 15 <= 690 ? social === 1 : social === 8), order);

  // — The name goes along —
  const names = await t.ev(`${Z} const i=document.querySelector('#claimInput'),c=e.querySelector('.end-start'),r=[];for(const v of ['','Avery Jones','jordanbell','admin','ab','Avery Jones','']){i.value=v;i.dispatchEvent(new Event('input',{bubbles:true}));r.push(c.getAttribute('href').split('studio.html')[1])}return r`);
  expect('a good name goes along; an empty, taken, reserved or short one doesn’t, and a cleared one is forgotten', names.join('|') === '?start=1|?start=1&slug=avery-jones|?start=1|?start=1|?start=1|?start=1&slug=avery-jones|?start=1', names);
  const alt = await t.ev(`${Z} const i=document.querySelector('#claimInput');i.value='jordanbell';i.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#claimForm button').click();await Z(100);const b=document.querySelector('.claim-alt');if(!b)return 'no suggestion';b.click();await Z(50);return e.querySelector('.end-start').getAttribute('href').split('slug=')[1]`);
  expect('the suggested name goes along too', alt === 'jordanbell-2', alt);

  // — The bar over the black, wherever the page stops —
  const bars = [];
  for (const h of W > 700 ? [1000, 940, 900, 860, 800, 700] : [844, 700, 568]) {
    await t.send('Emulation.setDeviceMetricsOverride', { width: W, height: h, deviceScaleFactor: 1, mobile: W < 800 });
    await t.sleep(150);
    bars.push(await t.ev(`${Z} ${end}await Z(250);const top=document.querySelector('#claim').getBoundingClientRect().top,nav=document.querySelector('#nav');return [innerHeight,Math.round(top),nav.offsetHeight,nav.classList.contains('is-dark')]`));
  }
  expect('at the end of the page the bar is dark whenever black is behind it, and only then', bars.every(([, top, bar, dark]) => dark === (top <= bar)), bars);

  // — Reduced motion —
  await t.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await t.send('Page.navigate', { url }); await t.sleep(1800);
  const calm = await t.ev(`${Z} let n=0;lit.addEventListener('animationstart',()=>n++);${end}await Z(900);return [n,lit.classList.contains('end-lit'),lit.querySelector('.end-mark').naturalWidth>0]`);
  expect('with reduced motion the logo is simply there', calm[0] === 0 && !calm[1] && calm[2], calm);
  await t.send('Emulation.setEmulatedMedia', { features: [] });

  t.log(out.length ? 'PROBLEMS ' + out.join(' | ') : 'PROBLEMS none');
};
