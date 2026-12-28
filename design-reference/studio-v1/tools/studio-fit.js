// v1.15: a photo added anywhere is fitted to keep the athlete in frame (src/photo-fit.js), and a point the athlete chose is
// never moved. Opened on studio.html?ex=jordan-bell at 1440×900 and 390×844.
// The marks below say where the athlete (or the action) is in our own example photos, as [x, y] parts of the photo.
const fs = require('fs'), path = require('path');
const IMG = path.resolve(__dirname, '../assets/img');
const WHERE = {
  'devon-carter': [[.57, .25], [.78, .33]], 'jordan-bell-back': [[.73, .3]], 'jordan-bell': [[.55, .25]], 'marcus-hill': [[.55, .35]], 'maya-rodriguez': [[.75, .2]], 'team-line': [[.47, .42]], 'tyler-brooks': [[.7, .12]],
  'aaliyah-grant-cover': [[.33, .3]], 'aaliyah-grant-photo-1': [[.42, .42]], 'aaliyah-grant-photo-2': [[.6, .2]], 'cole-bennett-cover': [[.5, .45]], 'cole-bennett-photo-1': [[.55, .42]], 'cole-bennett-photo-2': [[.48, .26]],
  'dane-kovac-cover': [[.45, .25]], 'dane-kovac-photo-1': [[.33, .2]], 'dane-kovac-photo-2': [[.33, .45], [.66, .45]], 'dane-kovac-photo-3': [[.45, .4]], 'ethan-whitaker-cover': [[.45, .55]], 'ethan-whitaker-photo-1': [[.52, .47]], 'ethan-whitaker-photo-2': [[.58, .3]],
  'grace-nakamura-cover': [[.58, .32]], 'grace-nakamura-photo-1': [[.6, .5]], 'grace-nakamura-photo-2': [[.32, .53]], 'hannah-mercer-cover': [[.6, .46]], 'hannah-mercer-photo-1': [[.68, .73]], 'hannah-mercer-photo-2': [[.5, .48]],
  'imani-wallace-cover': [[.5, .3]], 'imani-wallace-photo-1': [[.55, .55]], 'imani-wallace-photo-2': [[.7, .6]], 'imani-wallace-photo-3': [[.53, .4]], 'jordan-bell-photo-2': [[.55, .37]], 'kenzie-morales-cover': [[.72, .35]], 'kenzie-morales-photo-1': [[.52, .4]],
  'liam-kowalski-cover': [[.45, .45]], 'liam-kowalski-photo-1': [[.4, .5]], 'liam-kowalski-photo-2': [[.55, .45]], 'mateo-ruiz-cover': [[.7, .65]], 'mateo-ruiz-photo-1': [[.4, .32]], 'mateo-ruiz-photo-2': [[.4, .55]],
  'naomi-sutton-cover': [[.5, .4]], 'naomi-sutton-photo-1': [[.53, .52]], 'naomi-sutton-photo-2': [[.5, .5]], 'owen-castellanos-cover': [[.45, .45]], 'owen-castellanos-photo-1': [[.4, .42]], 'priya-raman-cover': [[.42, .5]], 'priya-raman-photo-1': [[.5, .55]],
  'rhys-calloway-cover': [[.45, .36]], 'rhys-calloway-photo-1': [[.41, .43]], 'rhys-calloway-photo-2': [[.36, .38]], 'sofia-lindqvist-cover': [[.55, .37]], 'sofia-lindqvist-photo-1': [[.52, .38]],
};
const SHAPES = [390 / 844, 1440 / 900, 4 / 5]; // a phone, a laptop, a gallery tile
/** Is the athlete in every crop, not right on its edge? */
const inFrame = (ratio, p, marks) => SHAPES.every((shape) => {
  const w = ratio > shape ? shape / ratio : 1, h = ratio > shape ? 1 : ratio / shape, x0 = p.x * (1 - w), y0 = p.y * (1 - h), mx = w < 1 ? w * 0.1 : -1, my = h < 1 ? h * 0.1 : -1;
  return marks.some(([x, y]) => x >= x0 + mx && x <= x0 + w - mx && y >= y0 + my && y <= y0 + h - my);
});
module.exports = async (t) => {
  const out = [], expect = (what, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + what + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) out.push(what); };
  const phone = (await t.ev('return innerWidth')) < 800;
  const read = (n) => fs.readFileSync([path.join(IMG, n + '.webp'), path.join(IMG, 'examples', n + '.webp')].find(fs.existsSync)).toString('base64');
  await t.ev(`window.__file=async(b64,type='image/webp')=>new File([await (await fetch('data:'+type+';base64,'+b64)).blob()],'p.webp',{type}); return 1`);
  if (phone) await t.ev(`const b=document.querySelector('.reveal-card button'); if(b) b.click(); return 1`);

  if (!phone) {
    let good = 0, before = 0; const missed = [], names = Object.keys(WHERE), t0 = Date.now();
    for (const n of names) {
      const r = await t.ev(`const b=await createImageBitmap(await __file(${JSON.stringify(read(n))})), s=performance.now(), p=Athlesite.photoFitOf(b,b.width,b.height); return {p,ratio:b.width/b.height,ms:performance.now()-s}`);
      const ok = r.p && inFrame(r.ratio, r.p, WHERE[n]); good += ok; before += inFrame(r.ratio, { x: 0.5, y: 0.35 }, WHERE[n]); if (!ok) missed.push(n);
    }
    t.log(`     in frame: ${good} of ${names.length} (the old fixed point: ${before}); missed: ${missed.join(', ')}`);
    expect('the athlete is in frame on a phone, a laptop and a tile in at least 44 of our 51 photos', good >= 44 && good > before, [good, before]);
  }
  const H = `const st=Athlesite.studio.store, D=()=>st.get().data, Z=ms=>new Promise(r=>setTimeout(r,ms)), until=async f=>{for(let k=0;k<60;k++){if(f())return true;await Z(100)}return false};`;
  const ev = (x) => t.ev(H + x), side = JSON.stringify(read('jordan-bell-back')); // stands at the right: the middle would cut him in half on a phone
  const c = await ev(`await Athlesite.studio.photoInput.toCover([await __file(${side})]); await until(()=>D().heroPhotoUrl.startsWith('idb:')); return [D().heroPhotoPositionX,D().heroPhotoPositionY,Athlesite.studio.photos.fitOf(D().heroPhotoUrl)]`);
  expect('a new cover is fitted by itself', c[0] > 0.62 && c[2] && c[2].x === c[0] && c[2].y === c[1], c);
  await ev(`const b=document.querySelector('.back');if(b&&!b.hidden){b.click();await Z(500)}document.querySelector('.sec-row[data-key=cover] .sec-open').click();await Z(1200);return 1`);
  const none = await ev(`return document.querySelector('.refit').hidden`);
  const own = await ev(`st.commit(p=>{p.data.heroPhotoPositionX=.2;p.data.heroPhotoPositionY=.8},{kind:'content',key:'photo-focus'}); await Z(300); const shown=!document.querySelector('.refit').hidden; st.commit(p=>{p.data.tagline='Later'},{kind:'content'}); await Z(600); return [shown,D().heroPhotoPositionX,D().heroPhotoPositionY]`);
  expect('a point the athlete chose stays, and “Fit it for me” appears', none && own[0] && own[1] === 0.2 && own[2] === 0.8, [none, own]);
  await t.shot('cover');
  const again = await ev(`document.querySelector('.refit').click(); await Z(300); return [D().heroPhotoPositionX,document.querySelector('.refit').hidden]`);
  expect('…which brings the fitted point back', again[0] === c[0] && again[1], again);
  const undo = await ev(`st.undo(); await Z(200); return D().heroPhotoPositionX`);
  expect('…and can be undone', undo === 0.2, undo);
  const g = await ev(`const n=D().gallery.length; await Athlesite.studio.photoInput.toGallery([await __file(${side})]); await until(()=>D().gallery.length>n); await Athlesite.studio.photoInput.toPoster([await __file(${side})],0); await until(()=>(D().highlightLinks[0].poster||'').startsWith('idb:')); return [D().gallery[n].x,D().highlightLinks[0].x]`);
  expect('gallery photos and video pictures are fitted too', g[0] === c[0] && g[1] === c[0], g);
  const flat = await ev(`const k=document.createElement('canvas');k.width=k.height=900;const x=k.getContext('2d');x.fillStyle='#777';x.fillRect(0,0,900,900);const p=Athlesite.photoFitOf(k,900,900), thin=document.createElement('canvas');thin.width=4000;thin.height=12;thin.getContext('2d').fillRect(9,0,9,9);const q=Athlesite.photoFitOf(thin,4000,12);return [p,q]`);
  expect('a blank photo, or a very thin one, still gets a sensible point', flat[0].x === 0.5 && flat.every((p) => p && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1), flat);
  t.log('PROBLEMS ' + (out.length ? out.join('; ') : 'none'));
};
