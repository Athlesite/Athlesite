// v1.15: "Not public yet" is said where it matters (rows, Preview, Publish), and a photo can be dropped or pasted anywhere.
// Opened on studio.html?ex=jordan-bell at 1440×900 and 390×844. Drops are real DragEvents with real files in them.
module.exports = async (t) => {
  const out = [], expect = (what, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + what + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) out.push(what); };
  const phone = (await t.ev('return innerWidth')) < 800;
  const H = `const st=Athlesite.studio.store, Z=ms=>new Promise(r=>setTimeout(r,ms)), q=s=>document.querySelector(s);
    const until=async f=>{for(let k=0;k<60;k++){if(f())return true;await Z(100)}return false};
    const photo=async(w=1300,h=900,name='p.png',color='#c33')=>{const c=document.createElement('canvas');c.width=w;c.height=h;const g=c.getContext('2d');g.fillStyle=color;g.fillRect(0,0,w,h);return new File([await new Promise(r=>c.toBlob(r))],name,{type:'image/png'})};
    const bag=files=>{const d=new DataTransfer();files.forEach(f=>d.items.add(f));return d};
    const frame=()=>q('.pv-frame.is-front'), doc=()=>frame().contentDocument;
    const drag=(el,type,dt)=>{const w=el.ownerDocument.defaultView,e=new w.DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt});el.dispatchEvent(e);return e.defaultPrevented};
    const label=()=>{const s=doc().querySelector('.studio-drop span');return s?s.textContent:''}, note=()=>{const n=q('.drop-note');return n.hidden?'':n.textContent}, toast=()=>q('#toast').hidden?'':q('#toast').textContent;
    const go=async k=>{const b=q('.back');if(b&&!b.hidden){b.click();await Z(500)}if(k){q('.sec-row[data-key='+k+'] .sec-open').click();await Z(700)}};
    const D=()=>st.get().data;`;
  const ev = (x) => t.ev(H + x);
  const at = async (sel) => ev(`await until(()=>doc()&&doc().querySelector(${JSON.stringify(sel)})); return !!doc().querySelector(${JSON.stringify(sel)})`);
  if (phone) await t.ev(`const b=document.querySelector('.reveal-card button'); if(b) b.click(); return 1`);
  await t.sleep(600);

  // — Not public yet —
  const rows = await ev(`await go(); return [...document.querySelectorAll('.sec-row')].map(r=>[r.dataset.key,!!r.querySelector('.sec-lock'),(r.querySelector('.sec-lock')||{}).textContent||'',!!(r.querySelector('.eye')&&!r.querySelector('.eye').hidden),r.querySelector('.sec-name').scrollWidth<=r.querySelector('.sec-name').clientWidth+1])`);
  const priv = rows.filter((r) => r[1]), pub = rows.filter((r) => !r[1] && r[0] !== 'cover');
  expect('sections that aren’t public say so and have no eye', priv.length === 1 && priv[0][0] === 'gallery' && priv.every((r) => r[2] === 'Not public yet' && !r[3]), rows);
  expect('public sections keep their eye', pub.length > 0 && pub.every((r) => r[3]), pub);
  await t.shot('rows');
  const back = await ev(`st.commit(p=>{p.design.hidden.push('gallery')},{kind:'sections'}); await Z(300); const e=q('.sec-row[data-key=gallery] .eye'), was=!e.hidden, said=e.getAttribute('aria-label'); e.focus(); e.click(); await Z(300); return [was,said,st.get().design.hidden.includes('gallery'),e.hidden,document.activeElement.className]`);
  expect('one hidden earlier can still be brought back', back[0] && /^Show .* while you edit$/.test(back[1]) && !back[2] && back[3] && /sec-open/.test(back[4]), back);
  const screen = await ev(`await go('gallery'); const n=q('.screen:last-child .private-note').textContent, b=[...document.querySelectorAll('.screen:last-child .switch')].filter(s=>/while I edit/.test(s.textContent)&&s.getClientRects().length).length; await go(); return [n,b]`);
  expect('its screen says the same, with no switch that seems to publish it', /^Not public yet/.test(screen[0]) && screen[1] === 0, screen);

  // — Preview says what's missing —
  const mode = (v) => ev(phone ? `q('.dock [data-tab=${v === 'visitor' ? 'preview' : 'page'}]').click(); await Z(1500); return 1` : `q('#mode-slot [data-v=${v}]').click(); await Z(1300); return 1`);
  await mode('visitor');
  const left = await ev(`const l=q('.pv-left'), b=q('.pv-left-btn'), v=q('.pv-viewport').getBoundingClientRect(), r=l.getBoundingClientRect(); return {words:l.textContent, seen:l.getClientRects().length>0, under:v.top>=r.bottom-1, btn:b.getClientRects().length>0, toast:toast(), clash:(()=>{if(!b.getClientRects().length)return false;const a=b.getBoundingClientRect(),s=q('.pv-size .seg').getBoundingClientRect();return a.left<s.right||a.right>innerWidth})()}`);
  await t.shot('preview');
  expect('Preview names what it leaves out', /Not public yet, so visitors won’t see: gallery/.test(left.words) && /contact details never show/.test(left.words), left);
  expect(phone ? 'phones: said once, and again from “What’s missing?”' : 'computers: a line above the page, not on it', phone ? left.btn && /Not public yet/.test(left.toast) && !left.clash : left.seen && left.under && !left.btn, left);
  if (!phone) { // dropping in Preview never replaces the page with the file
    const v = await ev(`const b=doc().body, dt=bag([await photo()]), was=D().heroPhotoUrl; const caught=drag(b,'dragover',dt); const l=label(); drag(b,'drop',dt); await Z(700); return [caught,l,D().heroPhotoUrl===was,toast()]`);
    expect('a photo dropped in Preview is caught, and says to go back to Edit', v[0] && /Edit/.test(v[1]) && v[2] && /Edit/.test(v[3]), v);
  }
  await mode('edit');
  expect('…and Edit doesn’t show the line', (await ev(`return q('.pv-left').getClientRects().length`)) === 0);

  // — Photos: on the page itself —
  await at('[data-studio-pick=cover]');
  const cover = await ev(`const dt=bag([await photo()]), was=D().heroPhotoUrl, el=doc().querySelector('[data-studio-pick=cover] h1')||doc().querySelector('[data-studio-pick=cover]'); drag(el,'dragover',dt); const l=label(); return [l,was]`);
  if (!phone) await t.shot('over-cover');
  const c2 = await ev(`const was=D().heroPhotoUrl, el=doc().querySelector('[data-studio-pick=cover]'); drag(el,'drop',bag([await photo()])); await until(()=>D().heroPhotoUrl!==was); return [D().heroPhotoUrl.slice(0,4),label(),toast()]`);
  expect('dropped on the cover, it becomes the cover, and the page said so first', /replace your cover/.test(cover[0]) && c2[0] === 'idb:' && c2[1] === '' && /cover photo now/.test(c2[2]), [cover, c2]);
  const undo = await ev(`st.undo(); await Z(300); return D().heroPhotoUrl.slice(0,4)`);
  expect('Undo brings the old cover back', undo !== 'idb:', undo);
  await at('[data-item^="gallery:"]');
  const swap = await ev(`st.commit(p=>{p.data.gallery[1].caption='Senior night';p.data.gallery[1].x=.1;p.data.gallery[1].y=.2},{kind:'content'}); await Z(1200); const el=()=>doc().querySelector('[data-item="gallery:1"]'), n=D().gallery.length, dt=bag([await photo()]); drag(el(),'dragover',dt); const l=label(); drag(el(),'drop',dt); await until(()=>D().gallery[1].src.startsWith('idb:')); const g=D().gallery[1]; return [l,D().gallery.length===n,g.src.slice(0,4),g.caption,g.x!==.1||g.y!==.2,toast()]`);
  expect('dropped on a gallery photo, it takes that place and keeps the caption', /swap/.test(swap[0]) && swap[1] && swap[2] === 'idb:' && swap[3] === 'Senior night' && swap[4] && /isn’t public yet/.test(swap[5]), swap);
  const many = await ev(`await Z(1400); const dt=bag([await photo(),await photo(900,1300),await photo(1200,1200)]), n=D().gallery.length, el=doc().querySelector('[data-studio-pick=gallery]'); drag(el,'dragover',dt); const l=label(); drag(el,'drop',dt); await until(()=>D().gallery.length===n+3); return [l,D().gallery.length-n,toast()]`);
  expect('three at once are all added to the Gallery', /add 3 photos/.test(many[0]) && many[1] === 3 && /3 photos/.test(many[2]), many);
  await at('[data-item="highlightLinks:1"]');
  const video = await ev(`await Z(1400); const dt=bag([await photo()]), el=doc().querySelector('[data-studio-pick=film] [data-item="highlightLinks:1"]'); if(!el) return 'no video on the page'; drag(el,'dragover',dt); const l=label(); drag(el,'drop',dt); await until(()=>D().highlightLinks[1].poster); return [l,(D().highlightLinks[1].poster||'').slice(0,4),(D().highlightLinks[0].poster||'').slice(0,4),toast()]`);
  expect('dropped on a video, it’s that video’s picture and no other’s', video[1] === 'idb:' && video[2] !== 'idb:' && /Drop to put it on/.test(video[0]), video);
  const story = await ev(`await Z(1400); const f0=await photo(); drag(doc().querySelector('[data-studio-pick=story]'),'dragover',bag([f0])); const a=label(); st.commit(p=>{p.data.heroPhotoUrl=''},{kind:'content'}); await Z(1200); drag(doc().querySelector('[data-studio-pick=story]'),'dragover',bag([await photo()])); const b=label(); await Z(700); const gone=label(); st.undo(); await Z(500); return [a,b,gone]`);
  expect('on a section without photos: the cover if it’s missing, else the Gallery; the hint goes away by itself', /Gallery/.test(story[0]) && /cover/.test(story[1]) && story[2] === '', story);

  // — From the tools —
  if (!phone) {
    const row = await ev(`await go(); const r=q('.sec-row[data-key=gallery]'), n=D().gallery.length, dt=bag([await photo()]); drag(r,'dragover',dt); const a=[note(),r.classList.contains('is-drop')]; drag(r,'drop',dt); await until(()=>D().gallery.length===n+1); return [...a,D().gallery.length-n,note(),r.classList.contains('is-drop')]`);
    expect('a row in the list takes a photo too', /Gallery/.test(row[0]) && row[1] && row[2] === 1 && row[3] === '' && !row[4], row);
    const vrow = await ev(`await go('film'); const r=document.querySelectorAll('.screen:last-child .list-row')[0], dt=bag([await photo()]); drag(r,'dragover',dt); const on=r.classList.contains('is-drop'); drag(r,'drop',dt); await until(()=>(D().highlightLinks[0].poster||'').startsWith('idb:')); return [on,(D().highlightLinks[0].poster||'').slice(0,4)]`);
    expect('so does a video’s row in Film', vrow[0] && vrow[1] === 'idb:', vrow);
    const between = await ev(`const h=q('.panel-head'), was=JSON.stringify(D()), dt=bag([await photo()]); drag(h,'dragover',dt); const a=note(); drag(h,'drop',dt); await Z(600); return [a,JSON.stringify(D())===was,toast()]`);
    expect('beside the videos it asks which one, and changes nothing', /one of your videos/.test(between[0]) && between[1] && /one of your videos/.test(between[2]), between);
  }
  // — Paste —
  const paste = (el, files, text) => `const cb=bag(${files}); ${text ? `cb.setData('text/plain',${JSON.stringify(text)});` : ''} ${el}.dispatchEvent(new ClipboardEvent('paste',{clipboardData:cb,bubbles:true,cancelable:true}));`;
  const p1 = await ev(`await go('gallery'); const n=D().gallery.length; ${paste('document.body', '[await photo()]')} await until(()=>D().gallery.length===n+1); return D().gallery.length-n`);
  expect('a copied photo pastes into the Gallery when it’s open', p1 === 1, p1);
  const p2 = await ev(`await go('cover'); const was=D().heroPhotoUrl; ${paste('document.body', '[await photo()]')} await until(()=>D().heroPhotoUrl!==was); return D().heroPhotoUrl!==was`);
  expect('…and onto the cover when Cover is open', p2 === true, p2);
  const p3 = await ev(`const i=q('.screen:last-child input:not([type=file]):not([type=range])'), was=JSON.stringify([D().heroPhotoUrl,D().gallery.length]); i.focus(); ${paste('i', '[await photo()]', 'Bell')} await Z(700); return JSON.stringify([D().heroPhotoUrl,D().gallery.length])===was`);
  expect('text copied together with a picture still pastes as text in a box', p3, p3);
  const mixed = await ev(`await go(); await Z(1200); const was=D().heroPhotoUrl, el=doc().querySelector('[data-studio-pick=cover]'); drag(el,'drop',bag([new File(['hi'],'notes.txt',{type:'text/plain'}),await photo(1400,900)])); await until(()=>D().heroPhotoUrl!==was); return D().heroPhotoUrl!==was`);
  expect('a photo dropped along with other files is still used', mixed === true, mixed);
  const full = await ev(`const keep=structuredClone(D().gallery); st.commit(p=>{while(p.data.gallery.length<24)p.data.gallery.push({src:'assets/img/team-line.webp',alt:'',caption:''})},{kind:'content'}); const r=[Athlesite.studio.drops.resolve({section:'gallery'}).label,Athlesite.studio.drops.resolve({section:'story'}).label]; Athlesite.studio.drops.put(Athlesite.studio.drops.resolve({section:'gallery'}),[await photo()]); await Z(300); r.push(toast()); st.undo(); await Z(300); return r`);
  expect('a full Gallery says so instead of offering to add', full.every((x) => /Gallery is full/.test(x)), full);
  // — Things that aren't photos —
  const odd = await ev(`const el=()=>doc().querySelector('[data-studio-pick=cover]'), was=JSON.stringify(D()); drag(el(),'drop',bag([new File(['hi'],'notes.txt',{type:'text/plain'})])); const said=()=>toast()+[...document.querySelectorAll('.photo-warn:not([hidden])')].map(x=>x.textContent).join(''); await until(()=>/isn’t a photo/.test(said())); const a=said(); const web=new DataTransfer(); web.setData('text/html','<img src="https://example.com/a.jpg">'); web.setData('text/uri-list','https://example.com/a.jpg'); const caught=drag(el(),'drop',web); await Z(300); return [a,toast(),caught,JSON.stringify(D())===was]`);
  expect('a file that isn’t a photo, or a picture still on a website, says what to do', /isn’t a photo/.test(odd[0]) && /Save it to your computer/.test(odd[1]) && odd[2] && odd[3], odd);
  const own = await ev(`const im=doc().querySelector('img'), was=JSON.stringify(D()); const stopped=drag(im,'dragstart',new DataTransfer()); drag(doc().body,'dragover',bag([await photo()])); const l=label(); drag(im,'dragend',new DataTransfer()); return [stopped,l,JSON.stringify(D())===was]`);
  expect('the page’s own pictures can’t be dragged back onto it', own[0] && own[1] === '' && own[2], own);
  t.log('PROBLEMS ' + (out.length ? out.join('; ') : 'none'));
};
