// Homepage examples, used as badly as a person can (CFul, 2026-12-22: "I tried to break this feature"): exact
// sequences that once broke it, then about 40 seconds of fast random opening, closing, arrows and looks. After each
// burst: what's open is whole (backdrop, words, the right page), what's closed is gone. SEED=n replays a run.
// node drive.js homepage-abuse.js <../../homepage-v2/index.html as a file URL> <outDir> [w] [h] [port]
module.exports = async (t) => {
  const P = [], expect = (n, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + n + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) P.push(n); };
  let seed = +process.env.SEED || (Date.now() % 100000) + 1; t.log('seed', seed);
  const R = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = (a) => a[Math.floor(R() * a.length)];
  const L = ['cinematic', 'editorial', 'highlight', 'portrait', 'prospect'];
  const W = await t.ev('return innerWidth'), H = await t.ev('return innerHeight'), phone = W <= 640;
  await t.ev(`document.documentElement.style.scrollBehavior='auto'; document.${phone ? "querySelector('.exp-row').scrollIntoView({block:'center'})" : "getElementById('styles').scrollIntoView({block:'start'})"}; return 1`); await t.sleep(phone ? 900 : 2600);
  const cardSel = phone ? '.exp-card' : '#carousel .card', isOpen = phone ? '.ex-full.is-in' : '#modal.is-open', row = phone ? '.ex-full .look-row' : '#modalLooks';
  const click = (sel) => t.ev(`const b=document.querySelector(${JSON.stringify(sel)}); b&&b.click(); return 1`);
  const acts = {
    open: () => t.ev(`if(document.querySelector('${isOpen}')) return; const c=[...document.querySelectorAll('${cardSel}')].filter(c=>{const r=c.getBoundingClientRect();return r.left<innerWidth-20&&r.right>20}), e=c[Math.floor(${R()}*c.length)]; if(!e) return; e.focus({preventScroll:true}); ${phone ? 'e.click()' : "e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))"}; return 1`),
    esc: () => t.key('Escape'), next: () => t.key('ArrowRight'), prev: () => t.key('ArrowLeft'),
    x: () => click(phone ? '.ex-full [data-close]' : '#modalClose'), scrim: () => click(phone ? '.ex-about' : '#modalScrim'),
    look: () => click(`${row} [data-look="${pick(L)}"]`),
  };
  // Which page the frame really shows (opened from a file, a page can't look inside its frame; the browser can say).
  const shown = async () => { const r = await t.send('Page.getFrameTree'); return (r.result.frameTree.childFrames || []).map((c) => c.frame.url).filter((u) => /site\.html/.test(u)).pop() || ''; };
  // Whole now, or within a few seconds: a busy computer can be slow, but nothing may ever stay broken.
  const whole = async () => { let s; for (let i = 0; i < 16; i++) { s = await check(); if (!s.bad.length) break; await t.sleep(400); } return s; };
  const check = async () => { const url = await shown(); return t.ev(`const url=${JSON.stringify(url)}, bad=[], open=!!document.querySelector('${isOpen}'), g=(e)=>getComputedStyle(e), k=(x)=>x.toLowerCase().replace(/[^a-z]/g,'');
    const check=(sels)=>sels.forEach(s=>{const c=g(document.querySelector(s)); if(c.visibility!=='visible'||c.display==='none') bad.push(s+' hidden'); if(+c.opacity<.98) bad.push(s+' faded '+c.opacity);});
    const f=document.querySelector('${phone ? '.ex-full iframe' : '#mFrame'}'), q=new URLSearchParams(url.split('?')[1]||''), page=q.get('ex')||'';
    const gone=[...document.querySelectorAll('${phone ? '.exp-card .ac' : '#carousel .card'}')].filter(c=>c.style.visibility==='hidden').length;
    if(open){
      check(${phone ? "['.ex-full','.ex-full iframe','.ex-full-cta','.ex-looks-label']" : "['#modalScrim','#modalInfo','#modalTitle','#modalLooks','#mShell','#mScreen','#modalClose']"});
      const who=${phone ? "f.title" : "document.getElementById('modalTitle').textContent"}; if(!page) bad.push('no page'); else if(!k(who).includes(k(page).slice(0,5))) bad.push('page of '+page+' under '+who);
      const look=q.get('look'); if(look&&!document.querySelector('${row} [data-look="'+look+'"]').matches('[aria-pressed=true]')) bad.push('the page is in '+look);
      const on=[...document.querySelectorAll('${row} [aria-pressed=true]')].map(b=>b.textContent).join(), st=document.querySelector('${phone ? '.ex-full-cta a' : '#modalStart'}').textContent; if(st!=='Start with '+on) bad.push(st+' vs '+on);
      if(gone!==1) bad.push(gone+' cards out of the row');
      if(${phone}&&!document.querySelector('.ex-fly').hidden) bad.push('the flying copy stayed');
    } else {
      if(gone) bad.push('a card is missing'); if(document.body.style.overflow) bad.push('page locked'); if([...document.body.children].some(n=>n.inert)||document.querySelector('main').inert) bad.push('page out of reach');
      let over=0; for(let y=10;y<innerHeight;y+=50) for(let x=10;x<innerWidth;x+=50){ const e=document.elementFromPoint(x,y); if(e&&e.closest('#modal,.ex-full,.ex-fly')) over++; } if(over) bad.push('something unseen covers the page');
    }
    return {open,bad}`); };
  const shut = async () => { for (let i = 0; i < 3 && await t.ev(`return !!document.querySelector('${isOpen}')`); i++) { await acts.x(); await t.sleep(1000); } };
  // Once broken, exactly.
  if (!phone) {
    for (const gap of [0, 60, 130, 200]) {
      await acts.open(); await t.sleep(1500); await acts.next(); await t.sleep(gap); await acts.look(); await t.sleep(2200);
      const s = await whole(); expect(`→ then a look ${gap}ms later: whole`, s.open && !s.bad.length, s); await shut();
    }
    // Resized while the first card is still flying in: its page must still load.
    await acts.open(); await t.sleep(200);
    await t.send('Emulation.setDeviceMetricsOverride', { width: W - 40, height: H, deviceScaleFactor: 1, mobile: W < 800 }); await t.sleep(1800);
    const r = await whole(); expect('resized while an example opens: its page still loads', r.open && !r.bad.length, r); await shut();
    await t.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: W < 800 }); await t.sleep(500);
    await acts.open(); await t.sleep(1500); await acts.next(); await t.sleep(60);
    await t.send('Emulation.setDeviceMetricsOverride', { width: W - 40, height: H, deviceScaleFactor: 1, mobile: W < 800 }); await t.sleep(2200);
    const s = await whole(); expect('→ while the window is resized: whole', s.open && !s.bad.length, s); await shut();
    await t.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: W < 800 }); await t.sleep(500);
  }
  // Anything, fast.
  const bag = phone ? ['open', 'open', 'open', 'esc', 'x', 'scrim', 'look', 'look', 'look'] : ['open', 'open', 'open', 'esc', 'x', 'scrim', 'next', 'next', 'prev', 'look', 'look', 'look'];
  let n = 0, opens = 0; const wrong = [], end = Date.now() + 40000;
  while (Date.now() < end && wrong.length < 3) {
    const did = [];
    for (let i = 0, k = 5 + Math.floor(R() * 9); i < k; i++) { const a = pick(bag); did.push(a); await acts[a](); await t.sleep(pick([0, 20, 60, 140, 300, 650])); }
    if (R() < 0.7) { did.push('open'); await acts.open(); }
    await t.sleep(2400);
    const s = await whole(); n++; if (s.open) opens++;
    if (s.bad.length) { wrong.push([s.bad.join('; '), did.join(' ')]); await t.shot(`abuse-${W}-${wrong.length}`); await shut(); }
  }
  expect(`${n} fast random bursts (${opens} left it open): always whole or gone`, !wrong.length && n > 3, wrong);
  t.log('PROBLEMS ' + (P.length ? P.join(' | ') : 'none'));
};
