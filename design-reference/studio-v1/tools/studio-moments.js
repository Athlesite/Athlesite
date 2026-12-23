// The Studio's two moments: a page going live (the cover rises, the link and buttons follow), and Undo/Redo
// showing what came back. Run at 1440x900 and 390x844. Must print PROBLEMS none.
// node drive.js studio-moments.js <studio.html as a file URL> <outDir> [w] [h] [port]
module.exports = async (t) => {
  const P = [];
  const expect = (n, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + n + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) P.push(n); };
  const go = async (q) => { await t.ev(`setTimeout(()=>location.href=location.pathname+${JSON.stringify(q)},30); return 1`); await t.sleep(3000); };
  await t.ev(`localStorage.clear(); return 1`); await go('?ex=jordan-bell');
  const W = await t.ev('return innerWidth'), phone = W < 800, S = 'Athlesite.studio.store', tag = phone ? 'phone' : 'desk';
  const undo = () => t.ev(`document.getElementById('undo').click(); return 1`), redo = () => t.ev(`document.getElementById('redo').click(); return 1`);
  const toast = () => t.ev(`const e=document.getElementById('toast'); return e.hidden?'':e.textContent`);
  // The outlined thing on the visible page, and whether it's on screen.
  const lit = () => t.ev(`const f=document.querySelector('.pv-frame.is-front'),d=f.contentDocument,w=f.contentWindow;
    const a=d.getAnimations().find(a=>a.effect.getKeyframes().some(k=>/rgb\\(37, 99, 235\\)|2563EB/i.test(k.outline||k.outlineColor||''))); if(!a) return null;
    const e=a.effect.target,r=e.getBoundingClientRect(); return {what:e.dataset.item||e.dataset.field||e.dataset.section,on:r.bottom>0&&r.top<w.innerHeight&&r.top>=-r.height*.6,y:Math.round(w.scrollY),top:Math.round(r.top)}`);
  const top = () => t.ev(`document.querySelector('.pv-frame.is-front').contentWindow.scrollTo(0,0); return 1`);
  const commit = (code, kind = 'content') => t.ev(`${S}.commit((p)=>{${code}},{kind:'${kind}'}); return 1`);
  const wait = async (fn, ms = 4000) => { const end = Date.now() + ms; let v; while (!(v = await fn()) && Date.now() < end) await t.sleep(60); return v; };

  if (!phone) {
    await commit(`p.data.stats[0].value='999'`); await t.sleep(900); await top();
    await undo(); let l = await wait(lit);
    expect('undo of a stat below the screen: the page goes to that stat and outlines it', l && l.what === 'stats:0' && l.on, l);
    const there = await t.ev(`return +getComputedStyle(document.querySelector('.pv-frame.is-front').contentDocument.querySelector('[data-section=stats] [data-item="stats:0"]')).opacity`);
    expect('…already there, not still fading in', there > 0.98, there);
    await t.shot('moments-undo-stat');
    await t.sleep(1900); expect('…and the outline goes away', !(await lit()), await lit());
    await top(); await redo(); l = await wait(lit); expect('redo does the same', l && l.what === 'stats:0' && l.on, l);
    await undo(); await t.sleep(2200);
    await commit(`p.data.tagline='Something else'`); await t.sleep(900); await top(); await undo(); l = await wait(lit);
    expect('something already on screen: outlined, and the page doesn’t move', l && l.what === 'tagline' && l.y === 0, l);
    // The outline must never restart the page's own entrance when it ends.
    await t.sleep(1900); const op = await t.ev(`const d=document.querySelector('.pv-frame.is-front').contentDocument; return +getComputedStyle(d.querySelector('[data-field=tagline]')).opacity`);
    expect('…and the words don’t blink when it ends', op > 0.5, op);
    await commit(`p.data.bio='A whole new bio, for now.'`); await t.sleep(900); await top(); await undo(); l = await wait(lit);
    expect('undo of the bio goes to the bio', l && l.what === 'bio' && l.on, l);
    await commit(`p.design.hidden=['film']`, 'design'); await t.sleep(900); await top(); await undo(); l = await wait(lit);
    expect('a section brought back is shown', l && l.what === 'film' && l.on, l);
    await t.sleep(300); await redo(); await wait(toast); expect('a section hidden again can’t be pointed at, so a note says it', (await toast()) === 'Redone: film hidden', await toast());
    await undo(); await wait(lit); await wait(async () => !(await lit())); // the last outline is gone before the next question
    await commit(`p.data.milestones.push({year:'2030',title:'New one',detail:''})`); await t.sleep(900); await top(); await undo(); l = await wait(lit);
    expect('an added row removed: its section is shown', l && l.what === 'milestones' && l.on, l);
    await commit(`p.design.look='prospect'`, 'design'); await t.sleep(1200); await undo(); await t.sleep(900);
    expect('the whole look: no outline, no note (it’s all on screen)', !(await lit()) && !/look/.test(await toast()), [await lit(), await toast()]);
    // Four quick undos: only the last place is shown, and the page is right.
    await t.sleep(1500); for (const v of ['1', '2', '3', '4']) { await commit(`p.data.stats[0].value='${v}'`); }
    await t.ev(`for(let i=0;i<4;i++) document.getElementById('undo').click(); return 1`); l = await wait(lit);
    expect('four quick undos land once, on the right page', l && l.what === 'stats:0' && await t.ev(`const d=document.querySelector('.pv-frame.is-front').contentDocument; return d.querySelector('[data-item="stats:0"]').textContent.includes(${S}.get().data.stats[0].value)`), l);
    await undo().catch(() => {});
    await commit(`p.data.city='Miami'`); await commit(`p.data.stats[0].value='77'`); await undo(); await commit(`p.data.city='Tampa'`); await t.sleep(900);
    expect('a new edit right after an undo wins: the page isn’t pulled away', !(await lit()), await lit());
  } else {
    await commit(`p.data.stats[0].value='999'`); await t.sleep(700); await undo(); await t.sleep(200);
    expect('phone, tools over the page: a note names what came back', (await toast()) === 'Undone: stats', await toast());
    await t.shot('moments-undo-phone');
    await redo(); await t.sleep(200); expect('…and Redo', (await toast()) === 'Redone: stats', await toast()); await undo();
    await commit(`p.design.palette=Object.values(Athlesite.LOOKS[p.design.look].palettes)[1].id||''`, 'design'); await t.sleep(300);
    if (await t.ev(`return ${S}.get().design.palette!==''`)) { await undo(); await t.sleep(200); expect('…colors too', (await toast()) === 'Undone: colors', await toast()); }
  }
  // The keyboard goes the same way.
  await commit(`p.data.bio='Typed.'`); await t.sleep(800); await t.ev(`document.activeElement.blur(); return 1`); await t.key('z', 2, 'KeyZ');
  if (phone) { await t.sleep(200); expect('Ctrl+Z says it too', (await toast()) === 'Undone: bio', await toast()); } else { const l = await wait(lit); expect('Ctrl+Z shows it too', l && l.what === 'bio', l); }
  await t.sleep(1900);

  // — Going live —
  await t.ev(`document.querySelector('#publish-btn').click(); return 1`); await t.sleep(700);
  const h0 = await t.ev(`return document.querySelector('dialog.pub').offsetHeight`);
  await t.ev(`const i=document.getElementById('pub-slug'); i.value='jordanb7'; i.dispatchEvent(new Event('input',{bubbles:true})); return 1`); await t.sleep(200);
  const holdAt = (ms) => t.ev(`const d=document.querySelector('dialog.pub'); d.getAnimations({subtree:true}).forEach(a=>{a.pause();a.currentTime=Math.min(${ms},a.effect.getComputedTiming().endTime-1)}); return 1`);
  await t.ev(`document.querySelector('.pub-go').click(); const d=document.querySelector('dialog.pub'); d.getAnimations({subtree:true}).forEach(a=>{a.pause();a.currentTime=0}); return 1`);
  const s0 = await t.ev(`const d=document.querySelector('dialog.pub'); const v=e=>+getComputedStyle(e).opacity; return {h:d.offsetHeight,title:d.querySelector('#pub-title').textContent,img:v(d.querySelector('.pub-og-img')),send:v(d.querySelector('.pub-send')),n:d.getAnimations({subtree:true}).length}`);
  expect('publishing: the sheet starts at the size it was, the cover still to come', Math.abs(s0.h - h0) <= 2 && s0.title === 'Your page is live' && s0.img === 0 && s0.send === 0 && s0.n > 4, [s0, h0]);
  for (const ms of [0, 100, 200, 320, 460, 780]) { await holdAt(ms); await t.shot(`moments-live-${tag}-${String(ms).padStart(3, '0')}`); }
  await t.ev(`document.querySelector('dialog.pub').getAnimations({subtree:true}).forEach(a=>a.play()); return 1`); await t.sleep(1100);
  const s1 = await t.ev(`const d=document.querySelector('dialog.pub'),v=e=>+getComputedStyle(e).opacity,b=d.querySelector('.pub-og-img').getBoundingClientRect(),r=d.getBoundingClientRect(); return {vis:[...d.querySelectorAll('.pub-card>*')].filter(e=>e.offsetHeight).every(e=>v(e)===1),run:d.getAnimations({subtree:true}).filter(a=>a.playState==='running').length,of:d.style.overflow,fits:r.top>=0&&r.bottom<=innerHeight+1,img:b.width>200&&b.height>100}`);
  expect('…and settles whole in under a second', s1.vis && !s1.run && s1.of === '' && s1.fits && s1.img, s1);
  await t.shot(`moments-live-${tag}-done`);
  // Usable from the first frame: copy pressed at once, then closed mid-motion.
  await t.ev(`document.querySelector('.pub-done').click(); return 1`); await t.sleep(300);
  await commit(`p.data.bio='Live edit.'`); await t.sleep(500);
  await t.ev(`document.querySelector('#publish-btn').click(); return 1`); await t.sleep(600);
  await t.ev(`document.querySelector('.pub-go').click(); return 1`); await t.sleep(80);
  await t.ev(`document.querySelector('.pub-x').click(); return 1`); await t.sleep(200);
  await t.ev(`document.querySelector('#publish-btn').click(); return 1`); await t.sleep(500);
  const s2 = await t.ev(`const d=document.querySelector('dialog.pub'); return {open:d.open,t:d.querySelector('#pub-title').textContent,of:d.style.overflow,arr:!!d.querySelector('.is-arriving')}`);
  expect('closed mid-motion and opened again: whole and still', s2.open && s2.t === 'Your page is published' && s2.of === '' && !s2.arr, s2);
  await t.ev(`document.querySelector('.pub-done').click(); return 1`);
  // Motion Calm: it just appears.
  await commit(`p.design.motion='calm'; p.data.bio='Calm edit.'`, 'design'); await t.sleep(600);
  await t.ev(`document.querySelector('#publish-btn').click(); return 1`); await t.sleep(400);
  const calm = await t.ev(`document.querySelector('.pub-go').click(); const d=document.querySelector('dialog.pub'); return {n:d.getAnimations({subtree:true}).filter(a=>/pub-|height/.test(a.animationName||JSON.stringify(a.effect.getKeyframes()))).length,o:+getComputedStyle(d.querySelector('.pub-og-img')).opacity}`);
  expect('Motion Calm: it just appears', calm.n === 0 && calm.o === 1, calm);
  t.log('PROBLEMS ' + (P.length ? P.join(' | ') : 'none'));
};
