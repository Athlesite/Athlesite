// Homepage on a phone: the tapped example card grows into the full page and flies home when it closes.
// node drive.js homepage-fly.js <../../homepage-v2/index.html as a file URL> <outDir> 390 844 [port]
module.exports = async (t) => {
  const P = [];
  const expect = (n, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + n + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) P.push(n); };
  const until = async (fn, ms = 9000) => { const end = Date.now() + ms; let v; while (!(v = await fn()) && Date.now() < end) await t.sleep(80); return v; };
  await until(() => t.ev(`return document.readyState==='complete' && document.querySelectorAll('.exp-card').length>0`));
  await t.ev(`document.querySelector('.exp-row').scrollIntoView({block:'center'}); await document.fonts.ready; return 1`); await t.sleep(700);
  const st = () => t.ev(`const f=document.querySelector('.ex-full'),y=document.querySelector('.ex-fly'),i=f.querySelector('iframe'),r=e=>{const b=e.getBoundingClientRect();return [b.left,b.top,b.width,b.height].map(Math.round)};
    return {open:f.classList.contains('is-in'),op:+getComputedStyle(f).opacity,fly:!y.hidden,flyAt:r(y),flyOp:+getComputedStyle(y).opacity,src:i.getAttribute('src'),page:+getComputedStyle(i).opacity,
      hiddenCards:[...document.querySelectorAll('.exp-card .ac')].filter(a=>a.style.visibility==='hidden').length,focus:(document.activeElement.dataset||{}).slug||document.activeElement.textContent.trim(),
      locked:document.body.style.overflow,inert:[...document.body.children].some(n=>n.inert)}`);
  const card = (i) => t.ev(`const b=document.querySelectorAll('.exp-card')[${i}].querySelector('.exp-slot').getBoundingClientRect(); return [b.left,b.top,b.width,b.height].map(Math.round)`);
  const press = (i) => t.ev(`document.querySelectorAll('.exp-card')[${i}].click(); return 1`);
  const close = () => t.ev(`document.querySelector('.ex-full [data-close]').click(); return 1`);
  // Hold every flight at a moment, for exact positions and pictures.
  const hold = (ms) => t.ev(`document.querySelector('.ex-fly').getAnimations().concat(document.querySelector('.ex-full').getAnimations()).forEach(a=>{a.pause();a.currentTime=${ms}}); return 1`);
  const play = () => t.ev(`document.querySelector('.ex-fly').getAnimations().concat(document.querySelector('.ex-full').getAnimations()).forEach(a=>a.play()); return 1`);
  const near = (a, b, d = 2) => a.every((v, i) => Math.abs(v - b[i]) <= d);

  const at = await card(0);
  await t.ev(`document.querySelectorAll('.exp-card')[0].click(); document.querySelector('.ex-fly').getAnimations().concat(document.querySelector('.ex-full').getAnimations()).forEach(a=>{a.pause();a.currentTime=0}); return 1`);
  let s = await st();
  expect('the flight starts exactly over the tapped card', s.fly && near(s.flyAt, at), [s.flyAt, at]);
  expect('…whose own copy is out of sight meanwhile', s.hiddenCards === 1, s.hiddenCards);
  expect('nothing loads during the flight', !s.src || s.src === 'about:blank', s.src);
  for (const ms of [0, 70, 150, 280, 459]) { await hold(ms); await t.shot(`fly-open-${String(ms).padStart(3, '0')}`); }
  s = await st();
  const stage = await t.ev(`const b=document.querySelector('.ex-full-stage').getBoundingClientRect(); return [b.left,b.top,b.width,b.height].map(Math.round)`);
  expect('it lands inside the page area, not over the bars', s.flyAt[0] >= stage[0] - 1 && s.flyAt[1] >= stage[1] - 1 && s.flyAt[2] <= stage[2] + 1 && s.flyAt[1] + s.flyAt[3] <= stage[1] + stage[3] + 1, [s.flyAt, stage]);
  await play();
  expect('then the live page takes over', await until(async () => { const x = await st(); return x.open && !x.fly && x.page === 1 && /embed=1/.test(x.src); }), await st());
  await t.shot('fly-live');

  await close();
  s = await st(); expect('closing: the page behind works at once', !s.open && !s.inert && s.locked === '', s);
  expect('…focus is back on its card', !!s.focus && s.focus === await t.ev(`return document.querySelector('.exp-card').dataset.slug`), s.focus);
  await hold(200); await t.shot('fly-close-200');
  await hold(419); s = await st();
  expect('…and the flight ends exactly on the card', near(s.flyAt, await card(0)), [s.flyAt, await card(0)]);
  await play(); await t.sleep(700); s = await st();
  expect('home: every card is back, no copy left', !s.fly && s.hiddenCards === 0 && s.op === 0, s);

  // Closed while still growing: turns back from where it is.
  await press(1); await hold(120); const mid = (await st()).flyAt; await t.key('Escape');
  await t.ev(`document.querySelector('.ex-fly').getAnimations().forEach(a=>{a.pause();a.currentTime=0}); return 1`);
  s = await st(); expect('closed mid-flight: it turns back from mid-air, no jump', near(s.flyAt, mid, 3), [s.flyAt, mid]);
  await play(); await t.sleep(700); s = await st();
  expect('…and nothing loaded or stayed behind', !s.open && !s.fly && s.hiddenCards === 0 && (!s.src || s.src === 'about:blank') && !s.inert, s);

  // Another card tapped while the first is still flying home.
  await press(0); await t.sleep(200); await close(); await t.sleep(60); await press(1);
  s = await st(); expect('a second card tapped during the flight home opens', s.open && s.fly && s.hiddenCards === 1, s);
  const slug = await t.ev(`return document.querySelectorAll('.exp-card')[1].dataset.slug`);
  expect('…with its own page', await until(async () => { const x = await st(); return !x.fly && x.page === 1 && x.src.includes(slug); }), await st());

  // Rapid open and close, then a look pressed mid-flight.
  await close(); await t.sleep(700);
  for (let i = 0; i < 6; i++) { await press(i % 2); await t.sleep(40 + i * 45); await close(); await t.sleep(30); }
  await t.sleep(900); s = await st();
  expect('six quick opens and closes leave nothing behind', !s.open && !s.fly && s.hiddenCards === 0 && !s.inert && s.locked === '', s);
  await press(0); await t.sleep(90); await t.ev(`document.querySelector('.ex-full [data-look=prospect]').click(); return 1`);
  const shown = async () => { const r = await t.send('Page.getFrameTree'); return (r.result.frameTree.childFrames || []).map((c) => c.frame.url).join(' '); };
  expect('a look pressed while it grows is the one that loads', await until(async () => { const x = await st(); return !x.fly && x.page === 1 && /look=prospect/.test(await shown()); }), [await st(), await shown()]);
  await t.sleep(700); expect('…and stays', /look=prospect/.test(await shown()), await shown());
  await close(); await t.sleep(700); s = await st(); expect('…then the card still flies home whole', !s.fly && s.hiddenCards === 0, s);

  // Reduced motion: no flight at all.
  await t.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await t.ev(`setTimeout(()=>location.reload(),20); return 1`); await t.sleep(2500);
  await until(() => t.ev(`return document.querySelectorAll('.exp-card').length>0`));
  await press(0); s = await st(); expect('reduced motion: it just opens', s.open && !s.fly && /embed=1/.test(s.src), s);
  await until(async () => (await st()).page === 1); await close(); s = await st();
  expect('…and just closes', !s.open && !s.fly && s.hiddenCards === 0, s);
  t.log('PROBLEMS ' + (P.length ? P.join(' | ') : 'none'));
};
