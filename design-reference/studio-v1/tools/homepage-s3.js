// Steps for drive.js on ../homepage-v2/index.html: Section 03 ("From athlete to Athlesite") shows the
// real Studio and the real page (screenshots from tools/how-shots.js). Scrolls through it and checks
// each step's frames come up in order and loaded, one frame at a time, taps land inside the screen,
// Share starting on the Studio's "Link copied" button, the page scrolling in Share, nothing loaded before the section is
// near, the phone and the words fit on a phone screen, and reduced motion. Run at 1440×900 and 390×844.
// Must print PROBLEMS none.
module.exports = async (t) => {
  const problems = [];
  const expect = (label, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + label + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) problems.push(label); };
  for (let i = 0; i < 40 && !(await t.ev(`return document.readyState==='complete' && !!document.querySelector('.how-cards')`)); i++) await t.sleep(250); // a busy computer can still be loading
  await t.sleep(1200);
  // v1.9 phones (≤640px): the walkthrough is four cards you swipe; nothing is scroll-driven.
  if ((await t.ev(`return innerWidth`)) <= 640) {
    await t.ev(`document.querySelector('.how-cards').scrollIntoView({block:'start'}); return 1`); await t.sleep(1200);
    const how = await t.ev(`const cs=[...document.querySelectorAll('.how-card')]; await Promise.all(cs.map(c=>{const i=c.querySelector('img'); return i.complete?0:new Promise(r=>{i.onload=i.onerror=r})}));
      return {n:cs.length, titles:cs.map(c=>c.querySelector('h3').textContent), loaded:cs.every(c=>c.querySelector('img').naturalWidth>0), sticky:getComputedStyle(document.querySelector('.how-sticky')).display,
        h:+(document.getElementById('how').offsetHeight/innerHeight).toFixed(2), first:cs[0].getBoundingClientRect().left, snap:getComputedStyle(document.querySelector('.how-row')).scrollSnapType}`);
    expect('phone: four step cards (Create, Personalize, Publish, Share)', how.n === 4 && how.titles.join('|') === 'Create|Personalize|Publish|Share', how);
    expect('phone: their pictures load', how.loaded, how);
    expect('phone: the desktop scene’s 22 screenshots never load', (await t.ev(`return [...document.querySelectorAll('#howScreen img')].filter((i) => i.getAttribute('src')).length`)) === 0, null);
    expect('phone: no scroll-driven scene (the pinned walkthrough is off)', how.sticky === 'none' && how.h < 1.2, how);
    expect('phone: cards sit in the page margin and snap as you swipe', how.first >= 16 && /x/.test(how.snap), how);
    await t.shot('s3-phone-cards');
    t.log('PROBLEMS ' + (problems.length ? problems.join(' | ') : 'none'));
    return;
  }
  const frames = await t.ev(`return ((window.ATHLESITE_HOW || {}).frames || []).map((f) => f.name)`);
  const want = ['account-1', 'account-3', 'create-1', 'create-3', 'create-4', 'create-5', 'create-6', 'create-7', 'create-8', 'style-1', 'style-2', 'style-5', 'live-3', 'live-4', 'share-0', 'share-kit', 'share-1', 'share-page'];
  expect('the screenshot list has every frame', want.every((n) => frames.includes(n)), frames);
  expect('only the first frame loads with the page', (await t.ev(`return [...document.querySelectorAll('#howScreen img')].filter((i) => i.getAttribute('src')).length`)) <= 1, await t.ev(`return [...document.querySelectorAll('#howScreen img')].filter((i) => i.getAttribute('src')).map((i) => i.src.split('/').pop())`));

  const at = async (p) => {
    await t.ev(`const h = document.getElementById('how'); window.scrollTo({ top: h.offsetTop + ${p} * (h.offsetHeight - innerHeight), behavior: 'instant' }); return 1`);
    await t.sleep(650);
    return t.ev(`const on = [...document.querySelectorAll('#howScreen .hf.is-on')];
      const scr = document.getElementById('howScreen').getBoundingClientRect(), tap = document.querySelector('#howScreen .tap'), tr = tap.getBoundingClientRect();
      const step = [...document.querySelectorAll('.step')].findIndex((s) => s.classList.contains('is-active'));
      return { step, on: on.map((i) => i.src.split('/').pop().replace('.webp', '')), loaded: on.every((i) => i.complete && i.naturalWidth > 0),
        visible: [...document.querySelectorAll('#howScreen .hf')].filter((i) => +getComputedStyle(i).opacity > 0.01).length,
        tap: tap.classList.contains('is-on'), tapInside: tr.left + tr.width / 2 >= scr.left && tr.right - tr.width / 2 <= scr.right && tr.top + tr.height / 2 >= scr.top && tr.bottom - tr.height / 2 <= scr.bottom,
        pageY: (() => { const pg = document.querySelector('#howScreen .hf-page'); return pg ? new DOMMatrix(getComputedStyle(pg).transform).m42 : null; })() }`);
  };
  // Every step, a few points each: [scroll progress, step, frame]
  const CHECKS = [[0.01, 0, 'account-1'], [0.095, 0, 'create-1'], [0.21, 0, 'create-5'], [0.25, 0, 'create-6'], [0.295, 0, 'create-7'], [0.34, 0, 'create-8'], [0.45, 0, 'create-8'],
    [0.48, 1, 'style-1'], [0.55, 1, 'style-2'], [0.62, 1, 'style-5'],
    [0.67, 2, 'live-3'], [0.74, 2, 'live-4'],
    [0.78, 3, 'share-0'], [0.82, 3, 'share-kit'], [0.86, 3, 'share-1'], [0.9, 3, 'share-page'], [0.99, 3, 'share-page']];
  let tapSeen = 0, tapOut = 0, pageYs = [];
  for (const [p, step, frame] of CHECKS) {
    const r = await at(p);
    expect(`at ${Math.round(p * 100)}%: step ${step + 1}, frame ${frame}`, r.step === step && r.on.length === 1 && r.on[0] === frame && r.loaded, r);
    if (r.visible > 1) expect(`at ${Math.round(p * 100)}%: one frame on screen once settled`, false, r.visible);
    if (r.tap) { tapSeen++; if (!r.tapInside) tapOut++; }
    if (frame === 'share-page') pageYs.push(r.pageY);
  }
  // Turning a mouse wheel, one click at a time, nobody jumps over the moment the page is theirs (Willy did, 2026-12-28).
  await at(0.2); let stops = 0;
  for (let k = 0; k < 8; k++) { await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 500, y: 400, deltaX: 0, deltaY: 100 }); await t.sleep(420); stops += await t.ev(`return document.querySelector('#howScreen .hf.is-on').src.includes('create-8') ? 1 : 0`); }
  expect('a mouse wheel stops on "This is your page" at least once', stops >= 1, stops);
  await t.sleep(1200); // the wheel's glide is over
  // Taps: the second half of a frame with a tap
  const tapAt = await at(0.03); // account-1's second half
  expect('a tap shows where the next touch lands', tapAt.tap && tapAt.tapInside, tapAt);
  expect('taps always land inside the screen', tapOut === 0, tapOut);
  expect('Share scrolls down his page', pageYs.length === 2 && pageYs[1] < pageYs[0] - 50, pageYs);
  expect('all frames loaded by now', await t.ev(`return [...document.querySelectorAll('#howScreen img')].every((i) => i.complete && i.naturalWidth > 0)`), 'some missing');

  // Phones: the phone and the step's words both fit on the screen.
  if (await t.ev('return innerWidth < 800')) {
    const fit = await at(0.3);
    const box = await t.ev(`const ph = document.querySelector('.how .phone').getBoundingClientRect(), st = document.querySelector('.step.is-active').getBoundingClientRect(); return { phoneTop: ph.top, phoneBottom: ph.bottom, textTop: st.top, textBottom: st.bottom, h: innerHeight }`);
    expect('phone: the phone sits above the words, both on screen', box.phoneTop >= 0 && box.phoneBottom <= box.textTop && box.textBottom <= box.h, box);
    void fit;
  }

  // Reduced motion: the last step, no tap.
  await t.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await t.ev(`location.reload(); return 1`);
  await t.sleep(2500);
  const rm = await at(0.3);
  expect('reduced motion: a still frame, no tap', rm.on.length === 1 && !rm.tap, rm);
  t.log('PROBLEMS ' + (problems.length ? problems.join('; ') : 'none'));
};
