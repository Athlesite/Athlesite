// Gallery "Folio" (v1.14): it never moves the page for anyone, takes about half the scrolling, has arrows and keys,
// and an opened photo shows whole. Opened on studio.html at 1440×900 (pinned) and 390×844 (two across).
module.exports = async (t) => {
  const out = [], expect = (what, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + what + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) out.push(what); };
  const base = (await t.ev(`return location.href.split('?')[0]`)).replace('studio.html', 'site.html');
  const W = await t.ev('return innerWidth'), H = await t.ev('return innerHeight'), phone = W < 641, stacked = W < 768 || W < H;
  const NAMES = ['Friday night, week 9', 'Senior night', 'Indoor season', 'Morning skate with the whole team before school', 'Rounding the bend', 'Off the blocks', 'Chalk', 'Takedown', ''];
  const SRC = ['jordan-bell-photo-2', 'imani-wallace-photo-3', 'dane-kovac-photo-1', 'liam-kowalski-photo-2', 'imani-wallace-photo-1', 'grace-nakamura-photo-1', 'dane-kovac-photo-3', 'mateo-ruiz-photo-2', 'rhys-calloway-photo-1'];
  const show = async (look = 'cinematic', n = 9, extra = '') => {
    await t.send('Page.navigate', { url: base + '?ex=jordan-bell&intro=never&embed=1' }); await t.sleep(300);
    for (let k = 0; k < 40 && !(await t.ev(`return !!(window.Athlesite&&Athlesite.renderSite&&Athlesite.EXAMPLES&&document.readyState==='complete')`)); k++) await t.sleep(150);
    await t.ev(`const A=Athlesite,p=A.normalizeProfile(A.EXAMPLES['jordan-bell']); p.design={...p.design,look:'${look}',palette:'',type:'',layout:{gallery:'folio'},hidden:[]}; const N=${JSON.stringify(NAMES)},S=${JSON.stringify(SRC)};
      p.data.gallery=S.slice(0,${n}).map((s,i)=>({src:'assets/img/examples/'+s+'.webp',caption:N[i],alt:'Test photo '+(i+1),...(i===2?{x:.2,y:.3}:{})})); ${extra}
      const h=A.renderSite(p,{intro:'never'}); document.open(); document.write(h); document.close(); return 1`);
    await t.sleep(1100);
  };
  const S = `const Z=ms=>new Promise(r=>setTimeout(r,ms)), F=document.querySelector('.folio'), slots=[...F.querySelectorAll('.folio-slot')];
    const top=F.getBoundingClientRect().top+scrollY, step=innerHeight*(innerWidth<768||innerWidth<=innerHeight?.3:.35), at=()=>+F.querySelector('.folio-at').textContent, lit=()=>[F.querySelectorAll('.folio-slot.is-current').length,F.querySelectorAll('.folio-row.is-current').length];
    const rest=async()=>{let a;do{a=scrollY;await Z(140)}while(a!==scrollY);for(let k=0,y;k<30;k++){y=slots[0].style.transform;await Z(120);if(y===slots[0].style.transform)break}await Z(300)};`;
  const ev = (x) => t.ev(S + x);

  await show();
  if (!phone) {
    const tall = await ev('return (F.offsetHeight-innerHeight)/innerHeight');
    expect('nine photos take under three screens of scrolling', tall < 3 && tall > 2, tall);
    const still = await ev(`const r=[]; for(const k of [1.3,2.5,4.45,6.6]){scrollTo({top:top+k*step,behavior:'instant'});const a=scrollY;await Z(1100);r.push([k,scrollY-a,...lit(),at()])} return r`);
    expect('wherever the scroll stops, the page stays there', still.every((r) => r[1] === 0), still);
    expect('…and exactly one photo and one name are lit', still.every((r) => r[2] === 1 && r[3] === 1), still);
    const names = await ev(`scrollTo({top:top+2.5*step,behavior:'instant'}); await Z(900); return [...F.querySelectorAll('.folio-row')].map(e=>+getComputedStyle(e).opacity).filter(o=>o>.9).length`);
    const cut = await ev(`const e=F.querySelectorAll('.folio-t')[0]; return e.scrollWidth-e.clientWidth`);
    expect('an ordinary name isn’t cut short', cut <= 1, cut);
    expect('stopped right between two, one name still stands out', names === 1, names);
    await t.shot('between');
    const half = await ev(`const c=F.querySelector('.folio-row.is-current').getBoundingClientRect(), T=F.querySelector('.folio-titles').getBoundingClientRect(), p=F.querySelector('.is-current .folio-open').getBoundingClientRect(); return {name:c.bottom<=T.bottom+1&&c.top>=T.top-1, photo:p.right<=innerWidth&&(${stacked}||p.left>=T.right-1)}`);
    expect('…with that name whole, and the photo clear of the names and the edge', half.name && half.photo, half);
    const way = await ev(`const y=()=>[slots[3].getBoundingClientRect().top,F.querySelectorAll('.folio-row')[3].getBoundingClientRect().top]; scrollTo({top:top+2.6*step,behavior:'instant'}); await Z(900); const a=y(); scrollTo({top:top+3.4*step,behavior:'instant'}); await Z(900); const b=y(); return [b[0]-a[0],b[1]-a[1]]`);
    expect('scrolling down moves the photos and the names up', way[0] < -20 && way[1] < -5, way);
    // Arrows and keys, one at a time and mashed.
    await ev(`scrollTo({top:top,behavior:'instant'}); await Z(700); return 1`);
    expect('on the first photo, Previous is off and Next is on', (await ev(`return [...F.querySelectorAll('.folio-step')].map(b=>b.getAttribute('aria-disabled')).join()`)) === 'true,false');
    await t.shot('first');
    await t.clickSel('.folio-step[data-dir="1"]'); await ev('await rest(); return 1');
    expect('the Next arrow goes one photo on', (await ev('return at()')) === 2, await ev('return at()'));
    await t.key('ArrowRight'); await ev('await rest(); return 1');
    expect('the right arrow key goes one more', (await ev('return at()')) === 3, await ev('return at()'));
    for (let i = 0; i < 4; i++) { await t.key('ArrowRight'); await t.sleep(70); }
    await ev('await rest(); return 1');
    expect('four quick presses go four photos on', (await ev('return at()')) === 7, await ev('return at()'));
    await t.key('ArrowLeft'); await ev('await rest(); return 1');
    expect('the left arrow key goes back', (await ev('return at()')) === 6, await ev('return at()'));
    await ev(`scrollTo({top:top+8*step,behavior:'instant'}); await Z(700); return 1`);
    const end = await ev('return scrollY'); await t.key('ArrowRight'); await t.sleep(700);
    expect('past the last photo a key does nothing', (await ev('return scrollY')) === end, [end, await ev('return scrollY')]);
    await ev(`scrollTo({top:0,behavior:'instant'}); await Z(500); return 1`); await t.key('ArrowRight'); await t.sleep(600);
    expect('away from the photos the keys are left alone', (await ev('return scrollY')) === 0);
    // A neighbour clicked with the mouse comes to the middle; it doesn't jump and open.
    await ev(`scrollTo({top:top+3*step,behavior:'instant'}); await rest(); return 1`);
    for (const way of stacked ? [1] : [1, -1]) { // the one below, then the one above (narrow: the names cover the one above)
      const to = (await ev('return at()')) - 1 + way, want = to + 1;
      const nb = await ev(`const r=slots[${to}].getBoundingClientRect(), x=r.left+r.width/2; for(let y=Math.max(4,r.top+4);y<Math.min(innerHeight-4,r.bottom);y+=6){const h=document.elementFromPoint(x,y);if(h&&slots[${to}].contains(h))return {x,y}} return null`);
      if (!nb) { expect('photo ' + want + ' beside the current one can be clicked', false, nb); continue; }
      await t.click(nb.x, nb.y); await ev('await rest(); return 1');
      const got = await ev(`return [at(),!!document.querySelector('.folio-detail')].join()`);
      expect(`clicking photo ${want} beside the current one brings it to the middle, unopened`, got === want + ',false', got);
    }
    // Tab: the focused photo is on screen.
    const tab = await ev(`scrollTo({top:top,behavior:'instant'}); await Z(600); F.querySelectorAll('.folio-step')[1].focus(); return 1`);
    for (let i = 0; i < 3; i++) { await t.key('Tab'); await t.sleep(300); }
    await t.sleep(700);
    const foc = await ev(`const b=document.activeElement, r=b.getBoundingClientRect(); return [b.dataset.i, at(), r.top>=0&&r.bottom<=innerHeight]`);
    expect('Tab brings each photo to the middle', foc[0] === '2' && foc[1] === 3 && foc[2], [tab, foc]);
  } else {
    const p = await ev(`const g=F.getBoundingClientRect(), w=slots.map(s=>Math.round(s.getBoundingClientRect().width)); return {screens:g.height/innerHeight, w, live:F.classList.contains('is-live'), bar:getComputedStyle(F.querySelector('.folio-bar')).display, wide:document.documentElement.scrollWidth-innerWidth}`);
    expect('phones: nothing pins, two photos across, the odd one full width', !p.live && p.bar === 'none' && p.w[0] > p.w[1] * 1.9 && p.w[1] === p.w[2] && p.wide < 1, p);
    expect('phones: nine photos take well under three screens', p.screens < 2.8, p.screens);
    await ev(`F.scrollIntoView({block:'start',behavior:'instant'}); await Z(900); return 1`); await t.shot('grid');
  }

  // Opened: every photo whole, in its own shape, inside the screen and clear of the words.
  await ev(`scrollTo({top:top,behavior:'instant'}); await Z(800); return 1`);
  const opened = async (i) => { if (phone) await ev(`slots[${i}].scrollIntoView({block:'center',behavior:'instant'}); await Z(200); return 1`); await t.clickSel(`.folio-slot:nth-of-type(${i + 1}) .folio-open`); await t.sleep(130); await t.shot('open-mid'); await t.sleep(1300); };
  await opened(0);
  const D = `const b=document.querySelector('.folio-detail'), f=b.querySelector('.folio-detail-frame'), m=f.querySelector('img'), r=f.getBoundingClientRect(), w=b.querySelector('.folio-detail-words').getBoundingClientRect();`;
  const shapes = [], order = [], tops = new Set();
  for (let i = 0; i < 9; i++) {
    await t.sleep(420);
    const s = await ev(D + `return {no:b.querySelector('.folio-detail-no').textContent, off:Math.abs(r.width/r.height-m.naturalWidth/m.naturalHeight), src:m.src===slots[${i}].querySelector('img').src, fits:r.left>=0&&r.right<=innerWidth+1&&(${stacked}||(r.top>=0&&r.bottom<=innerHeight)), clear:${stacked}?w.bottom<=r.top+1:w.right<=r.left&&w.top>=b.querySelector('.folio-detail-back').getBoundingClientRect().bottom&&b.querySelector('.folio-step').getBoundingClientRect().bottom<=innerHeight, wide:b.scrollWidth-b.clientWidth, arrow:Math.round(b.querySelector('.folio-step').getBoundingClientRect().top)}`);
    tops.add(s.arrow);
    order.push(s.no); if (s.off > .02 || !s.src || !s.fits || !s.clear || s.wide > 1) shapes.push([i, s]);
    if (i === 0 || i === 3 || i === 2) await t.shot('opened-' + i);
    if (i < 8) await t.key('ArrowRight');
  }
  expect('opened, each photo is whole, on screen and clear of the words', !shapes.length, shapes);
  expect('the arrows stay in one place whatever the title', tops.size === 1, [...tops]);
  expect('the keys go through all of them in order', order.join() === [1, 2, 3, 4, 5, 6, 7, 8, 9].map((k) => `0${k} / 09`).join(), order);
  await t.key('ArrowRight'); await t.sleep(400);
  expect('it stops at the last one', (await ev(D + `return b.querySelector('.folio-detail-no').textContent`)) === '09 / 09');
  await t.clickSel('.folio-detail .folio-step[data-dir="-1"]'); await t.sleep(500);
  if (phone) {
    const c = await ev(D + `return {x:r.left+r.width/2,y:Math.min(innerHeight-40,r.top+80)}`);
    const touch = async (type, x, y) => t.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await touch('touchStart', c.x - 60, c.y); for (let k = 1; k < 6; k++) await touch('touchMove', c.x - 60 + k * 26, c.y + k); await touch('touchEnd'); await t.sleep(500);
    expect('a sideways swipe goes to the photo before', (await ev(D + `return b.querySelector('.folio-detail-no').textContent`)) === '07 / 09', await ev(D + `return b.querySelector('.folio-detail-no').textContent`));
  } else await t.key('ArrowLeft');
  await t.sleep(500);
  const trap = []; for (let i = 0; i < 6; i++) { await t.key('Tab'); trap.push(await ev(`return !!document.activeElement.closest('.folio-detail')`)); }
  expect('Tab stays inside the opened photo', trap.every(Boolean), trap);
  await t.key('Escape'); await t.sleep(1300);
  const shut = await ev(`const s=slots[6], r=s.getBoundingClientRect(); return {gone:!document.querySelector('.folio-detail'), lock:document.documentElement.classList.contains('folio-open'), focus:document.activeElement.dataset.i, seen:r.top>=-1&&r.bottom<=innerHeight+1, hidden:slots.filter(x=>x.style.visibility==='hidden').length}`);
  expect('closing lands on the photo you ended on, all of them back', shut.gone && !shut.lock && shut.focus === '6' && shut.seen && !shut.hidden, shut);

  // Photo styles reach these photos too, and only the photo.
  const tint = await (async () => { await show('cinematic', 5, `p.design.photo='mono';`); const a = await ev(`return [getComputedStyle(slots[1].querySelector('img')).filter]`); await show('cinematic', 5, `p.design.photo='duotone';`); return a.concat(await ev(`return [getComputedStyle(slots[1].querySelector('.folio-open'),'::after').mixBlendMode]`)); })();
  expect('black and white, and duotone, reach the Folio', /grayscale/.test(tint[0]) && tint[1] === 'color', tint);
  // Every look, with the fewest photos.
  const bad = [];
  for (const l of ['cinematic', 'editorial', 'highlight', 'portrait', 'prospect']) {
    await show(l, 3);
    const r = await ev(`scrollTo({top:top+(${phone}?0:step),behavior:'instant'}); await Z(1000); const bar=F.querySelector('.folio-bar').getBoundingClientRect(), T=F.querySelector('.folio-titles').getBoundingClientRect(); return {wide:document.documentElement.scrollWidth-innerWidth, bar:${phone}||(bar.bottom<=innerHeight&&bar.top>=T.bottom-26), at:${phone}?2:at()}`);
    if (r.wide > 0 || !r.bar || r.at !== 2) bad.push([l, r]);
    await t.shot('look-' + l);
  }
  expect('it fits in all five looks with three photos', !bad.length, bad);
  t.log('PROBLEMS ' + (out.length ? out.join('; ') : 'none'));
};
