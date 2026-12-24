// The full sweep of 2026-12-23, every finding kept: odd page files, photos that can't be read or arrive late, colors
// that must stay readable, and the small things on small screens.
// node drive.js studio-hardening.js <studio.html?ex=jordan-bell as a file URL> <outDir> [w] [h] [port]. 1440x900, 390x844.
// Must print PROBLEMS none.
module.exports = async (t) => {
  const P = [], expect = (n, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + n + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) P.push(n); };
  const base = await t.ev(`return location.href.split('?')[0]`), phone = (await t.ev('return innerWidth')) < 800;
  const HELP = `window.W=(ms)=>new Promise(r=>setTimeout(r,ms)); window.st=Athlesite.studio.store;
    window.photo=async(w,h,name)=>{const c=document.createElement('canvas');c.width=w;c.height=h;const g=c.getContext('2d');g.fillStyle='#358';g.fillRect(0,0,w,h);const b=await new Promise(r=>c.toBlob(r,'image/jpeg'));return new File([b],name||w+'.jpg',{type:'image/jpeg'})};
    window.put=(i,files)=>{const d=new DataTransfer();files.forEach(f=>d.items.add(f));i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}))};
    window.pageFile=(slug,over)=>{const p=structuredClone(Athlesite.normalizeProfile(Athlesite.EXAMPLES[slug]));Object.assign(p.data,over||{});return new File([JSON.stringify({athlesite:'page',version:1,profile:p})],'x.athlesite.json',{type:'application/json'})};
    window.screen_=()=>document.querySelector('.screen:last-child');
    window.section=async(k)=>{const b=document.querySelector('.back');if(!b.hidden){b.click();await W(500)}document.querySelector('.sec-row[data-key='+k+'] .sec-open').click();await W(700)};
    window.said=()=>{const T=document.getElementById('toast');return T.hidden?'':T.textContent};`;
  const go = async (q, w = 2400) => { await t.send('Page.navigate', { url: base + q }); await t.sleep(w); await t.ev(HELP + 'return 1'); };
  await t.sleep(400); await t.ev(HELP + 'return 1');

  // — Odd values from a file never break a page, get a script in, or show as code —
  const odd = await t.ev(`const A=Athlesite, evil='"><img src=x onerror=1><script>1</scr'+'ipt>', BAD=[null,0,1e12,-5,true,{a:1},[1],[null,{}],evil,'red;}</sty'+'le><script>1</scr'+'ipt>','javascript:1','\\ud800x','a\\u0000b','constructor','__proto__','W'.repeat(4000)];
    const full=structuredClone(A.normalizeProfile(A.EXAMPLES['aaliyah-grant'])); Object.assign(full.data,{nilOpen:true,nilInterests:'x',nilOffers:['Posts'],nilPartners:['Shop'],nilAudience:[{label:'IG',value:'1K'}],profileLinks:[{url:'https://www.maxpreps.com/x'}],results:[{a:'100m',b:'11.2',c:'Meet',d:'1st',e:'x',pb:true}],resultColumns:['A'],custom:{title:'Mine',body:'Words'},highlightLinks:[{label:'Reel',url:'https://youtu.be/dQw4w9WgXcQ',poster:'assets/img/jordan-bell.webp'}]});
    const paths=[]; const walk=(o,p)=>{for(const k of Object.keys(o)){paths.push([...p,k]); if(o[k]&&typeof o[k]==='object') walk(o[k],[...p,k]);}}; walk(full,[]);
    const looks=Object.keys(A.LOOKS), out=[]; let n=0; const parse=(h)=>new DOMParser().parseFromString(h,'text/html'); const scripts={}; for(const l of looks){const p=structuredClone(full);p.design.look=l;p.design.palette='';p.design.type='';p.design.layout.cover='';scripts[l]=parse(A.renderSite(p,{intro:'never'})).querySelectorAll('script').length}
    for(const path of paths) for(let b=0;b<BAD.length;b++){ const raw=structuredClone(full); let o=raw; path.slice(0,-1).forEach(k=>o=o[k]); o[path.at(-1)]=structuredClone(BAD[b]); const at=path.join('.')+' #'+b; n++;
      try{ const p=A.normalizeProfile(raw); if(JSON.stringify(A.normalizeProfile(p))!==JSON.stringify(p)) out.push('unstable '+at); if(!(path[0]==='design'&&path[1]==='look')){p.design.look=looks[n%5]; if(path[1]!=='palette')p.design.palette='';}
        const d=parse(A.renderSite(p,{intro:'never'})); if(d.querySelectorAll('script').length>scripts[p.design.look]||[...d.querySelectorAll('*')].some(e=>[...e.attributes].some(a=>/^on/i.test(a.name)))||[...d.querySelectorAll('[href],[src]')].some(e=>/^\\s*(javascript|data:text)/i.test(e.getAttribute('href')||e.getAttribute('src')))) out.push('got in '+at);
        A.renderCard(p); d.querySelectorAll('script,style').forEach(e=>e.remove()); if(/\\[object|\\bundefined\\b|\\bNaN\\b/.test(d.body.textContent)) out.push('shows code '+at);
      }catch(e){ out.push(e.message.slice(0,50)+' '+at); } }
    return {n,out:out.slice(0,8),bad:out.length}`);
  expect(`${odd.n} odd values, one at a time: every page still renders, clean`, !odd.bad, odd);
  expect('half an emoji (a name cut at its limit) is dropped, a whole one kept', await t.ev(`const f=(v)=>Athlesite.normalizeProfile({data:{firstName:v}}).data.firstName; return f('Al\\ud83c')==='Al' && f('Al🏀')==='Al🏀'`), null);
  for (const q of ['?ex=constructor', '?ex=__proto__', '?start=1&account=0&look=constructor']) { await go(q, 1700); expect(`an odd address (${q}) opens normally`, await t.ev(`const A=Athlesite; return !!A.LOOKS[st.get().design.look] && !!document.querySelector('.sec-row') && ![A.LOOKS,A.SPORTS,A.SPORT_CATALOG,A.EXAMPLES,A.ATHLETES].some(x=>x['constructor']||x['toString']||x['__proto__'])`), await t.ev('return st.get().design.look')); }

  // — A photo that can't be used says so, wherever it was picked —
  await t.ev('localStorage.clear(); return 1'); await go('?start=1&account=0');
  await t.ev(`const c=()=>[...document.querySelectorAll('.fr .fr-step:not([aria-hidden])')].at(-1); c().querySelector('[data-v=pro]').click(); await W(500); const f=c().querySelector('form'); f.first.value='Sam'; f.dispatchEvent(new Event('input',{bubbles:true})); f.requestSubmit(); await W(500); c().querySelector('.fr-skip').click(); await W(500); c().querySelector('.fr-skip').click(); await W(500); put(c().querySelector('input[type=file]'),[new File([new Uint8Array(900)],'IMG_2041.HEIC',{type:'image/heic'})]); await W(700); return 1`);
  expect('setup: an iPhone photo this browser can’t open says what to do', /Couldn’t open “IMG_2041.HEIC”.*JPG/.test(await t.ev('return said()')), await t.ev('return said()'));
  await go('?ex=jordan-bell');
  await t.ev(`await section('gallery'); put(screen_().querySelector('input[type=file]'),[new File(['x'],'bad.jpg',{type:'image/jpeg'})]); await W(500); return 1`);
  expect('Gallery: says so too', /Couldn’t open “bad.jpg”/.test(await t.ev('return said()')), await t.ev('return said()'));
  await t.ev(`put(screen_().querySelector('input[type=file]'),[new File(['x'],'notes.txt',{type:'text/plain'})]); await W(400); return 1`);
  expect('a file that isn’t a photo is named as that', /“notes.txt” isn’t a photo/.test(await t.ev('return said()')), await t.ev('return said()'));
  await t.ev(`const o=indexedDB.open; IDBDatabase.prototype.__tx=IDBDatabase.prototype.transaction; IDBDatabase.prototype.transaction=function(s,m){ if(m==='readwrite') throw new DOMException('full','QuotaExceededError'); return this.__tx(s,m); }; put(screen_().querySelector('input[type=file]'),[await photo(900,900)]); await W(700); IDBDatabase.prototype.transaction=IDBDatabase.prototype.__tx; return 1`);
  expect('no room on the device: blames the device, not the photo', /couldn’t keep that photo/.test(await t.ev('return said()')), await t.ev('return said()'));

  // — The gallery's limit, and its small shapes —
  await t.ev(`const f=[]; for(let i=0;i<30;i++) f.push(await photo(300+i,400)); put(screen_().querySelector('input[type=file]'),f); for(let i=0;i<60&&st.get().data.gallery.length<24;i++) await W(150); await W(300); return 1`);
  const g = await t.ev(`const s=screen_(), c=[...s.querySelectorAll('.focus-pick .crop')].map(e=>{const r=e.getBoundingClientRect(), i=e.querySelector('img').getBoundingClientRect(); return [Math.round(r.width),Math.round(r.height),Math.round(i.width)]}); return {n:st.get().data.gallery.length, said:said(), add:!!s.querySelector('.gallery-edit>.file-btn').getClientRects().length, c, sw:s.scrollWidth, cw:s.clientWidth}`);
  expect('30 photos: 24 kept, the rest said, no more can be added', g.n === 24 && /holds 24 photos/.test(g.said) && !g.add, g);
  expect('“What stays in frame” shows two small shapes, and the tools don’t slide sideways', g.c.length === 2 && g.c.every(([w, h, i]) => w <= 201 && h > 40 && h < 140 && i === w) && g.sw <= g.cw, g);

  // — Photos that are ready late go where they were meant to, or nowhere —
  await t.ev(`await section('cover'); const i=screen_().querySelector('input[type=file]'); const big=await photo(5000,5000), small=await photo(1300,1300); put(i,[big]); put(i,[small]); await W(3500); return 1`);
  expect('two cover photos picked quickly: the last one wins', (await t.ev(`return (Athlesite.studio.photos.sizeOf(st.get().data.heroPhotoUrl)||{}).w`)) === 1300, await t.ev(`return Athlesite.studio.photos.sizeOf(st.get().data.heroPhotoUrl)`));
  await t.ev(`const v=(l)=>({label:l,url:'https://youtu.be/dQw4w9WgXcQ'}); st.commit(p=>{p.data.highlightLinks=[v('One'),v('Two')]},{kind:'content'}); await section('film'); const f=await photo(4000,4000); put(screen_().querySelectorAll('.poster-ctl input[type=file]')[1],[f]); st.commit(p=>{p.data.highlightLinks.reverse()},{kind:'content'}); await W(2500); return 1`);
  expect('a poster follows its video when the rows move meanwhile', (await t.ev(`return st.get().data.highlightLinks.map(x=>x.label+!!x.poster).join()`)) === 'Twotrue,Onefalse', await t.ev(`return st.get().data.highlightLinks`));
  await t.ev(`await section('cover'); const f=await photo(5000,5000), file=pageFile('imani-wallace'); put(screen_().querySelector('input[type=file]'),[f]); put(document.getElementById('open-file'),[file]); await W(3800); return 1`);
  const other = await t.ev(`const d=st.get().data; return [d.firstName,d.heroPhotoUrl,said()]`);
  expect('a photo picked for one athlete never lands on another athlete’s page', other[0] === 'Imani' && /imani-wallace/.test(other[1]) && /different page opened/.test(other[2]), other);
  await t.ev(`const a=pageFile('jordan-bell',{gallery:[]}), b=pageFile('maya-rodriguez'); const slow=a.text.bind(a); a.text=async()=>{await W(700); return slow()}; const i=document.getElementById('open-file'); const d=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'files'); Object.defineProperty(i,'files',{configurable:true,get:()=>[a],set(){}}); i.dispatchEvent(new Event('change')); Object.defineProperty(i,'files',{configurable:true,get:()=>[b],set(){}}); i.dispatchEvent(new Event('change')); delete i.files; await W(1600); return 1`);
  expect('two page files opened quickly: the last one wins', (await t.ev(`return st.get().data.firstName`)) === 'Maya', await t.ev(`return st.get().data.firstName`));

  // — Long tags, long names —
  const wide = await t.ev(`await section('nil'); st.commit(p=>{p.data.nilOpen=true;p.data.nilInterests='x';p.data.nilOffers=['Supercalifragilistic'.repeat(3)];p.data.nilPartners=['Expialidocious'.repeat(4)];p.data.firstName='Maximiliano-Alejandro';p.data.lastName='Papadopoulos-Christodoulou';p.design.hidden=[]},{kind:'content'}); await W(300); const s=screen_(), out=[]; if(s.scrollWidth>s.clientWidth) out.push('tools '+s.scrollWidth);
    const f=document.createElement('iframe'); f.style.cssText='position:fixed;left:0;top:0;width:320px;height:600px;border:0;z-index:99'; document.body.append(f); for(const l of Object.keys(Athlesite.LOOKS)){const p=structuredClone(st.get());p.design.look=l;p.design.palette='';p.design.type='';p.design.layout.cover=''; await new Promise(r=>{f.onload=r;f.srcdoc=Athlesite.renderSite(p,{intro:'never'})}); await Promise.race([f.contentDocument.fonts.ready,W(900)]); await W(480); const d=f.contentDocument.documentElement; if(d.scrollWidth>d.clientWidth+1) out.push(l+' '+d.scrollWidth);} f.remove(); return out`);
  expect('very long names and NIL tags never make a page or the tools slide sideways (320px, every look)', !wide.length, wide);

  // — Any color reads; Remix keeps what isn't its to change —
  const c = await t.ev(`const A=Athlesite, out=[]; const lum=h=>{const c=[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)/255).map(v=>v<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*c[0]+.7152*c[1]+.0722*c[2]}, cr=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)}; let s=7; const R=()=>(s=(s*16807)%2147483647)/2147483647; const b=A.normalizeProfile(A.EXAMPLES['jordan-bell']);
    for(const [l,L] of Object.entries(A.LOOKS)) for(const pal of L.palettes) for(let i=0;i<30;i++){const p=structuredClone(b);Object.assign(p.design,{look:l,palette:pal.id,accent:i<6?['#000000','#FFFFFF','#777777','#808080','#FFFF00','#0000FF'][i]:'#'+Math.floor(R()*16777216).toString(16).padStart(6,'0')});const v=Object.fromEntries(A.cardContext(p).vars.split(';').map(x=>x.slice(2).split(':')));const r=[cr(v['accent-text'],v.bg),cr(v['on-accent'],v.accent),cr(v.muted,v.bg)];if(Math.min(...r)<4.5) out.push([l,pal.id,p.design.accent,...r.map(x=>x.toFixed(2))].join(' '));} return out`);
  expect('any color an athlete picks: small words, buttons and notes all read (4.5:1)', !c.length, c.slice(0, 5));
  const rx = await t.ev(`const p=Athlesite.normalizeProfile(Athlesite.EXAMPLES['aaliyah-grant']); p.design.layout.shade=false; p.design.motion='calm'; let bad=[]; for(let i=1;i<300;i++){const d=Athlesite.normalizeProfile({data:p.data,design:Athlesite.remix(p,{changeLook:i%2===0,seed:i*7919})}).design; if(d.layout.shade!==false||d.motion!=='calm') bad.push(i); if(d.palette&&!Athlesite.LOOKS[d.look].palettes.some(x=>x.id===d.palette)) bad.push('palette '+i);} return bad`);
  expect('300 remixes: the photo’s shading and Motion stay as the athlete set them', !rx.length, rx.slice(0, 5));

  // — A damaged saved page opens the setup, with nothing flashing before it —
  await t.ev(`localStorage.setItem('athlesite-studio-v1','{not json'); return 1`); await t.send('Page.navigate', { url: base }); await t.sleep(1800);
  expect('a damaged saved page: straight to the setup', await t.ev(`return document.documentElement.classList.contains('fr-boot') && !!document.querySelector('.fr')`), null);
  t.log('PROBLEMS ' + (P.length ? P.join(' | ') : 'none'));
};
