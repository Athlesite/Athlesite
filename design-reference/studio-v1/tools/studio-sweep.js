// Codex's bug sweep of 2026-12-22, every product finding replayed for real (two real tabs where it took two).
// node drive.js studio-sweep.js <studio.html as a file URL> <outDir> [w] [h] [port]. 1440x900 and 390x844.
// Must print PROBLEMS none.
module.exports = async (t) => {
  const P = [], expect = (n, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + n + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) P.push(n); };
  const base = await t.ev(`return location.href.split('?')[0]`), phone = (await t.ev('return innerWidth')) < 800;
  const S = 'Athlesite.studio.store';
  const go = async (q) => { await t.ev(`setTimeout(()=>location.href=${JSON.stringify(base)}+${JSON.stringify(q)},20); return 1`); await t.sleep(2600); };
  // A second real tab on the same storage.
  const tab = async (q) => {
    const r = await fetch(`http://127.0.0.1:${t.port}/json/new?${encodeURIComponent(base + q)}`, { method: 'PUT' }), info = await r.json();
    const ws = new WebSocket(info.webSocketDebuggerUrl); await new Promise((k) => ws.addEventListener('open', k));
    let id = 0; const wait = new Map(); ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); } });
    const ev = async (x) => { const d = await new Promise((k) => { wait.set(++id, k); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: `(async()=>{${x}})()`, awaitPromise: true, returnByValue: true } })); }); if (d.result.exceptionDetails) throw new Error('tab: ' + d.result.exceptionDetails.exception?.description); return d.result.result.value; };
    await t.sleep(2600);
    return { ev, close: async () => { ws.close(); await fetch(`http://127.0.0.1:${t.port}/json/close/${info.id}`); await t.sleep(400); } };
  };
  // File › Open a file, with an example as the file.
  const openFile = (slug, over = '') => `const p=structuredClone(Athlesite.normalizeProfile(Athlesite.EXAMPLES['${slug}'])); ${over}; const f=new File([JSON.stringify({athlesite:'page',version:1,profile:p})],'x.athlesite.json',{type:'application/json'}), d=new DataTransfer(); d.items.add(f); const i=document.getElementById('open-file'); i.files=d.files; i.dispatchEvent(new Event('change')); await new Promise(r=>setTimeout(r,900)); return 1`;
  const mine = (first, last = 'Stone') => t.ev(`localStorage.clear(); const p=Athlesite.createEmptyProfile(); Object.assign(p.data,{firstName:'${first}',lastName:'${last}',sport:'football',bio:'Mine.'}); localStorage.setItem('athlesite-studio-v1',JSON.stringify({version:1,rev:'r1',page:'page-${first}',profile:p})); return 1`);
  const savedName = () => t.ev(`return JSON.parse(localStorage.getItem('athlesite-studio-v1')).profile.data.firstName`);
  const name = () => t.ev(`return ${S}.get().data.firstName`);
  const undo = () => t.ev(`document.getElementById('undo').click(); return 1`), redo = () => t.ev(`document.getElementById('redo').click(); return 1`);
  const sheet = () => t.ev(`const d=document.querySelector('dialog.pub'); return {open:d.open,title:d.open?d.querySelector('#pub-title').textContent:'',text:d.open?d.innerText:'',slug:(d.querySelector('#pub-slug')||{}).value,live:Athlesite.studio.publishState.live(),bar:document.getElementById('publish-btn').textContent}`);
  const publish = () => t.ev(`document.getElementById('publish-btn').click(); return 1`);
  const type = (v) => t.ev(`const i=document.getElementById('pub-slug'); i.value='${v}'; i.dispatchEvent(new Event('input',{bubbles:true})); return 1`);
  const confirm = () => t.ev(`document.querySelector('.pub-go').click(); return 1`);

  // The other tab's save can take a moment on a busy computer (its timers slow down in the background).
  const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (!(await fn()) && Date.now() < end) await t.sleep(150); };

  // — #1 · what's published is what was reviewed —
  await go('?ex=jordan-bell'); await mine('Avery'); await go('');
  const b = await tab('');
  await publish(); await t.sleep(500); await type('jordan-17'); await t.sleep(150);
  expect('#1 the review starts on Avery', /Avery/.test((await sheet()).text), (await sheet()).text.slice(0, 200));
  await b.ev(`${S}.commit((p)=>{p.data.bio='Changed over there, with rather more words.'},{kind:'content'}); return 1`); await until(async () => /7 words/.test((await sheet()).text));
  let s = await sheet();
  expect('#1 the same page changed in another tab: the review is redrawn, says so, and keeps the link typed', s.open && /changed in another tab/.test(s.text) && /7 words/.test(s.text) && s.slug === 'jordan-17' && !s.live, s);
  await b.ev(openFile('imani-wallace')); await until(async () => (await name()) === 'Imani'); await t.sleep(200);
  s = await sheet();
  expect('#1 another athlete opened in another tab: the sheet closes and nothing is published', !s.open && !s.live && (await name()) === 'Imani', s);
  await publish(); await t.sleep(400); s = await sheet();
  expect('#1 Publish again reviews the new athlete, without the last one’s link', /Imani/.test(s.text) && s.slug !== 'jordan-17', s);
  await t.ev(`document.querySelector('.pub-cancel').click(); return 1`); await b.close();
  await publish(); await t.sleep(300); await type('typed-for-imani'); await t.ev(`document.querySelector('.pub-cancel').click(); return 1`);
  await t.ev(openFile('jordan-bell', `p.data.slug='jordans-own'`)); await publish(); await t.sleep(400); s = await sheet();
  expect('#1 one tab: Not yet, open another file, Publish: the file’s own link', s.slug === 'jordans-own', s.slug);
  await t.ev(`document.querySelector('.pub-cancel').click(); return 1`);

  // — #7 · the link isn't an undo step —
  await t.ev(`${S}.commit((p)=>{p.data.bio='One more thing.'},{kind:'content'}); return 1`); await t.sleep(200);
  await publish(); await t.sleep(300); await type('jordan-77'); await confirm(); await t.sleep(900);
  await t.ev(`document.querySelector('.pub-done').click(); return 1`); await undo(); await t.sleep(300);
  expect('#7 Undo after publishing undoes the last edit, not the link', await t.ev(`const d=${S}.get().data; return d.slug==='jordan-77' && d.bio!=='One more thing.'`), await t.ev(`const d=${S}.get().data; return [d.slug,d.bio.slice(0,30)]`));
  await publish(); await t.sleep(300); await confirm(); await t.sleep(900); await t.ev(`document.querySelector('.pub-done').click(); return 1`);
  expect('#7 …and publishing that leaves the saved and live links the same', await t.ev(`return ${S}.get().data.slug===Athlesite.studio.publishState.live() && !Athlesite.studio.publishState.pending()`), await sheet());

  // — #2 · opening a file never costs the athlete their draft —
  await mine('Blake'); await go('?start=1');
  await t.ev(`document.querySelector('.fr-open').click(); return 1`); await t.sleep(100); await t.ev(openFile('imani-wallace')); await t.sleep(900);
  expect('#2 through setup: the file opens, and Undo is there', (await name()) === 'Imani' && await t.ev(`return ${S}.canUndo() && !document.querySelector('.fr.is-in')`), await name());
  await undo(); await t.sleep(900); expect('#2 …Undo brings their own page back, saved', (await name()) === 'Blake' && (await savedName()) === 'Blake', [await name(), await savedName()]);
  await mine('Casey'); await go('?ex=maya-rodriguez'); await t.ev(openFile('jordan-bell')); await t.sleep(700);
  expect('#2 through an example: the file becomes the own draft', (await savedName()) === 'Jordan', await savedName());
  await undo(); await t.sleep(900); expect('#2 …Undo brings back their own page, not the example', (await name()) === 'Casey' && (await savedName()) === 'Casey', [await name(), await savedName()]);
  await go(''); expect('#2 …and it’s there after a reload', (await name()) === 'Casey', await name());
  await t.ev(`localStorage.clear(); return 1`); await go('?ex=maya-rodriguez'); await t.ev(openFile('jordan-bell')); await t.sleep(600);
  expect('#2 with no draft of their own, there’s nothing to undo to (never the example)', !(await t.ev(`return ${S}.canUndo()`)) && (await savedName()) === 'Jordan', await savedName());

  // — #3 · another tab never deletes a photo this one can still bring back —
  await mine('Drew'); await go('');
  const ref = await t.ev(`const c=document.createElement('canvas');c.width=900;c.height=1200;const g=c.getContext('2d');g.fillStyle='#246';g.fillRect(0,0,900,1200);const blob=await new Promise(r=>c.toBlob(r,'image/png')); const a=await Athlesite.studio.photos.add(new File([blob],'p.png',{type:'image/png'})); ${S}.commit((p)=>{p.data.heroPhotoUrl=a.ref},{kind:'content'}); return a.ref`); await t.sleep(700);
  await t.ev(`${S}.commit((p)=>{p.data.heroPhotoUrl=''},{kind:'content'}); return 1`); await t.sleep(700);
  const c = await tab('?ex=jordan-bell'); await t.sleep(600);
  const stored = () => t.ev(`return !!(await Athlesite.studio.photos.blobOf(${JSON.stringify(ref)}))`);
  expect('#3 another tab opening leaves the photo in the store', await stored(), false);
  await c.close(); await undo(); await t.sleep(900); await go(''); await t.sleep(500);
  expect('#3 …so after Undo and a reload it’s still there', (await stored()) && await t.ev(`return ${S}.get().data.heroPhotoUrl===${JSON.stringify(ref)}`), await stored());
  await t.ev(`${S}.commit((p)=>{p.data.heroPhotoUrl=''},{kind:'content'}); return 1`); await t.sleep(800); await go(''); await t.sleep(700); if (await stored()) { await go(''); await t.sleep(700); }
  expect('#3 with no other tab open, a photo no page uses is still cleared away', !(await stored()), await stored());

  // — #6 · a number never follows the athlete into a sport without one —
  await t.ev(`localStorage.clear(); return 1`); await go('?start=1&account=0');
  const press = (sel) => t.ev(`const b=document.querySelector(${JSON.stringify(sel)}); if(!b) return false; b.click(); return true`);
  await press('.fr-choice[data-v=college]'); await t.sleep(350);
  // — #9 · the chosen answers are said, not only shown —
  expect('#9 the chosen level says it’s chosen', await t.ev(`return [...document.querySelectorAll('.fr-choice')].every(x=>x.getAttribute('aria-pressed')===String(x.dataset.v==='college'))`), await t.ev(`return [...document.querySelectorAll('.fr-choice')].map(x=>x.getAttribute('aria-pressed'))`));
  await press('.fr-years [data-y=Junior]'); await t.sleep(600); await press('.fr-back'); await t.sleep(600);
  expect('#9 …and the year, after going Back', await t.ev(`return document.querySelector('.fr-years [data-y=Junior]').getAttribute('aria-pressed')==='true' && document.querySelector('.fr-years [data-y=Senior]').getAttribute('aria-pressed')==='false'`), null);
  await press('.fr-years [data-y=Junior]'); await t.sleep(600);
  await t.ev(`const f=document.querySelector('.fr-form'); f.first.value='Kai'; f.dispatchEvent(new Event('input',{bubbles:true})); f.requestSubmit(); return 1`); await t.sleep(600);
  await press('.fr-sports [data-v=football]'); await t.sleep(600);
  await t.ev(`const f=document.querySelector('.fr-form'); f.num.value='48'; f.num.dispatchEvent(new Event('input',{bubbles:true})); return 1`);
  await press('.fr-back'); await t.sleep(600);
  expect('#9 …and the sport', await t.ev(`return document.querySelector('.fr-sports [data-v=football]').getAttribute('aria-pressed')==='true' && document.querySelectorAll('.fr-sports [aria-pressed=true]').length===1`), null);
  await press('.fr-sports [data-v=swimming]'); await t.sleep(600);
  await t.ev(`document.querySelector('.fr-form').requestSubmit(); return 1`); await t.sleep(600); await press('.fr-stage .fr-skip'); await t.sleep(1800);
  expect('#6 football, 48, then swimming: no number is saved', await t.ev(`const d=${S}.get().data; return d.sport==='swimming' && d.jerseyNumber===''`), await t.ev(`const d=${S}.get().data; return [d.sport,d.jerseyNumber]`));
  expect('#6 switching sport in the Studio hides an old number, and switching back keeps it', await t.ev(`const p=structuredClone(Athlesite.normalizeProfile(Athlesite.EXAMPLES['jordan-bell'])); const has=()=>/No\\. 14|>14</.test(Athlesite.renderSite(p,{intro:'never'})); const a=has(); p.data.sport='swimming'; const b=has(); p.data.sport='football'; return a && !b && has()`), null);

  // — #4 · every letter of a very long name is on the screen —
  await go('?ex=jordan-bell');
  const fit = await t.ev(`const out=[]; const f=document.createElement('iframe'); f.style.cssText='position:fixed;left:0;top:0;border:0;z-index:999;background:#fff'; document.body.append(f);
    for(const [w,h] of [[320,640],[390,844],[1280,720]]) for(const look of ['cinematic','editorial','highlight','portrait','prospect']) for(const pub of [true,false]) for(const [first,last] of [['Alexandrianne-Christina','Montgomery-Worthington'],['Q','']]){
      const p=structuredClone(Athlesite.normalizeProfile(Athlesite.EXAMPLES['jordan-bell'])); Object.assign(p.data,{firstName:first,lastName:last,nilOpen:true,nilInterests:'Local businesses.'}); Object.assign(p.design,{look,palette:'',type:'',hidden:[]}); p.design.layout.cover='';
      f.style.width=w+'px'; f.style.height=h+'px'; await new Promise(r=>{f.onload=r; f.srcdoc=Athlesite.renderSite(pub?Athlesite.publicView(p):p,{intro:'never'});}); const d=f.contentDocument; await Promise.race([d.fonts.ready,new Promise(r=>setTimeout(r,1500))]); await new Promise(r=>setTimeout(r,480));
      const cw=d.documentElement.clientWidth;
      for(const e of d.querySelectorAll('.hero-name:not(.intro-name),.sec-title')){ if(!e.getClientRects().length) continue; const g=d.createRange(); g.selectNodeContents(e); for(const r of g.getClientRects()) if(r.width>1&&(r.right>cw+1||r.left<-1)){ out.push([w,look,pub?'public':'full',e.className,e.textContent.trim().slice(0,30),Math.round(r.left),Math.round(r.right)]); break; } if(parseFloat(d.defaultView.getComputedStyle(e).fontSize)<10&&/hero-name/.test(e.className)) out.push([w,look,'tiny',d.defaultView.getComputedStyle(e).fontSize]); } }
    f.remove(); return out`);
  expect('#4 long and one-letter names fit every look, phone and laptop, cover and section titles', !fit.length, fit.slice(0, 12));

  if (!phone) {
    // — #10 · Undo and Redo name the section that was moved —
    await t.ev(`document.querySelector('.sec-row[data-key=gallery] .grip').focus(); return 1`); await t.key('ArrowDown'); await t.sleep(700);
    const said = () => t.ev(`return document.getElementById('studio-live').textContent`);
    await undo(); await t.sleep(500); const u = await said(); await redo(); await t.sleep(500); const r = await said();
    expect('#10 Undo and Redo of a one-step move both name Gallery', /gallery order/.test(u) && /gallery order/.test(r), [u, r]);
  } else {
    // — #5 · the bar gets out of the way after a tap and a swipe —
    await t.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    const at = await t.rect('.dock-me'); await t.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] }); await t.sleep(40); await t.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await t.sleep(2300);
    expect('#5 setup: the tap opened Preview and left the button focused', await t.ev(`return document.documentElement.dataset.tab==='preview' && document.activeElement.classList.contains('dock-me')`), await t.ev('return document.activeElement.className'));
    // Real swipes, finger down to finger up, until the page ends.
    const swipe = async (y0, y1) => { await t.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 190, y: y0 }] }); for (let k = 1; k <= 8; k++) { await t.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 190, y: y0 + (y1 - y0) * k / 8 }] }); await t.sleep(14); } await t.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await t.sleep(160); };
    const atEnd = () => t.ev(`const w=document.querySelector('.pv-frame.is-front').contentWindow; return w.scrollY+w.innerHeight>=w.document.documentElement.scrollHeight-2`);
    for (let i = 0; i < 60 && !(await atEnd()); i++) await swipe(700, 110);
    await t.sleep(500); await t.shot('sweep-footer');
    const foot = await t.ev(`const d=document.querySelector('.dock'),f=document.querySelector('.pv-frame.is-front'),w=f.contentWindow; return {tucked:d.classList.contains('is-tucked'),top:Math.round(d.getBoundingClientRect().top),h:innerHeight,end:w.scrollY+w.innerHeight>=w.document.documentElement.scrollHeight-2}`);
    expect('#5 swiped to the end of Preview: the bar is out of the way', foot.end && foot.tucked && foot.top >= foot.h - 2, foot);
    await swipe(300, 560); await t.sleep(400);
    expect('#5 …and comes back on the way up', !(await t.ev(`return document.querySelector('.dock').classList.contains('is-tucked')`)), null);
  }
  t.log('PROBLEMS ' + (P.length ? P.join(' | ') : 'none'));
};
