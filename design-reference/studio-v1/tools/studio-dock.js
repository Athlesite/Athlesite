// Steps for drive.js on the phone Studio's dock (v1.9), from Astra's pre-commit review of v1.9:
//  #1 Publish → "See it as a visitor" from an open editor: Preview is marked, the dock is in reach and stays
//     there on a page that doesn't scroll, My page returns to the open editor, Escape leaves Preview.
//  #2 an uploaded cover (a photo stored on this device) shows on My page and in the dock after a reload.
//  #5 Visitor chosen on a wide screen, then narrowed: tools away, dock in reach.
//  #7 the dock is out of the Tab order while a section's editor has it moved away.
// Run at 390×844. Must print PROBLEMS none.
// node tools/drive.js tools/studio-dock.js file:///C:/Users/conno/projects/Athlesite/athlesite-design/studio-v1/studio.html <outDir> 390 844
module.exports = async (t) => {
  const problems = [];
  const expect = (label, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + label + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) problems.push(label); };
  const state = () => t.ev(`const d=document.querySelector('.dock'),h=document.documentElement,r=d.getBoundingClientRect();
    return {tab:h.dataset.tab,current:d.querySelector('[aria-current]')?.dataset.tab,inView:r.bottom<=innerHeight+1&&r.top<innerHeight,
      tucked:d.classList.contains('is-tucked'),away:h.classList.contains('dock-away'),inert:d.inert,visitor:document.body.classList.contains('is-visitor'),
      sheet:document.querySelector('.panel')?.dataset.sheet,editor:document.querySelector('.panel-title h2')?.textContent||''}`);
  const go = async (q) => { await t.ev(`setTimeout(() => location.href = location.pathname + ${JSON.stringify(q)}, 30); return 1`); await t.sleep(3000); };

  await t.ev(`localStorage.clear(); indexedDB.deleteDatabase('athlesite-studio-photos'); return 1`);
  await go('?ex=jordan-bell');
  let s = await state();
  expect('the dock is there on a phone, on My page', s.tab === 'page' && s.inView && !s.inert, s);

  // #7: Film's editor moves the dock away, and it's out of the Tab order there.
  await t.clickSel('.sec-row[data-key="film"] .sec-open'); await t.sleep(700);
  s = await state();
  expect('#7 Film open: dock away and inert', s.away && s.inert, s);

  // #1: Publish → See it as a visitor, from the open Film editor.
  await t.clickSel('#publish-btn'); await t.sleep(600);
  const visit = await t.ev(`return !!document.querySelector('dialog[open] .pub-visit')`);
  expect('#1 the Publish dialog offers "See it as a visitor"', visit, visit);
  if (visit) { await t.clickSel('dialog[open] .pub-visit'); await t.sleep(900); }
  s = await state();
  expect('#1 Preview is marked and the page is the visitor view', s.tab === 'preview' && s.current === 'preview' && s.visitor, s);
  expect('#1 the dock is in reach in Preview', s.inView && !s.away && !s.tucked && !s.inert, s);
  await t.sleep(2500);
  s = await state();
  expect('#1 …and still there after a few seconds without scrolling', s.inView && !s.tucked, s);
  const toast = await t.ev(`return document.getElementById('toast').textContent`);
  expect('#1 the toast points to My page, not Publish', /My page/.test(toast), toast);
  await t.clickSel('.dock [data-tab="page"]'); await t.sleep(800);
  s = await state();
  expect('#1 My page returns to the Film editor that was open', !s.visitor && s.away && /Film/.test(s.editor), s);

  // Escape leaves Preview.
  await t.ev(`document.querySelector('.panel .back')?.click(); return 1`); await t.sleep(700);
  await t.clickSel('.dock [data-tab="preview"]'); await t.sleep(900);
  await t.key('Escape'); await t.sleep(700);
  s = await state();
  expect('Escape in Preview goes back to editing', !s.visitor && s.tab === 'page', s);

  // #5: Visitor chosen on a wide screen, then narrowed with Film open.
  await t.clickSel('.sec-row[data-key="film"] .sec-open'); await t.sleep(600);
  await t.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 844, deviceScaleFactor: 1, mobile: false }); await t.sleep(700);
  await t.ev(`[...document.querySelectorAll('#mode-slot [role=radio]')].find(b=>/visitor/i.test(b.textContent))?.click(); return 1`); await t.sleep(600);
  await t.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await t.sleep(900);
  s = await state();
  expect('#5 narrowed in Visitor: tools away, Preview marked, dock in reach', s.visitor && s.sheet === 'away' && s.tab === 'preview' && s.inView && !s.inert, s);
  await t.clickSel('.dock [data-tab="page"]'); await t.sleep(700);

  // #2: an uploaded cover shows on My page and in the dock, also after a reload. (v1.10: an example saves to a
  // scratch copy, so make this page the athlete's own draft first, as opening a file does.)
  await t.ev(`Athlesite.studio.store.useScratch(false); Athlesite.studio.store.load(Athlesite.studio.store.get()); return 1`); await t.sleep(600);
  const ref = await t.ev(`const c=document.createElement('canvas');c.width=800;c.height=1000;const g=c.getContext('2d');const gr=g.createLinearGradient(0,0,800,1000);gr.addColorStop(0,'#c0392b');gr.addColorStop(1,'#2c3e50');g.fillStyle=gr;g.fillRect(0,0,800,1000);
    const b=await new Promise(r=>c.toBlob(r,'image/webp',.9));
    const r=await Athlesite.studio.photos.add(new File([b],'cover.webp',{type:b.type||'image/webp'}));
    Athlesite.studio.store.commit((p)=>{p.data.heroPhotoUrl=r.ref;}, {kind:'content', key:'heroPhotoUrl'}); return r.ref`);
  expect('#2 the photo was stored on this device', /^idb:/.test(ref || ''), ref);
  await t.sleep(1500);
  await go('');
  await t.sleep(1500);
  const imgs = await t.ev(`const ok=(sel)=>[...document.querySelectorAll(sel+' img')].some(i=>/^blob:/.test(i.src));
    return {me:ok('.me-art'), dock:ok('.dock-me-art'), meImgs:document.querySelectorAll('.me-art img').length, dockImgs:document.querySelectorAll('.dock-me-art img').length}`);
  expect('#2 after a reload, My page shows the uploaded cover', imgs.me, imgs);
  expect('#2 after a reload, the dock shows the uploaded cover', imgs.dock, imgs);
  await t.shot('dock-photo');

  // v1.10 · the crop check: the real page at phone and laptop size and the real link image
  await t.ev(`document.querySelector('.dock [data-tab=page]').click(); return 1`); await t.sleep(700);
  await t.clickSel('.sec-row[data-key="cover"] .sec-open'); await t.sleep(2600);
  const crops = await t.ev(`const c=document.querySelector('.crops'); return c && {shown:!c.hidden, frames:c.querySelectorAll('.cc-frame iframe').length, link:!!c.querySelector('.cc-link .shimg'), logo:[...c.querySelectorAll('.cc-link img')].every(i=>!/^blob:/.test(i.src) || i.classList.contains('ac-ph'))}`);
  expect('v1.10 crop check: phone page, laptop page and link image', crops && crops.shown && crops.frames >= 2 && crops.link, crops);
  expect('v1.10 crop check: the link image keeps its own logo (not the cover photo)', crops && crops.logo, crops);
  await t.ev(`document.querySelector('.panel .back')?.click(); return 1`); await t.sleep(700);
  // v1.10 · "See it on your page": only for a working link; opens Preview at that video; My page returns to Film
  await t.ev(`Athlesite.studio.store.commit((p)=>{p.data.highlightLinks=[{label:'No link yet',url:''},{label:'Camp reps',url:'https://www.youtube.com/watch?v=dQw4w9WgXcQ'}];}, {kind:'content'}); return 1`); await t.sleep(500);
  await t.clickSel('.sec-row[data-key="film"] .sec-open'); await t.sleep(900);
  const seeBtns = await t.ev(`return [...document.querySelectorAll('.see-film')].map(b=>b.hidden)`);
  expect('v1.10 "See it on your page" shows only on rows with a working link', JSON.stringify(seeBtns) === '[true,false]', seeBtns);
  await t.ev(`document.querySelectorAll('.see-film')[1].click(); return 1`); await t.sleep(1400);
  const seen = await state();
  expect('v1.10 …it opens Preview (the visitor page)', seen.visitor && seen.tab === 'preview', seen);
  const outlined = await t.ev(`const f=document.querySelector('.pv-frame.is-front, .pv-frame'); const d=f&&f.contentDocument; const el=d&&d.querySelector('[data-item="highlightLinks:0"]'); return !!el`);
  expect('v1.10 …at that video (its place among the working links)', outlined, outlined);
  await t.clickSel('.dock [data-tab="page"]'); await t.sleep(800);
  s = await state();
  expect('v1.10 …and My page goes back to Film', !s.visitor && /Film/.test(s.editor), s);

  t.log(problems.length ? 'PROBLEMS ' + problems.join(' | ') : 'PROBLEMS none');
};
