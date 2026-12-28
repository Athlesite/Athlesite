// Film "Signature" (v1.15, Astra's Refined Signature): every look, only videos that play, nothing private in it, one quiet
// entrance, and the editor still reaching every row. Opened on studio.html; the pages themselves are drawn by site.html.
module.exports = async (t) => {
  const out = [], expect = (what, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + what + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) out.push(what); };
  const studio = await t.ev(`return location.href.split('?')[0]`), base = studio.replace('studio.html', 'site.html');
  const W = await t.ev('return innerWidth');
  const LOOKS = ['cinematic', 'editorial', 'highlight', 'portrait', 'prospect'];
  const LINKS = ['https://www.hudl.com/video/3/1/a?x=1&y=2', 'https://www.youtube.com/watch?v=abc', 'https://vimeo.com/77', 'https://film.myschool.org/clip'];
  /** Draws a page from Jordan's example, changed by `edit` (JS on p). */
  const show = async (edit, { view = 'adult', opts = '{intro:"never"}', wait = 700, url = '?ex=jordan-bell&intro=never&embed=1' } = {}) => {
    await t.send('Page.navigate', { url: base + url }); await t.sleep(250);
    for (let k = 0; k < 40 && !(await t.ev(`return !!(window.Athlesite&&Athlesite.renderSite&&Athlesite.EXAMPLES&&document.readyState==='complete')`)); k++) await t.sleep(120);
    await t.ev(`const A=Athlesite,L=${JSON.stringify(LINKS)};let p=A.normalizeProfile(A.EXAMPLES['jordan-bell']);p.design={...p.design,palette:'',type:'',hidden:[],layout:{...p.design.layout,cover:''}};
      const clips=(n,label)=>Array.from({length:n},(_,i)=>({label:label?label(i):'Clip number '+(i+1),url:L[i%4]}));p.data.highlightLinks=clips(4);${edit};
      ${view === 'raw' ? '' : `p=A.publicView(p,'${view}');`}const h=A.renderSite(p,${opts});document.open();document.write(h);document.close();return 1`);
    await t.sleep(wait); await t.ev('await document.fonts.ready;return 1');
  };
  const film = (x) => t.ev(`const F=document.getElementById('film'), T=F?[...F.querySelectorAll('.take')]:[];${x}`);

  // Every look, every count: laid out whole, each video its own link to exactly its address.
  for (const look of LOOKS) {
    const bad = [];
    for (const n of [1, 2, 8]) {
      await show(`p.design.look='${look}';p.data.highlightLinks=clips(${n},i=>i===0?'Junior year · Every catch, third-down conversion and red zone route from the conference semifinals':i===6?'':'Clip number '+(i+1))`, { wait: 350 });
      const r = await film(`const W=document.documentElement.clientWidth,box=e=>e.getBoundingClientRect(),a=box(F.querySelector('.art')),l=box(F.querySelector('.launch')),b=box(F.querySelector('.byline')),want=Array.from({length:${n}},(_,i)=>${JSON.stringify(LINKS)}[i%4]);
        return {n:T.length,links:T.every((x,i)=>x.tagName==='A'&&x.href===want[i]&&x.target==='_blank'&&/noopener/.test(x.rel)),wide:document.documentElement.scrollWidth<=W+1,inside:T.every(x=>box(x).left>=0&&box(x).right<=W+1),
          tall:T.every(x=>box(x).height>=44),cut:[...F.querySelectorAll('.work,h2')].every(x=>x.scrollWidth<=x.clientWidth+2),name:l.bottom<=b.top+4||l.right<=b.left||b.bottom<=l.top,count:F.querySelector('.strip>span').textContent,blank:T[6]?T[6].querySelector('.work').textContent:'Film 07',others:[...F.querySelectorAll('.destination')].every(d=>!/Watch on Video/.test(d.textContent))}`);
      if (r.n !== n || !r.links || !r.wide || !r.inside || !r.tall || !r.cut || !r.name || !r.others || r.blank !== 'Film 07' || r.count !== (n === 1 ? '1 video' : `${n} videos`)) bad.push([n, r]);
    }
    expect(`${look}: 1, 2 and 8 videos fit, each a link to its own address`, !bad.length, bad);
  }
  await t.shot('film');

  // Only what plays, and nothing that isn't public.
  await show(`p.data.highlightLinks=[{label:'No link yet',url:''},{label:'Bad',url:'javascript:alert(1)'},{label:'Plays',url:L[0],poster:'assets/img/jordan-bell-back.webp'}]`);
  expect('a published page shows only the video that plays, without its picture', await film(`return T.length===1&&/Plays/.test(T[0].textContent)&&!F.querySelector('img')&&!/No link yet|javascript:|jordan-bell-back/.test(F.outerHTML)`));
  await show(`p.data.highlightLinks=[{label:'No link yet',url:''}]`);
  expect('no video that plays: no section, no menu entry, no Watch button', await t.ev(`return !document.getElementById('film')&&!document.querySelector('a[href="#film"]')`));
  await show(`p.design.hidden=['film'];p.data.highlightLinks[0].label='SECRET-CLIP'`);
  expect('hiding Film takes it off the whole page', await t.ev(`return !document.getElementById('film')&&!document.documentElement.outerHTML.includes('SECRET-CLIP')`));
  await show(`p.data.lastName='Bellweather'`, { view: 'minor' });
  expect('an under-18 page signs its film with a first name and an initial', await film(`return F.querySelector('.byline').textContent==='Jordan B.'&&!document.documentElement.outerHTML.includes('Bellweather')`), await film(`return F&&F.querySelector('.byline').textContent`));
  await show(`p.data.firstName='<img src=x onerror=alert(1)>';p.data.lastName='"&Co';p.data.highlightLinks[0].label='<b>x</b>" onload="1'`);
  expect('names and titles with code in them stay text', await film(`return !F.querySelector('b,img')&&T.every(x=>!x.hasAttribute('onload'))&&F.querySelector('.byline').textContent.includes('<img')`));
  await show(`p.data.highlightLinks=clips(3).map(x=>({...x,url:x.url,poster:''}));p.design.layout.film='reel'`);
  expect('a page saved with the old cinema layout gets this one, and nothing pins', await film(`return T.length===3&&!document.querySelector('.reel')&&getComputedStyle(F).position==='relative'&&F.offsetHeight<innerHeight*2`));

  // Initials of every width stay on the artwork; someone with one name isn't left off-center.
  const marks = [];
  for (const look of LOOKS) for (const [f, l] of [['Mia', 'Wong'], ['Ian', 'Ito'], ['Madonna', '']]) {
    await show(`p.design.look='${look}';p.data.firstName='${f}';p.data.lastName='${l}'`, { opts: '{intro:"never"}', wait: 250, url: '?ex=jordan-bell&intro=never&embed=1&static=1' });
    const r = await film(`const a=F.querySelector('.art').getBoundingClientRect(),m=F.querySelector('.stamp').getBoundingClientRect(),p=F.querySelector('.launch').getBoundingClientRect();return [Math.round(m.right-a.right),Math.round(p.right-m.left)]`);
    if (r[0] > 2 || r[1] > 4) marks.push([look, f, l, r]);
  }
  expect('initials stay inside the artwork, clear of the play button', !marks.length, marks);

  // The entrance: once, and the link works while it plays. Calm only fades; Off and still pages just show it.
  const spy = `const h0=A.renderSite;A.renderSite=(...a)=>h0(...a).replace('<head>','<head><script>window.__a=[];const an=Element.prototype.animate;Element.prototype.animate=function(k,o){const a=an.call(this,k,o);if(this.closest("#film .art"))__a.push({k:JSON.stringify(k),end:a.effect.getComputedTiming().endTime,a});return a}<\\/script>');`;
  const see = `document.documentElement.style.scrollBehavior='auto';const Z=ms=>new Promise(r=>setTimeout(r,ms));F.scrollIntoView();await Z(1500);`;
  for (const look of LOOKS) {
    await show(`${spy}p.design.look='${look}'`);
    const r = await film(`const quiet=__a.length;${see}const n=__a.length,end=Math.max(...__a.map(x=>x.end));scrollTo(0,0);await Z(300);F.scrollIntoView();await Z(500);return {early:quiet,n,end,again:__a.length-n,faint:!!F.querySelector('.before-entry'),done:__a.every(x=>x.a.playState==='finished')}`);
    expect(`${look}: the artwork arrives once, in under a second`, r.n >= 1 && r.end <= (W > 700 ? 1000 : 340) && r.again === 0 && !r.faint && r.done, r);
  }
  await show(`${spy}p.design.motion='calm'`);
  expect('Calm: only a fade', await film(`${see}return __a.length>=1&&__a.length<=2&&__a.every(x=>!/translate|rotate|scale/.test(x.k))`), await film('return __a.map(x=>x.k)'));
  await show(`${spy}p.design.motion='off'`);
  expect('Off: simply there', await film(`${see}return __a.length===0&&!F.querySelector('.before-entry')`));
  await t.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await show(spy);
  expect('a visitor who asked for less motion gets none', await film(`${see}return __a.length===0&&!F.querySelector('.before-entry')`));
  await t.send('Emulation.setEmulatedMedia', { features: [] });
  await show(spy);
  expect('Tab reaches every video in order, with a clear outline', await (async () => { await film(`document.documentElement.style.scrollBehavior='auto';T[0].focus({focusVisible:true});return 1`); const seen = []; for (let i = 0; i < 4; i++) { seen.push(await film(`const e=document.activeElement;return [T.indexOf(e),parseFloat(getComputedStyle(e).outlineWidth)]`)); await t.key('Tab'); } return seen.every(([k, w], i) => k === i && w >= 3); })());

  // The invented examples have titles and no links: their videos show, say what they are, and never pretend to be links.
  await t.send('Page.navigate', { url: base + '?ex=aaliyah-grant&view=public&static=1' }); await t.sleep(1500);
  expect('an example page shows its videos as examples', await film(`return T.length===2&&T.every(x=>x.tagName==='DIV'&&/Example video/.test(x.textContent))&&!!document.querySelector('a[href="#film"]')`), await film(`return F&&F.textContent.slice(0,200)`));

  // The editor: an unfinished row stays on the page being edited, a picture shows there, and a click opens its row.
  await t.send('Page.navigate', { url: studio + '?ex=jordan-bell' }); await t.sleep(2600);
  const page = (x) => t.ev(`const f=[...document.querySelectorAll('iframe')].find(f=>f.classList.contains('is-front'))||document.querySelector('iframe');const doc=f.contentDocument,win=f.contentWindow;${x}`);
  await t.ev(`Athlesite.studio.store.commit(p=>{p.data.highlightLinks=[{label:'Still missing',url:''},{label:'Plays',url:'${LINKS[1]}',poster:'assets/img/jordan-bell-back.webp',x:.2,y:.9}]},{kind:'content'});return 1`); await t.sleep(1300);
  const ed = await page(`const T=[...doc.querySelectorAll('#film .take')];return {rows:T.map(x=>x.dataset.item),tags:T.map(x=>x.tagName).join(),say:T[1]&&T[1].textContent,img:!!T[0].querySelector('img'),focus:T[0].querySelector('img')&&T[0].querySelector('img').style.objectPosition,count:doc.querySelector('#film .strip>span').textContent}`);
  expect('while editing: the video that plays leads, the unfinished row waits below and says why', ed.rows.join() === 'highlightLinks:1,highlightLinks:0' && ed.tags === 'A,DIV' && /Add a link/.test(ed.say) && ed.count === '1 video', ed);
  expect('…and its picture keeps the spot the athlete tapped', ed.img && ed.focus === '20% 90%', ed);
  await t.ev(`Athlesite.studio.store.commit(p=>{p.data.highlightLinks=[]},{kind:'content'});return 1`); await t.sleep(1200);
  expect('no videos: the editor offers to add them', await page(`return /Add your film/.test((doc.querySelector('.studio-empty[data-section="film"]')||{}).textContent||'')`));
  t.log(out.length ? 'PROBLEMS ' + out.join(' | ') : 'PROBLEMS none');
};
