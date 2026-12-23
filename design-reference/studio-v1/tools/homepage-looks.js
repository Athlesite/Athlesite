// Homepage: any example, switched between all five looks (desktop viewer, and the phone's full-screen page).
// node drive.js homepage-looks.js <../../homepage-v2/index.html as a file URL> <outDir> [w] [h] [port]
module.exports = async (t) => {
  const problems = [];
  const expect = (name, ok, got) => { t.log((ok ? '  ok ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(got))); if (!ok) problems.push(name); };
  const LOOKS = ['cinematic', 'editorial', 'highlight', 'portrait', 'prospect'];
  // The page really showing inside the viewer's frame (the frame's src attribute doesn't follow a swap).
  const shown = async () => { const r = await t.send('Page.getFrameTree'); const f = (r.result.frameTree.childFrames || []).map((c) => c.frame.url).filter((u) => /site\.html/.test(u)); return (f[f.length - 1] || '').split('/').pop(); };
  const until = async (fn, ms = 9000) => { const end = Date.now() + ms; let v; while (!(v = await fn()) && Date.now() < end) await t.sleep(120); return v; };
  await until(() => t.ev(`return document.readyState==='complete' && document.querySelectorAll('#carousel .card').length > 0`));
  const { W, H } = await t.ev(`return {W:innerWidth,H:innerHeight}`);
  const phone = W <= 640, root = phone ? '.ex-full' : '#modal', tag = `looks-${W}x${H}`;
  const state = () => t.ev(`const r=document.querySelector('${root}'),f=r.querySelector('iframe'),bs=[...r.querySelectorAll('.look-row button')];
    return {open:r.matches('.is-open,.is-in'),on:bs.filter(b=>b.getAttribute('aria-pressed')==='true').map(b=>b.dataset.look),names:bs.map(b=>b.textContent),
      text:r.innerText,start:r.querySelector('.modal-actions .btn-blue,.ex-full-cta a').getAttribute('href'),startText:r.querySelector('.modal-actions .btn-blue,.ex-full-cta a').textContent,
      full:(document.getElementById('modalFull')||{}).href,frameOp:+getComputedStyle(f).opacity*+getComputedStyle(f.parentElement).opacity,history:history.length,
      fits:bs.map(b=>b.scrollWidth<=b.clientWidth+1&&b.getBoundingClientRect().right<=innerWidth&&b.getBoundingClientRect().left>=0),h:Math.min(...bs.map(b=>Math.round(b.getBoundingClientRect().height))),
      wide:r.scrollWidth<=innerWidth,dark:${phone}||['modalScrim','modalInfo'].every(i=>{const c=getComputedStyle(document.getElementById(i));return +c.opacity>.98&&c.visibility==='visible'})}`);
  const open = async (slug) => {
    if (phone) await t.ev(`document.querySelector('.exp-card[data-slug="${slug}"]').click(); return 1`);
    else await t.ev(`const n=${JSON.stringify(slug.split('-').map((x) => x[0].toUpperCase() + x.slice(1)).join(' '))}; [...document.querySelectorAll('#carousel .card')].find(c=>c.getAttribute('aria-label').includes(n)).dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return 1`);
    return until(async () => (await shown()).includes(`ex=${slug}`) && (await state()).frameOp > .98);
  };
  // The athlete's page is really there to see: their name stands on it, and the picture isn't one flat color.
  // (Codex made every page blank and all 38 checks still passed: they only read addresses and outer opacity.)
  const seen = async (slug) => {
    const name = await t.inFrame(`ex=${slug}`, `const e=document.querySelector('.hero-name'); if(!e) return null; let o=1; for(let n=e;n&&n.nodeType===1;n=n.parentElement) o*=+getComputedStyle(n).opacity; const r=e.getBoundingClientRect(); return {t:e.textContent.replace(/\\s+/g,' ').trim(),o,on:r.width>20&&r.height>10}`); // (on the shortest phones the name sits just below the fold)
    const colors = await t.painted(phone ? '.ex-full-stage' : '#mScreen');
    const ok = !!name && name.o > .9 && name.on && name.t.toLowerCase().includes(slug.split('-')[0]) && colors >= 5;
    return { ok, name, colors };
  };
  const press = (id) => t.ev(`document.querySelector('${root} .look-row [data-look="${id}"]').click(); return 1`);
  const start = phone ? async (slug) => { await t.ev(`document.querySelector('.exp-card[data-slug="${slug}"]').focus(); return 1`); return open(slug); }
    : async (slug) => { await t.ev(`const n=${JSON.stringify(slug.split('-').map((x) => x[0].toUpperCase() + x.slice(1)).join(' '))}; [...document.querySelectorAll('#carousel .card')].find(c=>c.getAttribute('aria-label').includes(n)).focus({preventScroll:true}); await new Promise(r=>setTimeout(r,900)); return 1`); await t.key('Enter'); return until(async () => (await shown()).includes(`ex=${slug}`) && (await state()).frameOp > .98); };
  await t.ev(`document.documentElement.style.scrollBehavior='auto'; document.getElementById('styles').scrollIntoView({block:'start'}); return 1`); await t.sleep(phone ? 900 : 2600);

  // Closed, neither viewer is anywhere over the page: it once sat there unseen and took every tap (2026-12-22).
  const clear = () => t.ev(`const out=[]; for(let y=10;y<innerHeight;y+=40) for(let x=10;x<innerWidth;x+=40){ const e=document.elementFromPoint(x,y); if(e&&e.closest('#modal,.ex-full,.ex-fly')) out.push([x,y]); } return out.length`);
  expect('closed: nothing sits over the page', (await clear()) === 0, await clear());
  // Every example's own look, and Jordan and Maya through all five.
  for (const [slug, own] of [['jordan-bell', 'cinematic'], ['maya-rodriguez', 'editorial']]) {
    expect(`${slug}: opens`, await start(slug), await shown());
    let s = await state();
    expect(`${slug}: five looks offered, their own one marked`, s.names.length === 5 && s.on.join() === own, [s.names, s.on]);
    expect(`${slug}: every look's name fits, on screen, 44px tall`, s.fits.every(Boolean) && s.h >= 44 && s.wide, [s.fits, s.h, s.wide]);
    if (slug === 'jordan-bell') { // CFul, 2026-12-22: it's obvious the looks can be pressed, and the light stops for good once one is
      const hint = () => t.ev(`return [...document.querySelectorAll('${root} .look-row button')].flatMap(b=>b.getAnimations()).filter(a=>!(a instanceof CSSTransition)).length`);
      expect('the row says "all five looks"', /all five looks/i.test(s.text), s.text.slice(0, 200));
      expect('a light runs across the other four looks', await until(async () => (await hint()) > 0, 3000), await hint());
      await press('prospect'); await t.sleep(60);
      expect('…and stops as soon as one is pressed', (await hint()) === 0, await hint());
      await press('cinematic'); await t.sleep(900);
    }
    expect(`${slug}: starts from their whole design`, s.start === `../studio-v1/studio.html?start=1&from=${slug}`, s.start);
    const before = s.history;
    for (const id of [...LOOKS.filter((x) => x !== own), own]) {
      await press(id);
      const want = `ex=${slug}${id === own ? '' : `&look=${id}`}&embed=1&intro=never`;
      const live = await until(async () => (await shown()).includes(want) && (await state()).frameOp > .98);
      s = await state();
      const Name = id[0].toUpperCase() + id.slice(1);
      expect(`${slug} in ${Name}: the live page, the mark and the words agree`, live && s.on.join() === id && s.dark && new RegExp(Name, 'i').test(s.text) && s.startText === `Start with ${Name}`, [await shown(), s.on, s.startText, s.frameOp, s.dark]);
      expect(`${slug} in ${Name}: the Start button carries it`, s.start.endsWith(id === own ? `from=${slug}` : `?start=1&look=${id}`), s.start);
      if (!phone) expect(`${slug} in ${Name}: "See the full page" is that look`, s.full.endsWith(`ex=${slug}${id === own ? '' : `&look=${id}`}&intro=never`), s.full);
      await t.sleep(700); await t.shot(`${tag}-${slug}-${id}`);
      const look = await seen(slug); expect(`${slug} in ${Name}: the page is there to see`, look.ok, look);
    }
    expect(`${slug}: trying looks adds nothing to Back`, s.history === before, [before, s.history]);
    await press('prospect'); await t.sleep(300);
    await t.key('Escape'); await t.sleep(1300);
    expect(`${slug}: Escape closes`, !(await state()).open);
    if (!phone) expect(`${slug}: its card is still its own`, await t.ev(`return [...document.querySelectorAll('#carousel .card')].every(c=>c.style.visibility!=='hidden') && !!document.querySelector('#carousel .ac-${own}')`));
  }
  // Fast taps land on the last one.
  await start('jordan-bell');
  for (const id of ['editorial', 'portrait', 'highlight', 'prospect']) { await press(id); await t.sleep(40); }
  expect('fast taps: the last look wins', await until(async () => /look=prospect/.test(await shown()) && (await state()).frameOp > .98) && (await state()).on.join() === 'prospect', [await shown(), await state()]);
  if (!phone) {
    // The open viewer never depends on held animations: with every one dropped, it still shows (2026-12-22).
    const held = await t.ev(`const els=['modalScrim','modalInfo','mShell','mScreen','modalClose'].map(i=>document.getElementById(i)); els.forEach(e=>e.getAnimations().forEach(a=>a.cancel())); return els.map(e=>+getComputedStyle(e).opacity)`);
    expect('open stays open with its animations gone', held.every((o) => o === 1), held);
    // The next athlete opens in their own look.
    await t.key('ArrowRight'); await t.sleep(2200);
    const s = await state();
    expect('→ after a swap: the next athlete, in their own look', s.on.length === 1 && !/look=/.test(await shown()) && /from=/.test(s.start), [s.on, await shown()]);
    await t.key('Escape'); await t.sleep(1200);
    // A look pressed while the card is still flying in.
    await t.ev(`document.querySelectorAll('#carousel .card')[0].focus({preventScroll:true}); await new Promise(r=>setTimeout(r,900)); return 1`);
    await t.key('Enter'); await t.sleep(150); await press('portrait');
    expect('a look pressed during the opening still arrives', await until(async () => /look=portrait/.test(await shown()) && (await state()).frameOp > .98, 4000), await shown());
  }
  await t.key('Escape'); await t.sleep(1200);
  expect('closed again: nothing sits over the page', (await clear()) === 0, await clear());
  t.log('PROBLEMS ' + (problems.length ? problems.join(' | ') : 'none'));
};
