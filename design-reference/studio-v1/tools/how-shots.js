// Steps for drive.js: the screenshots behind homepage Section 03 ("From athlete to Athlesite"), taken
// from the real Studio and the real athlete page on a phone, so the homepage shows the real thing.
// Jordan Bell (the homepage's athlete) goes through the real setup, then his real example page in the
// editor, Publish, and his page as a visitor opens the link.
// Writes WebP files + how.js (the frame list and where each tap lands, which the homepage loads) into OUT
// (default ../homepage-v2/assets/img/how).
// Run at the phone size, 2× pixels (v1.10: at 1.5× headless Chrome drew a stale piece of the dock's pill,
// a square right edge that phones never show):
//   DPR=2 node tools/drive.js tools/how-shots.js file:///…/studio-v1/studio.html <scratch> 390 844
// Re-run whenever the Studio or the athlete page changes.
const fs = require('fs'), path = require('path');
module.exports = async (t) => {
  const OUT = process.env.OUT || path.resolve(__dirname, '../../homepage-v2/assets/img/how');
  const STUDIO = path.resolve(__dirname, '..');
  fs.mkdirSync(OUT, { recursive: true });
  const frames = [];
  const problems = [];
  const shot = async (name, tap) => {
    // Phones have no pointer resting on things: it waits in an empty corner of the bar, so nothing shows as hovered.
    await t.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 389, y: 1 });
    await t.sleep(260);
    const s = await t.send('Page.captureScreenshot', { format: 'webp', quality: 86 });
    fs.writeFileSync(path.join(OUT, name + '.webp'), Buffer.from(s.result.data, 'base64'));
    // tap: where the next tap lands (CSS px of the 390×844 screen), so the homepage can show it.
    let at = null;
    if (tap) {
      at = await t.ev(`const e = document.querySelector(${JSON.stringify(tap)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: +(100 * (r.left + r.width / 2) / innerWidth).toFixed(2), y: +(100 * (r.top + r.height / 2) / innerHeight).toFixed(2) }`);
      if (!at) problems.push('no tap target ' + tap + ' on ' + name);
    }
    frames.push({ name, tap: at });
    t.log('shot ' + name + (at ? ` tap ${at.x}%,${at.y}%` : ''));
  };
  const type = (text) => t.send('Input.insertText', { text });
  const setFiles = async (sel, files) => {
    const r = await t.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(sel)})` });
    await t.send('DOM.enable');
    await t.send('DOM.setFileInputFiles', { files, objectId: r.result.result.objectId });
  };
  // Scroll the tools sheet so an element sits near its top: the sheet scrolls inside .screen, so a plain
  // scrollIntoView can leave it below the phone's edge (the "Styles from the examples" strip pushed the looks down).
  const toView = (sel) => t.ev(`const s = document.querySelector('.screen'), c = document.querySelector(${JSON.stringify(sel)}); if (!s || !c) return 0; s.scrollTop += c.getBoundingClientRect().top - s.getBoundingClientRect().top - 56; return 1`);
  // No blinking caret or focus ring frozen mid-blink in a still picture, and nothing prototype-only in
  // pictures of the product (the "Prototype: …" notes, and "Open a page file", which won't ship).
  const calm = () => t.ev(`if (!document.getElementById('how-calm')) document.head.insertAdjacentHTML('beforeend', '<style id="how-calm">*{caret-color:transparent!important}:focus-visible{outline:none!important}.pub-proto,.fr-proto,.fr-open{display:none!important}</style>'); return 1`);

  // The invented examples have no video links. A real athlete does, so in these pictures his do too: the editor counts his
  // videos and his page says where they play. (Pictures only: nobody can press them.)
  const LINKS = `const HOW = window.Athlesite.EXAMPLES['jordan-bell']; HOW.data.highlightLinks.forEach((x, i) => { x.url = 'https://www.hudl.com/video/3/10' + i + '/example'; });`;
  const withLinks = () => t.ev(`${LINKS} const s = window.Athlesite.studio.store; s.commit((p) => { p.data.highlightLinks.forEach((x, i) => { x.url = HOW.data.highlightLinks[i].url; }); }, { kind: 'content' }); return 1`);

  // ———— 1 · Create: the account first (date of birth, email, the code), then the real setup ————
  await t.ev(`localStorage.clear(); indexedDB.deleteDatabase('athlesite-studio-photos'); setTimeout(() => location.href = location.pathname + '?start=1', 50); return 1`);
  await t.sleep(3200);
  await calm();
  const fill = (sel, val) => t.ev(`const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(val)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); e.blur(); return 1`);
  // Jordan is 18: a senior, Class of 2027.
  await fill('.fr-form select[name=m]', '3'); await fill('.fr-form input[name=d]', '14'); await fill('.fr-form input[name=y]', String(new Date().getFullYear() - 18));
  await shot('account-1', '.fr-form .btn-go');
  await t.clickSel('.fr-form .btn-go'); await t.sleep(900);
  await fill('.fr-form input[name=email]', 'jordan.bell@example.com');
  await t.clickSel('.fr-form .btn-go'); await t.sleep(1300);
  await fill('.fr-form input[name=code]', '204819');
  await t.ev(`const c = document.querySelector('.fr-form input[name=terms]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); return 1`);
  await shot('account-3', '.fr-form .btn-go');
  await t.clickSel('.fr-form .btn-go'); await t.sleep(1400);
  await calm();
  await t.clickSel('.fr-choice[data-v=hs]'); await t.sleep(700);
  await shot('create-1', '.fr-chip[data-y="2027"]');
  await t.clickSel('.fr-chip[data-y="2027"]'); await t.sleep(800);
  await calm();
  await type('Jordan'); await t.sleep(150);
  await t.clickSel('.fr-form input[name=last]');
  await type('Bell'); await t.sleep(150);
  await shot('create-3', '.fr-form .btn-go');
  await t.clickSel('.fr-form .btn-go'); await t.sleep(800);
  await shot('create-4', '.fr-chip[data-v=football]');
  await t.clickSel('.fr-chip[data-v=football]'); await t.sleep(800);
  await t.clickSel('.fr-pos [data-v="Wide receiver"]'); await t.sleep(200);
  await t.clickSel('.fr-form input[name=num]');
  await type('14'); await t.sleep(150);
  await shot('create-5', '.fr-form .btn-go');
  await t.clickSel('.fr-form .btn-go'); await t.sleep(800);
  await setFiles('.fr input[type=file]', [path.join(STUDIO, 'assets/img/jordan-bell.webp')]);
  await t.sleep(1800);
  await t.ev(`await document.querySelector('.fr-drop-shot img').decode().catch(() => {}); return 1`);
  await shot('create-6', '.fr-next');
  // The moment it's theirs: his name fills the screen, then "This is your page, Jordan."
  await t.clickSel('.fr-next');
  for (let i = 0; i < 60 && !(await t.ev(`const f = document.querySelector('.pv-frame.is-front'), d = f && f.contentDocument, n = d && d.querySelector('.intro'); return !!n && n.classList.contains('is-p3')`).catch(() => false)); i++) await t.sleep(60);
  await calm();
  await shot('create-7');
  // The card has to be all the way in, over the settled page.
  for (let i = 0; i < 60 && !(await t.ev(`const c = document.querySelector('.reveal-card.is-up'); return !!c && getComputedStyle(c).opacity === '1'`)); i++) await t.sleep(150);
  await t.sleep(1800);
  if (!(await t.ev(`return /This is your page, Jordan/.test(document.body.innerText)`))) problems.push('"This is your page, Jordan" never came up');
  await shot('create-8', '.reveal-go');

  // ———— 2 · Personalize: his real example page in the editor ————
  await t.ev(`localStorage.clear(); setTimeout(() => location.href = location.pathname + '?ex=jordan-bell', 50); return 1`);
  await t.sleep(4200);
  await calm();
  // v1.9+ phones: My page (his cover, name, look and address) with the dock; Design is the dock's middle tab.
  const noHints = () => t.ev(`document.querySelector('.panel-hint')?.querySelector('[data-act=x]')?.click(); document.querySelector('.next-edit .next-hide')?.click(); document.querySelector('.dock-tip')?.setAttribute('hidden', ''); return 1`);
  await withLinks();
  await noHints(); await t.sleep(1200);
  await shot('style-1', '.dock [data-tab=design]');
  await t.clickSel('.dock [data-tab=design]'); await t.sleep(1200);
  await toView('.look-cards'); await t.sleep(400);
  // One look, picked once: the one his page has everywhere else on the homepage. Then its colors and fonts, and straight to
  // Publish from there (Willy, 2026-12-28: no trying on of other looks, no hiding of Details).
  await shot('style-2', '.look-cards [data-v=cinematic]');
  await t.clickSel('.look-cards [data-v=cinematic]'); await t.sleep(700);
  await t.ev(`const s = document.querySelector('.screen'), c = document.querySelector('.swatch-list'); s.scrollTop += c.getBoundingClientRect().top - s.getBoundingClientRect().top - 56; return 1`);
  await t.sleep(500);
  await shot('style-5', '#publish-btn');

  // ———— 3 · Publish: his link, what's going public, live ————
  // The Studio's real Publish (publish.js): choose the link, see what visitors get, publish. The prototype
  // counts every example's link as taken, his own included; this is his page, so his link is freed for the
  // picture (the product checks names against other athletes, not the page being published).
  await t.ev(`const ex = window.Athlesite.EXAMPLES['jordan-bell']; if (ex && ex.data) ex.data.slug = ''; return 1`);
  await t.clickSel('#publish-btn'); await t.sleep(900);
  await t.ev(`const i = document.querySelector('#pub-slug'); i.value = 'jordanbell'; i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); return 1`);
  await t.sleep(600);
  if (await t.ev(`return document.querySelector('.pub-go').disabled`)) problems.push('Publish refused jordanbell: ' + await t.ev(`return document.querySelector('.pub-check').textContent`));
  await shot('live-3', '.pub-go');
  await t.clickSel('.pub-go'); await t.sleep(1000);
  await shot('live-4', '.pub-copy');
  // Share begins where Publish ends: Copy link pressed. The button's own "copied" state (publish.js) is set
  // here, since headless Chrome has no clipboard to write to.
  await t.ev(`document.querySelector('.pub-copy').innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>Link copied'; return 1`);
  await shot('share-0');
  // v1.10: the same sheet switched to the QR code (for camps and printouts); Story and the coach sheet sit beside it.
  await t.clickSel('.pub-fmt [data-v=qr]'); await t.sleep(700);
  await t.ev(`document.querySelector('.pub-fmt').scrollIntoView({ block: 'center' }); return 1`); await t.sleep(400);
  await shot('share-kit');

  // ———— 4 · Share: his link, opened on someone else's phone ————
  // The opening, held where his name fills the screen, then the settled page (the homepage scrolls it).
  // The public page, exactly what a coach opens, with his videos' links.
  const site = 'file:///' + path.join(STUDIO, 'site.html').split(path.sep).join('/') + '?ex=jordan-bell&embed=1&view=public';
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.Athlesite = window.Athlesite || {}; { let all; Object.defineProperty(window.Athlesite, 'EXAMPLES', { configurable: true, enumerable: true, get: () => all, set: (v) => { all = v; ${LINKS} } }); }` });
  await t.send('Page.navigate', { url: site + '&introAt=p3' });
  // Wait until the held intro is really drawn (fonts in, name placed): a fixed wait caught a black frame.
  for (let i = 0; i < 40 && !(await t.ev(`return !!document.querySelector('.intro.is-p3') && document.fonts.status === 'loaded'`).catch(() => false)); i++) await t.sleep(200);
  await t.sleep(600);
  await shot('share-1');
  await t.send('Page.navigate', { url: site + '&static=1' });
  await t.sleep(2600);
  await t.ev(`document.querySelectorAll('img').forEach((i) => (i.loading = 'eager')); await Promise.race([Promise.all([...document.images].map((i) => i.decode().catch(() => {}))), new Promise((r) => setTimeout(r, 4000))]); return 1`);
  // The top of the page, about three screens tall, as one picture.
  const said = await t.ev(`return document.body.innerText`);
  if (/Example video/i.test(said) || !/Watch on\s+Hudl/i.test(said)) problems.push('his film doesn’t show where it plays');
  const H = await t.ev(`return Math.min(document.documentElement.scrollHeight, innerHeight * 3.2)`);
  const s = await t.send('Page.captureScreenshot', { format: 'webp', quality: 82, captureBeyondViewport: true, clip: { x: 0, y: 0, width: 390, height: H, scale: 1 } });
  fs.writeFileSync(path.join(OUT, 'share-page.webp'), Buffer.from(s.result.data, 'base64'));
  frames.push({ name: 'share-page', tall: +(H / 844).toFixed(3) });
  t.log('shot share-page ' + H + 'px tall');

  const made = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(path.join(OUT, 'how.js'), `// Made by studio-v1/tools/how-shots.js on ${made}. Don't edit: re-run the tool.
window.ATHLESITE_HOW = ${JSON.stringify({ made, screen: [390, 844], frames })};
`);
  t.log('PROBLEMS ' + (problems.length ? problems.join('; ') : 'none'));
};
