// The returning athlete's login (V6 "Reflection", src/studio/login.js), used the way a person does: real keys, a real
// paste, and the clock moved on for the resend wait and the ten-minute expiry. Also that it leaves nothing behind.
// node drive.js studio-login.js <studio.html?login=1 as a file URL> <outDir> [w] [h] [port]. 1440x900, 390x844, 320x568.
// Must print PROBLEMS none.
module.exports = async (t) => {
  const P = [], expect = (n, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + n + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) P.push(n); };
  const W = await t.ev('return innerWidth'), H = await t.ev('return innerHeight'), phone = W <= 640;
  const base = await t.ev(`return location.href.split('?')[0]`), home = base.replace(/studio-v1\/studio\.html$/, 'homepage-v2/index.html');
  const IN = `const host=document.querySelector('.fr-login'), r=host&&host.shadowRoot, q=(s)=>r.querySelector(s);`;
  const ev = (x) => t.ev(IN + x);
  // Watches from the first moment: which animations run in the login, and every timer the page still has.
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__ran=[]; const AS=Element.prototype.attachShadow; Element.prototype.attachShadow=function(o){const r=AS.call(this,o); r.addEventListener('animationstart',(e)=>window.__ran.push(e.animationName)); return r;};
    const D=Date.now.bind(Date); window.__skew=0; Date.now=()=>D()+window.__skew;
    const SI=window.setInterval, CI=window.clearInterval; window.__int=new Set(); window.setInterval=(...a)=>{const i=SI(...a); window.__int.add(i); return i;}; window.clearInterval=(i)=>{window.__int.delete(i); CI(i);};` });
  const go = async (url, wait = 2400) => { await t.send('Page.navigate', { url }); await t.sleep(wait); };
  const save = () => t.ev(`localStorage.clear(); const p=Athlesite.createEmptyProfile(); Object.assign(p.data,{firstName:'Avery',lastName:'Stone',sport:'football',bio:'Mine.'}); localStorage.setItem('athlesite-studio-v1',JSON.stringify({version:1,rev:'r1',page:'page-a',profile:p})); return localStorage.getItem('athlesite-studio-v1')`);
  const press = async (key, mods = 0) => {
    const k = { Enter: ['Enter', 13, '\r'], Tab: ['Tab', 9], ' ': ['Space', 32, ' '], Backspace: ['Backspace', 8], ArrowLeft: ['ArrowLeft', 37], a: ['KeyA', 65] }[key];
    const e = { key, code: k[0], windowsVirtualKeyCode: k[1], modifiers: mods };
    await t.send('Input.dispatchKeyEvent', { type: 'keyDown', ...(k[2] && !mods ? { text: k[2] } : {}), ...e, ...(key === 'a' && mods ? { commands: ['selectAll'] } : {}) }); await t.send('Input.dispatchKeyEvent', { type: 'keyUp', ...e }); await t.sleep(40);
  };
  const type = async (s) => { for (const c of s) { await t.send('Input.dispatchKeyEvent', { type: 'keyDown', text: c, key: c }); await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: c }); } await t.sleep(40); };
  const paste = async (s) => { await t.send('Input.insertText', { text: s }); await t.sleep(40); }; // what a paste or a phone's code autofill does to the field
  const now = () => ev(`return {h:q('h1').textContent, v:q('#entry').value, err:q('#error').textContent, bad:q('#entry').getAttribute('aria-invalid'), btn:q('.send span').textContent, busy:q('.send').disabled, ro:q('#entry').readOnly, on:r.activeElement?(r.activeElement.id||r.activeElement.className):'', sel:q('#entry').type==='text'?[q('#entry').selectionStart,q('#entry').selectionEnd]:null, cells:[...r.querySelectorAll('#digits i')].map(x=>x.textContent).join(''), again:q('#again').disabled, retry:!q('.retry').hidden, wait:q('#wait').textContent, say:q('#status').textContent, cls:q('.scene').className}`);
  const until = async (fn, ms = 4000) => { const end = Date.now() + ms; let s; do { s = await now(); if (fn(s)) return s; await t.sleep(40); } while (Date.now() < end); return s; };
  const skew = (ms) => t.ev(`window.__skew+=${ms}; return 1`);

  // — Arriving —
  await go(base); const mine = await save(); await go(base + '?login=1');
  let s = await now();
  expect('the whole first screen is there: greeting, field, Send code, Create', /^Welcome back\.$/.test(s.h) && s.btn === 'Send code' && !s.busy && await ev(`return !!q('.new').getClientRects().length && !!q('.crest').getClientRects().length && q('.login').style.visibility===''`), s);
  expect('focus is in the login, on its heading, so no phone keyboard comes up over it', s.on === 'heading' && await t.ev(`return document.activeElement.classList.contains('fr-login')`), s.on);
  expect('the light and the ink each ran once, together with the full stop', await t.ev(`return ['catchLight','inkLine','dropPoint'].every(n=>window.__ran.filter(x=>x===n).length===1) && window.__ran.length===3`), await t.ev('return window.__ran'));
  expect('its own type is in use', await t.ev(`return [...document.fonts].filter(f=>/^"?Athlesite Login/.test(f.family)&&f.status==='loaded').length===3`), await t.ev(`return [...document.fonts].map(f=>f.family+' '+f.status)`));
  expect('the Studio behind is out of reach, in one dialog with one h1 and no second main', await t.ev(`return document.querySelector('.bar').inert && document.querySelector('.work').inert`) && await ev(`return host.getAttribute('aria-modal')==='true' && host.getAttribute('aria-label')==='Log in' && !q('main') && r.querySelectorAll('h1').length===1`), null);
  await t.shot(`login-${W}x${H}`);

  // — Email, keyboard only —
  const order = []; for (let i = 0; i < 5; i++) { await press('Tab'); order.push((await now()).on); }
  // (from the heading: the field comes first, then the rest, and round to the header)
  expect('Tab goes field, Send code, Create', order.slice(0, 2).join() === 'entry,primary send', order);
  await ev(`q('h1').focus(); return 1`); await press('Tab');
  await press('Enter'); s = await now();
  expect('Enter on an empty field says what’s needed and stays there', s.err === 'Enter your email address.' && s.bad === 'true' && s.on === 'entry', s);
  await type('alex@'); s = await now(); expect('typing clears the error, and nothing is judged early', !s.err && !s.bad, s);
  await press('Enter'); s = await now(); expect('an unfinished email is caught on Send', /valid email/.test(s.err) && s.on === 'entry', s);
  await type('example.com'); await press('Enter'); await press('Enter'); s = await now();
  expect('sending: busy, said out loud, and a second Enter does nothing', s.busy && s.btn === 'Sending…' && s.say === 'Sending…' && s.ro, s);

  // — The code —
  s = await until((x) => /Check your email/.test(x.h));
  expect('the code screen: field focused, empty, resend waiting 30s', s.on === 'entry' && s.v === '' && s.retry && s.again && /^in (30|29)s$/.test(s.wait), s);
  expect('the address is masked, and nothing says whether it has an account', await ev(`return q('#help').textContent`) === 'Enter the 8-digit code for a•••@example.com.', await ev(`return q('#help').textContent`));
  expect('one real field for it: numbers, one-time code', await ev(`const e=q('#entry'); return e.type==='text' && e.inputMode==='numeric' && e.autocomplete==='one-time-code' && q('#digits').getAttribute('aria-hidden')==='true' && r.querySelectorAll('input').length===1`), null);
  await type('12a3 4'); s = await now(); expect('only digits stay, drawn in the boxes', s.v === '1234' && s.cells === '1234', s);
  await press('Enter'); s = await now(); expect('Enter with four digits asks for all eight', s.err === 'Enter all 8 digits.' && !s.busy, s);
  await press('ArrowLeft'); await press('Backspace'); s = await now(); expect('arrows and Backspace edit in the middle', s.v === '124' && s.sel[0] === 2, s);
  await press('a', 2); await paste('0099 0011 22'); s = await now(); expect('a paste that’s too long is caught, not cut and sent', s.err === 'Enter only the 8 digits of your latest code.' && !s.busy && s.v === '00990011', s);
  await paste('0123 4567'); s = await now(); expect('a pasted code keeps its leading zero', s.v === '01234567' && s.cells === '01234567', s);
  s = await until((x) => /didn’t match/.test(x.err)); expect('a wrong code says so, once, and is selected to type over', /didn’t match/.test(s.err) && s.sel.join() === '0,8' && s.on === 'entry' && !s.busy, s);
  await t.shot(`login-wrong-${W}x${H}`);

  // — The wait, changing email, resend, expiry —
  await ev(`q('#change').click(); return 1`); await t.sleep(80); s = await now();
  expect('Change email keeps the address, focused and selected', /Welcome back/.test(s.h) && s.v === 'alex@example.com' && s.on === 'entry', s);
  await press('Enter'); await t.sleep(120); s = await now();
  expect('back to the same address during the wait: no new code, the same wait', /Check your/.test(s.h) && !s.busy && s.again && /latest code/.test(s.say), s);
  await skew(31000); s = await until((x) => !x.again); expect('after 30s Send a new code opens, and says so', !s.again && s.wait === '' && /can now send/.test(s.say), s);
  await ev(`q('#again').focus(); return 1`); await press('Enter'); s = await until((x) => /New code requested/.test(x.say));
  expect('Send a new code: empty field, focused, waiting again', s.v === '' && s.on === 'entry' && s.again && /^in (30|29)s$/.test(s.wait), s);
  await type('123'); await skew(600000); s = await until((x) => /expired/.test(x.err));
  expect('ten minutes on: expired, digits kept but fixed, the button sends a new one', s.ro && s.v === '123' && s.btn === 'Send a new code' && s.on === 'primary send' && !s.retry, s);
  await press('Enter'); s = await until((x) => /New code/.test(x.say)); expect('…and it does', s.v === '' && !s.ro && s.on === 'entry' && !s.err && s.btn === 'Log in', s);
  expect('the light never ran again: not for errors, resend, or Change email', await t.ev(`return window.__ran.filter(x=>x==='catchLight').length===1`), await t.ev('return window.__ran'));

  // — In —
  await t.ev(`window.__opened=0; new MutationObserver(()=>{}); const l=document.getElementById('studio-live'); new MutationObserver(()=>{ if(/Welcome back/.test(l.textContent)) window.__opened++; }).observe(l,{childList:true,characterData:true,subtree:true}); return 1`);
  await type('99999999'); await until((x) => /didn’t match/.test(x.err)); await paste('1234 5678');
  s = await until((x) => /signed in/.test(x.h));
  expect('the right code over the wrong one: signed in, heading focused, no Create link', s.on === 'heading' && /success/.test(s.cls) && await ev(`return !q('.new').getClientRects().length && !q('.crest').getClientRects().length && !!q('.done').getClientRects().length`), s);
  expect('nothing about the email or the code is kept or in the address', await t.ev(`return !/alex|12345678/.test(location.href+JSON.stringify(localStorage)+JSON.stringify(sessionStorage)) && Athlesite.studio.session.email==='alex@example.com'`), await t.ev('return location.href'));
  await t.shot(`login-in-${W}x${H}`);
  await press('Tab'); s = await now(); expect('the next Tab is Open Studio', /done/.test(s.on), s.on);
  await press('Enter'); await t.sleep(60); await t.ev(`document.querySelector('.fr-login')?.shadowRoot.querySelector('.done').click(); return 1`); await t.sleep(700);
  const after = await t.ev(`return {gone:!document.querySelector('.fr'), inert:[...document.body.children].filter(x=>x.inert&&!x.matches('.dock')).length, body:document.body.className, boot:document.documentElement.classList.contains('fr-boot'), url:location.search, on:document.activeElement.tagName, opened:window.__opened, saved:localStorage.getItem('athlesite-studio-v1'), name:Athlesite.studio.store.get().data.firstName}`);
  expect('Open Studio: their page, exactly as saved, opened once; nothing left over the Studio', after.gone && !after.inert && !/has-fr/.test(after.body) && !after.boot && after.url === '' && after.opened === 1 && after.saved === mine && after.name === 'Avery', after);
  expect('focus lands in the tools', after.on === 'H2', after.on);
  const ints = await t.ev('return window.__int.size'); await go(base); expect('no timer of the login’s is still running', ints === await t.ev('return window.__int.size'), ints);

  // — Closed in the middle of sending: nothing comes back later —
  await go(base + '?login=1');
  await t.ev(`const n=document.querySelectorAll('.fr').length; document.querySelector('.fr-login').remove(); document.querySelectorAll('body>*').forEach(e=>e.inert=false); window.__again=Athlesite.studio.firstRun.login({hasPage:true,onIn(){window.__late=1}}); return n`); await t.sleep(500);
  await ev(`q('#entry').value='a@b.co'; q('form').requestSubmit(); return 1`); await t.ev(`window.__again.close(); window.__again.close(); return 1`); await t.sleep(1000);
  expect('closing while a code is being sent ends it', await t.ev(`return !document.querySelector('.fr') && !window.__late && !document.body.classList.contains('has-fr')`), null);

  // — No page on this device —
  await t.ev('localStorage.clear(); return 1'); await go(base + '?login=1');
  await paste.call(null, ''); await ev(`q('#entry').focus(); return 1`); await type('sam@example.com'); await press('Enter'); await until((x) => /Check your/.test(x.h)); await paste('12345678');
  s = await until((x) => /no page/.test(x.h));
  expect('no page here: said plainly, with Create and home, and nothing opened or saved', /There’s no page on this device yet/.test(s.h) && s.on === 'heading' && await ev(`return q('.empty .primary').getAttribute('href')==='?start=1' && /homepage-v2/.test(q('.quiet').getAttribute('href')) && localStorage.getItem('athlesite-studio-v1')===null`), s);
  await t.shot(`login-none-${W}x${H}`);
  await ev(`q('.empty .primary').click(); return 1`); await t.sleep(2600);
  expect('Create goes to the original setup', await t.ev(`return location.search==='?start=1' && !document.querySelector('.fr-login') && /date of birth/.test(document.querySelector('.fr .fr-q').textContent)`), await t.ev('return location.href'));

  // — A phone keyboard that covers the page without shrinking the window (iPhones), and pinch zoom —
  await go(base + '?login=1');
  const view = (h, top, scale) => t.ev(`const v=visualViewport; for(const [k,x] of [['height',${h}],['offsetTop',${top}],['scale',${scale}]]) Object.defineProperty(v,k,{value:x,configurable:true}); v.dispatchEvent(new Event('resize')); return 1`);
  const room = () => ev(`const b=(s)=>{const e=q(s).getBoundingClientRect(); return [Math.round(e.top),Math.round(e.bottom)]}; return {cls:q('.login').className, host:[host.getBoundingClientRect().top,host.getBoundingClientRect().height], crest:b('.crest'), h1:b('h1'), entry:b('#entry'), send:b('.send'), wide:q('.login').scrollWidth}`);
  if (phone) {
    const left = H - 404 > 300 ? H - 404 : 335;
    await view(left, 60, 1); await t.sleep(150); let k = await room();
    expect('keyboard up: the A moves to the header, clear of the greeting; field and button stay above the keys', /compact/.test(k.cls) && k.host[0] === 60 && k.host[1] === left && k.crest[1] <= k.h1[0] + 2 && k.crest[0] < 60 + 24 && k.send[1] <= 60 + left && k.wide <= W, k);
    await view(H, 0, 1); await t.sleep(150); k = await room(); expect('keyboard away: the full screen again', k.host.join() === `0,${H}` && !(H > 570 && /compact/.test(k.cls)), k);
  }
  await view(H / 2, 90, 2); await t.sleep(150); const z = await room(); expect('pinch zoom isn’t taken for a keyboard', z.host[1] === H && z.host[0] === 0, z);

  // — Small, wide, zoomed: everything reachable, nothing sideways —
  for (const [w, h] of [[320, 335], [844, 390], [720, 450], [280, 600]]) {
    await t.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 800 }); await go(base + '?login=1', 1800);
    const c = await room(); const reach = await ev(`q('.new a').scrollIntoView({block:'end'}); const b=q('.new a').getBoundingClientRect(); return b.bottom<=innerHeight+1 && b.right<=innerWidth+1`);
    expect(`${w}×${h}: no sideways scroll, Create within reach`, c.wide <= w && reach, c);
  }
  await t.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: W < 800 });

  // — Reduced motion, forced colors —
  await t.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }); await go(base + '?login=1');
  await ev(`q('#entry').focus(); return 1`); await type('a@example.com'); await press('Enter'); await t.sleep(100);
  const busy = await ev(`return {spin:getComputedStyle(q('.send'),'::before').animationName, t:q('.send span').textContent}`); await until((x) => /Check your/.test(x.h));
  expect('reduced motion: nothing moves, the words still say it', await t.ev('return window.__ran.length===0') && busy.spin === 'none' && busy.t === 'Sending…' && await ev(`return r.getAnimations().length===0`), [await t.ev('return window.__ran'), busy]);
  await t.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] }); await t.sleep(200);
  expect('high contrast: the real field shows in place of the drawn boxes', await ev(`return getComputedStyle(q('#entry')).opacity==='1' && getComputedStyle(q('#digits')).display==='none'`), null);
  await t.send('Emulation.setEmulatedMedia', { features: [] });

  // — Getting there and back, and the setup untouched —
  await go(home, 2600);
  if (phone) await t.ev(`document.getElementById('navMenuBtn').click(); return 1`);
  const links = await t.ev(`return [...document.querySelectorAll('a')].filter(a=>/^Log in/.test(a.textContent.trim())).map(a=>[a.getAttribute('href'),!!a.getClientRects().length])`);
  expect('every Log in on the homepage comes here', links.length === 3 && links.every(([x]) => x === '../studio-v1/studio.html?login=1') && links.some(([, on]) => on), links);
  await t.ev(`[...document.querySelectorAll('a')].filter(a=>/^Log in/.test(a.textContent.trim())&&a.getClientRects().length)[0].click(); return 1`); await t.sleep(2600);
  expect('…and opens it', !!(await t.ev(`return !!document.querySelector('.fr-login')`)), null);
  await t.ev('history.back(); return 1'); await t.sleep(1800); expect('Back returns to the homepage', /homepage-v2/.test(await t.ev('return location.href')), await t.ev('return location.href'));
  await go(base + '?start=1'); expect('the setup keeps its own bar, type and look', await t.ev(`const f=document.querySelector('.fr'); return !!f && !f.shadowRoot && !!f.querySelector('.fr-top') && /^Geist/.test(getComputedStyle(f.querySelector('.fr-q')).fontFamily) && getComputedStyle(f).display==='grid'`), null);
  t.log('PROBLEMS ' + (P.length ? P.join(' | ') : 'none'));
};
