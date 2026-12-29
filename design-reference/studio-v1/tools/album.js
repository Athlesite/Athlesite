// Gallery "Album" (v1.16, Astra's design): every look and photo shape, nothing below it moves, whole photos in the viewer,
// one quiet entrance, nothing private in the public page, and the Studio reaching every photo. Opened on studio.html.
module.exports = async (t) => {
  const out = [], expect = (what, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + what + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) out.push(what); };
  const studio = await t.ev(`return location.href.split('?')[0]`), base = studio.replace('studio.html', 'site.html');
  const W = await t.ev('return innerWidth'), phone = W <= 700;
  const LOOKS = ['cinematic', 'editorial', 'highlight', 'portrait', 'prospect'];
  /** Jordan's page with these photos: t = tall, w = wide. */
  const show = async (mix, { look = 'editorial', edit = '', opts = '{intro:"never"}', url = '&static=1', view = '' } = {}) => {
    await t.send('Page.navigate', { url: base + '?ex=jordan-bell&intro=never&embed=1' + url }); await t.sleep(200);
    for (let k = 0; k < 40 && !(await t.ev(`return !!(window.Athlesite&&Athlesite.renderSite&&Athlesite.EXAMPLES&&document.readyState==='complete')`)); k++) await t.sleep(100);
    await t.ev(`const A=Athlesite;let p=A.normalizeProfile(A.EXAMPLES['jordan-bell']);p.design={...p.design,look:'${look}',palette:'',type:'',hidden:[],layout:{...p.design.layout,cover:'',gallery:''}};
      const T=['assets/img/marcus-hill.webp','assets/img/maya-rodriguez.webp','assets/img/tyler-brooks.webp'],D=['assets/img/jordan-bell-back.webp','assets/img/team-line.webp','assets/img/examples/dane-kovac-photo-1.webp'];
      p.data.gallery='${mix}'.split('').map((c,i)=>({src:(c==='t'?T:D)[i%3],alt:'Photo '+(i+1),caption:'Caption '+(i+1)}));${edit};
      ${view ? `p=A.publicView(p,'${view}');` : ''}const h=A.renderSite(p,${opts});document.open();document.write(h);document.close();return 1`);
    await t.sleep(350);
    await t.ev(`await document.fonts.ready;const g=document.querySelector('#gallery');if(g){scrollTo({top:g.offsetTop-70,behavior:'instant'});await Promise.race([Promise.all([...g.querySelectorAll('img')].map(i=>i.decode().catch(()=>{}))),new Promise(r=>setTimeout(r,1500))])}return 1`);
    await t.sleep(200);
  };
  const G = `const g=document.querySelector('#gallery'),wall=g.querySelector('.mounts'),cards=[...g.querySelectorAll('.mount')],Z=ms=>new Promise(r=>setTimeout(r,ms));`;

  // — Every look, with the shapes athletes really have —
  for (const look of LOOKS) {
    await show('twttwt', { look });
    const r = await t.ev(`${G} const H=()=>[Math.round(wall.getBoundingClientRect().height),document.documentElement.scrollHeight];const a=H(),seen=[];
      for(let i=0;i<6;i++){seen.push([cards[0].querySelector('.serial').textContent,wall.classList.contains('lead-tall'),...H()]);g.querySelector('.next').click();await Z(90)}
      const small=Math.min(...[...g.querySelectorAll('.serial,.printname,.browse')].map(e=>parseFloat(getComputedStyle(e).fontSize)));
      return {a,seen,over:document.documentElement.scrollWidth-document.documentElement.clientWidth,small,n:g.querySelectorAll('.mount').length}`);
    expect(`${look}: all six photos come to the front, in order, and the front print stands up for the tall ones`, r.seen.map((x) => x[0]).join() === '01,02,03,04,05,06' && r.seen.map((x) => (x[1] ? 't' : 'w')).join('') === 'twttwt', r.seen);
    expect(`${look}: the page never changes height (nothing below moves)`, r.seen.every((x) => Math.abs(x[2] - r.a[0]) <= 5 && Math.abs(x[3] - r.a[1]) <= 5), r);
    expect(`${look}: no sideways scroll, small text is at least 11px`, r.over <= 1 /* Highlight's own ticker, with or without a Gallery */ && r.small >= 11, r);
  }

  // — How many photos —
  for (const [mix, arrows] of [['t', false], ['w', false], ['tw', false], ['wt', false], ['tt', false], ['ttt', true], ['wwww', true], ['w'.repeat(24), true]]) {
    await show(mix, { look: 'cinematic' });
    const r = await t.ev(`${G} const top=cards.map(b=>{const l=b.querySelector('.printname'),r=l.getBoundingClientRect(),x=r.left+Math.min(r.width,l.scrollWidth)*.5,e=document.elementFromPoint(x,Math.min(innerHeight-1,r.top+r.height/2));return r.bottom>innerHeight||b.contains(e)});return {cards:cards.length,arrows:!!g.querySelector('.steps'),all:!g.querySelector('.browse').hidden,top}`);
    const max = phone ? 3 : 4, tabletTall = W > 700 && W <= 900 && mix[0] === 't';
    const want = Math.min(mix.length, tabletTall ? 3 : max);
    expect(`${mix.length > 4 ? '24 photos' : mix}: ${want} print(s), arrows and "View all" only when they do something, every name readable`, r.cards === want && r.arrows === arrows && r.all === (mix.length > want) && r.top.every(Boolean), r);
  }
  await show('', {});
  expect('no photos: no Gallery and nothing left of it', await t.ev(`return !document.querySelector('#gallery,.viewer,link[href*=album],script[src*=album]')`), 'found some');

  // — The opened photo —
  await show('twwtw', {});
  const v = await t.ev(`${G} const d=document.querySelector('dialog.viewer'),y=scrollY;cards[1].focus({preventScroll:true});cards[1].click();await Z(400);
    const im=d.querySelector('.fullscene img');const a={open:d.open,count:d.querySelector('.meter').textContent,cap:d.querySelector('.vnote').textContent,fit:getComputedStyle(im).objectFit,ok:im.naturalWidth>0,y:scrollY-y,min:Math.min(...[...d.querySelectorAll('.vbar button,.vfoot button')].map(b=>Math.min(b.offsetWidth||99,b.offsetHeight||99)))};
    return a`);
  expect('a photo opens whole, with its number and caption, and the page stays put', v.open && v.count === '02/05' && v.cap === 'Caption 2' && v.fit === 'contain' && v.ok && v.y === 0 && v.min >= 44, v);
  await t.key('ArrowRight'); await t.key('ArrowRight'); await t.key('ArrowRight'); await t.sleep(350);
  expect('the arrow keys turn the page', (await t.ev(`return document.querySelector('.viewer .meter').textContent`)) === '05/05', 'other');
  await t.key('Escape'); await t.sleep(200);
  const c = await t.ev(`${G} return {open:document.querySelector('.viewer').open,front:cards.map(b=>b.querySelector('.serial').textContent),focus:!!document.activeElement.closest('.mount'),scroll:getComputedStyle(document.documentElement).overflow}`);
  expect('Escape closes it; the photo they ended on is on the table, and focus is back on a print', !c.open && c.front.includes('05') && c.focus && c.scroll !== 'hidden', c);
  const all = await t.ev(`${G} g.querySelector('.browse').click();await Z(300);const d=document.querySelector('.viewer');const n=d.querySelectorAll('.mini').length,t=d.querySelector('.vlabel').textContent;d.querySelectorAll('.mini')[3].click();await Z(300);return [n,t,d.querySelector('.meter').textContent]`);
  expect('"View all" lists every photo and opens the one that’s picked', all[0] === 5 && all[1] === 'All photos (5)' && all[2] === '04/05', all);

  // — Text people type, photos that fail —
  await show('www', { edit: `p.data.gallery[0].caption='<img src=x onerror=window.__bad=1> & "quotes"';p.data.gallery[1].caption='';p.data.gallery[1].caption='A very long caption that nobody would ever want to read in one line of a small print'` });
  const odd = await t.ev(`${G} cards[2].querySelector('img').dispatchEvent(new Event('error'));await Z(50);return {bad:!!window.__bad,text:cards[0].querySelector('.printname').textContent,missing:g.querySelector('.fallback')?.textContent,wide:cards.every(b=>b.querySelector('.printname').getBoundingClientRect().width<=b.getBoundingClientRect().width+12)}`);
  expect('a caption is only ever text; a missing photo says so; a long caption stays on its print', !odd.bad && /onerror/.test(odd.text) && odd.missing === 'Photo unavailable' && odd.wide, odd);

  // — Movement —
  await show('wwww', { url: '' });
  const once = await t.ev(`${G} scrollTo({top:0,behavior:'instant'});await Z(300);scrollTo({top:g.offsetTop-70,behavior:'instant'});await Z(60);const first=document.getAnimations().filter(a=>a.effect.target&&g.contains(a.effect.target)).length;await Z(1200);scrollTo({top:0,behavior:'instant'});await Z(200);scrollTo({top:g.offsetTop-70,behavior:'instant'});await Z(80);const again=document.getAnimations().filter(a=>a.effect.target&&g.contains(a.effect.target)&&a.playState==='running').length;return [first,again,getComputedStyle(cards[0]).opacity,wall.className]`);
  expect('the prints arrive once at most, and are fully there afterwards', once[1] === 0 && once[2] === '1' && !/before-entry/.test(once[3]), once);
  await show('wwww', { url: '', edit: `p.design.motion='off'` });
  expect('Motion off: nothing moves', await t.ev(`${G} g.querySelector('.next').click();await Z(30);return !document.getAnimations().some(a=>g.contains(a.effect.target))&&cards[0].querySelectorAll('.scene').length===1`), 'moved');

  // — Private until the photo checks: nothing of it on a published page —
  for (const view of ['adult', 'minor']) {
    await show('ttt', { view, edit: `p.data.gallery[0].caption='GALLERY-SECRET'` });
    expect(`a published page (${view}) has nothing of the Gallery`, await t.ev(`return !/GALLERY-SECRET|id="gallery"|album\\.(css|js)/.test(document.documentElement.outerHTML)`), 'found some');
  }
  // — The athlete's own color stays readable on the print —
  const nums = await t.ev(`const A=Athlesite,C=A.color,bad=[];const P={cinematic:'#16191E',editorial:'#FFFCF4',highlight:'#19191A',portrait:'#FFFFFF',prospect:'#FFFFFF'};for(const l of Object.keys(P))for(const pal of A.LOOKS[l].palettes)for(const ac of ['','#FFFF00','#101010','#FF0000','#88AAFF']){const p=A.normalizeProfile(A.EXAMPLES['jordan-bell']);p.design={...p.design,look:l,palette:pal.id,accent:ac};const m=A.renderSite(p,{intro:'never'}).match(/--print-no:(#[0-9a-fA-F]{6})/);if(!m||C.contrast(m[1],P[l])<4.5)bad.push([l,pal.id,ac,m&&m[1]])}return bad`);
  expect('photo numbers read on the paper in every palette and with any color', !nums.length, nums.slice(0, 4));

  // — In the Studio —
  await t.send('Page.navigate', { url: studio + '?ex=jordan-bell' }); await t.sleep(3000);
  const S = `const st=Athlesite.studio.store,D=()=>st.get().data,Z=ms=>new Promise(r=>setTimeout(r,ms)),doc=()=>document.querySelector('.pv-frame.is-front').contentDocument,front=()=>[...doc().querySelectorAll('#gallery .mount')].map(b=>b.dataset.item);`;
  const s1 = await t.ev(`${S} st.commit(p=>{p.data.gallery=['assets/img/marcus-hill.webp','assets/img/team-line.webp','assets/img/tyler-brooks.webp','assets/img/jordan-bell-back.webp','assets/img/maya-rodriguez.webp','assets/img/examples/dane-kovac-photo-1.webp','assets/img/jordan-bell.webp'].map((src,i)=>({src,alt:'',caption:'Shot '+(i+1)}));p.design.layout.gallery='strip'},{kind:'content'});await Z(1500);
    doc().querySelector('#gallery .next').click();await Z(400);doc().querySelector('#gallery .next').click();await Z(500);const a=front();doc().querySelector('#gallery .mount').click();await Z(900);const f=document.activeElement,key=(f.closest('[data-key]')||f).dataset.key||f.getAttribute('data-path')||f.value;
    st.commit(p=>{p.data.gallery[2].caption='Changed'},{kind:'content'});await Z(1500);return {a,value:f.value,after:front(),cap:doc().querySelector('#gallery .printname').textContent,dlg:doc().querySelector('.viewer').open,look:doc().querySelector('#gallery').className}`);
  expect('an old Strip layout is the Album now', /album/.test(s1.look), s1);
  expect('the arrows flip photos; clicking one opens that photo’s row, not the viewer', s1.a[0] === 'gallery:2' && s1.value === 'Shot 3' && !s1.dlg, s1);
  expect('editing it keeps it in front', s1.after[0] === 'gallery:2' && s1.cap === 'Changed', s1);
  const undo = await t.ev(`${S} st.commit(p=>{p.data.gallery[6].caption='Seven'},{kind:'content'});await Z(1300);doc().querySelector('#gallery').dispatchEvent(new CustomEvent('album:lead',{detail:'gallery:0'}));await Z(200);const was=front();const b=document.querySelector('[aria-label^="Undo"]');b.click();await Z(1700);return [was,front(),D().gallery[6].caption]`);
  // (On phones the tools cover the page, so Undo says what it undid instead.)
  expect('Undo of a photo that isn’t showing brings it onto the page', undo[2] === 'Shot 7' && (W <= 820 || undo[1].includes('gallery:6')), undo);
  await t.ev(`${S} doc().querySelector('#gallery').dispatchEvent(new CustomEvent('album:lead',{detail:'gallery:0'}));return 1`);
  if (phone) await t.ev(`document.querySelector('[data-fieldkey="data.gallery.5.caption"] input').scrollIntoView({block:'center'});return 1`);
  await t.sleep(200);
  await t.clickSel('[data-fieldkey="data.gallery.5.caption"] input'); await t.sleep(400);
  const work = [await t.ev(`${S} return front()`)];
  await t.send('Input.insertText', { text: ' typed' }); await t.sleep(1500);
  work.push(...await t.ev(`${S} return [front(),doc().querySelector('#gallery [data-item="gallery:5"] .printname')?.textContent]`));
  expect('typing a caption in the tools shows that photo on the page', work[0].includes('gallery:5') && /typed/.test(work[2]), work);
  const gap = await t.ev(`${S} st.commit(p=>{p.data.gallery.splice(1,0,{src:'',alt:'',caption:'No photo yet'})},{kind:'content'});await Z(1400);doc().querySelector('#gallery').dispatchEvent(new CustomEvent('album:lead',{detail:'gallery:0'}));await Z(150);return front()`);
  expect('a row without a photo doesn’t shift the others onto the wrong row', gap[0] === 'gallery:0' && gap[1] === 'gallery:2', gap);

  t.log(out.length ? 'PROBLEMS ' + out.join(' | ') : 'PROBLEMS none');
};
