// Steps for drive.js on studio.html: the account screens before the setup and the Publish step.
// - Opening in the setup (?start=1, a new athlete) never shows the editor first, not even for a frame.
// - A new athlete answers the date of birth first; a non-date is caught; 13–17 and under 13 get the
//   product's own messages with no way round; the date isn't left anywhere on the page.
// - Email, then code + terms: Verify waits for both; then the setup's first question.
// - Visitor view shows only what a published page may show (no Stats, no Contact).
// - Publish: a reserved name, a taken name and a bad name are refused; an available one publishes. After
//   that an edit nobody can see yet (gallery) changes nothing public, a public edit (bio) waits for "Publish changes",
//   the review names what goes public, the editor marks the one section that isn't yet, and Unpublish takes it all back.
// Run at 1440x900 and 390x844. Must print PROBLEMS none.
module.exports = async (t) => {
  const P = [];
  const expect = (l, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + l + (ok ? '' : ' got ' + JSON.stringify(got))); if (!ok) P.push(l); };
  const set = (sel, val) => t.ev(`const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(val)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return 1`);
  const q = () => t.ev(`const h = document.querySelector('.fr-q'); return h ? h.textContent : ''`);
  const dob = async (m, d, y) => { await set('select[name=m]', String(m)); await set('input[name=d]', String(d)); await set('input[name=y]', String(y)); };
  const fresh = async (extra = '') => { await t.ev(`localStorage.clear(); setTimeout(() => location.href = location.pathname + '?start=1${extra}', 30); return 1`); await t.sleep(3000); };
  const W = await t.ev('return innerWidth');
  const thisYear = new Date().getFullYear();

  // — No editor flash: from the first frame, a visit that opens in the setup shows only the setup —
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const t0 = performance.now(); let leaks = 0;
    const tick = () => { const bar = document.querySelector('.bar'), fr = document.querySelector('.fr');
      if (bar && getComputedStyle(bar).visibility !== 'hidden' && bar.getBoundingClientRect().height > 0 && !(fr && +getComputedStyle(fr).opacity > 0.99)) leaks++;
      if (performance.now() - t0 < 1500) requestAnimationFrame(tick); else window.__leaks = leaks; };
    requestAnimationFrame(tick); })();` });

  // — Age —
  await fresh();
  expect('no frame of the editor before the setup', (await t.ev('return window.__leaks')) === 0, await t.ev('return window.__leaks'));
  expect('a new athlete is asked their date of birth first', (await q()) === 'What’s your date of birth?', await q());
  expect('Continue waits for a whole date', await t.ev(`return document.querySelector('.fr-form .btn-go').disabled`), 'enabled');
  await dob(2, 30, 2001); await t.clickSel('.fr-form .btn-go'); await t.sleep(400);
  expect('a date that doesn’t exist is caught', (await t.ev(`return document.querySelector('.fr-error').textContent`)).startsWith('That doesn’t look like a real date'), 'no error');
  await dob(5, 3, thisYear - 15); await t.clickSel('.fr-form .btn-go'); await t.sleep(600);
  expect('13–17: the product’s message', (await q()) === 'Athlesite accounts for athletes under 18 aren’t available yet.', await q());
  expect('…with no second attempt and no date left on the page', await t.ev(`return !document.querySelector('input[name=y]') && !document.querySelector('.fr-blocked button') && document.querySelector('.fr-blocked a').textContent === 'Back to Athlesite'`), 'retry or date');
  await t.shot('blocked-minor-' + W);
  await fresh();
  await dob(5, 3, thisYear - 10); await t.clickSel('.fr-form .btn-go'); await t.sleep(600);
  expect('under 13: its own message', (await q()) === 'Athlesite isn’t available for athletes under 13.', await q());

  // — Email, code + terms —
  await fresh();
  await dob(6, 15, 1998); await t.clickSel('.fr-form .btn-go'); await t.sleep(700);
  expect('then the email', (await q()) === 'What’s your email?', await q());
  await set('input[name=email]', 'not-an-email'); await t.clickSel('.fr-form .btn-go'); await t.sleep(300);
  expect('a bad email is caught', !(await t.ev(`return document.querySelector('.fr-error').hidden`)), 'no error');
  await set('input[name=email]', 'riley.morgan@example.com'); await t.clickSel('.fr-form .btn-go'); await t.sleep(1100);
  expect('then the code, sent to a masked address', (await t.ev(`return document.querySelector('.fr-sub').textContent`)).startsWith('Sent to r…n@example.com.'), await t.ev(`return document.querySelector('.fr-sub').textContent`));
  await set('input[name=code]', '20481937');
  expect('Verify waits for the terms', await t.ev(`return document.querySelector('.fr-form .btn-go').disabled`), 'enabled');
  await t.ev(`const c = document.querySelector('input[name=terms]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); return 1`);
  await t.shot('code-' + W);
  await t.clickSel('.fr-form .btn-go'); await t.sleep(1200);
  expect('then the setup’s first question', (await q()) === 'What level do you compete at?', await q());
  expect('nothing was saved yet', await t.ev(`return localStorage.getItem('athlesite-studio-v1') === null`), 'saved');

  // — Visitor view and Publish, on a full example page —
  await t.ev(`localStorage.clear(); setTimeout(() => location.href = location.pathname + '?ex=aaliyah-grant', 30); return 1`); await t.sleep(3500);
  await t.ev(`document.querySelector('[data-v=visitor]').click(); return 1`); await t.sleep(2200);
  const vis = await t.ev(`const f = document.querySelector('#canvas iframe.is-front') || document.querySelector('#canvas iframe'); const d = f.contentDocument; return { stats: !!d.querySelector('[data-section=stats]'), contact: !!d.querySelector('.nav-cta:not(.nav-cta-film)'), film: !!d.querySelector('.nav-cta-film'), hero: !!d.querySelector('[data-section=hero]') }`);
  expect('visitor view: only what a published page shows', vis.hero && vis.stats && !vis.contact, vis);
  // The examples are fictional, with no real video links, so a visitor gets no film button at all (Astra B02;
  // a page with a working link is covered by check-visibility.js). And never a contact button at launch.
  expect('visitor view: no film button without a working link', !vis.film, vis);
  await t.ev(`document.querySelector('[data-v=edit]').click(); return 1`); await t.sleep(800);
  await t.clickSel('#publish-btn'); await t.sleep(700);
  const slug = (v) => t.ev(`const i = document.querySelector('#pub-slug'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return { v: i.value, msg: document.querySelector('.pub-check').textContent, go: !document.querySelector('.pub-go').disabled }`);
  const taken = await slug('aaliyahgrant');
  expect('a taken name is refused, with another to try', !taken.go && taken.msg.startsWith('That one’s taken. Try aaliyahgrant-2'), taken);
  const reserved = await slug('pricing');
  expect('a reserved name is refused', !reserved.go && reserved.msg.startsWith('That name is reserved'), reserved);
  const bad = await slug('9lives');
  expect('a name must start with a letter', !bad.go, bad);
  const typed = await slug('Aaliyah Grant 11!');
  expect('typing is cleaned to a link name', typed.v === 'aaliyah-grant-11' && typed.go, typed);
  const behind = await t.ev(`const d = document.querySelector('.pub'), bar = d.querySelector('.pub-stick'), out = []; d.scrollTop = 0;
    for (const e of d.querySelectorAll('button,input,a')) { if (bar.contains(e)) continue; e.focus(); await new Promise((r) => setTimeout(r, 60)); const r = e.getBoundingClientRect(), b = bar.getBoundingClientRect(); if (r.height && r.bottom > b.top + 1 && r.top < b.bottom) out.push(e.className || e.id); } d.scrollTop = 0; return out`);
  expect('nothing you Tab to hides behind the Publish bar', !behind.length, behind);
  const review = await t.ev(`return Object.fromEntries([...document.querySelectorAll('.pub-rows>div')].map(r=>[r.querySelector('dt').textContent,r.querySelector('dd').textContent]))`);
  expect('the review shows the real words and numbers going public', review.Name === 'Aaliyah Grant' && /\d/.test(review.Stats || '') && !!review.School && /words/.test(review.Story || ''), review);
  expect('private things are named as private', /Not public yet, so visitors won’t see: gallery/.test(await t.ev(`return document.querySelector('.pub-card').textContent`)), 'missing');
  await t.shot('publish-' + W);
  await t.clickSel('.pub-go'); await t.sleep(600);
  const live = await t.ev(`return { title: document.querySelector('#pub-title').textContent, url: document.querySelector('.pub-url').textContent, bar: document.querySelector('#publish-btn').textContent, slug: Athlesite.studio.store.get().data.slug }`);
  expect('publishing goes live at the chosen link', live.title === 'Your page is live' && live.url === 'athlesite.com/aaliyah-grant-11' && live.bar === 'Published' && live.slug === 'aaliyah-grant-11', live);
  await t.shot('live-' + W);
  // After publishing, edits stay private until "Publish changes"; only what visitors see counts.
  await t.clickSel('.pub-done'); await t.sleep(400);
  const bar = () => t.ev(`const b = document.querySelector('#publish-btn'); return b.getAttribute('aria-label') || b.textContent`); // its accessible name
  await t.ev(`Athlesite.studio.store.commit((p) => { p.data.gallery[0].caption = 'New caption'; }, { kind: 'content' }); return 1`); await t.sleep(300);
  expect('an edit nobody can see yet (gallery) leaves the page published as is', (await bar()) === 'Published', await bar());
  await t.ev(`Athlesite.studio.store.commit((p) => { p.data.bio = 'New bio for the test.'; }, { kind: 'content' }); return 1`); await t.sleep(300);
  expect('a public edit (bio) waits for “Publish changes”', (await bar()) === 'Publish changes', await bar());
  await t.clickSel('#publish-btn'); await t.sleep(600);
  expect('…which explains the changes are private until published', (await t.ev(`return document.querySelector('#pub-title').textContent`)) === 'Publish your changes?', await t.ev(`return document.querySelector('#pub-title').textContent`));
  const diff = await t.ev(`return [...document.querySelectorAll('.pub-rows>div')].map(r=>r.querySelector('dt').textContent+' | '+r.querySelector('dd').textContent)`);
  expect('…and lists only what changes', diff.length === 1 && /^StoryChanged \| “New bio/.test(diff[0]), diff);
  await t.shot('changes-' + W);
  await t.clickSel('.pub-go'); await t.sleep(500);
  expect('publishing the changes brings it up to date', (await bar()) === 'Published' && (await t.ev(`return document.querySelector('#pub-title').textContent`)) === 'Your changes are live', await bar());
  expect('the editor marks the one section that isn’t public yet', (await t.ev(`return document.querySelectorAll('.sec-row .sec-lock').length`)) === 1, await t.ev(`return document.querySelectorAll('.sec-row .sec-lock').length`));
  // The warning about an email address or phone number typed into something public: real ones only (sweep, 2026-12-28).
  await t.clickSel('.pub-done'); await t.sleep(300);
  const warned = await t.ev(`const st = Athlesite.studio.store, bio = st.get().data.bio, Z = (ms) => new Promise((r) => setTimeout(r, ms)), out = [];
    for (const s of ['2023 2024 2025 2026', '2022-23 2023-24 2024-25', '10.42 21.05 47.9 1:52', '614-555-0134', '(614) 555 0134', '6145550134', '+44 7700 900123', 'me@x.co']) {
      st.commit((p) => { p.data.bio = 'Captain. ' + s + ' and more.'; }, { kind: 'content' }); document.querySelector('#publish-btn').click(); await Z(420); out.push(/email address or phone number/.test(document.querySelector('.pub').innerText)); document.querySelector('dialog[open]').close(); await Z(120); }
    st.commit((p) => { p.data.bio = bio; }, { kind: 'content' }); await Z(200); return out`);
  expect('the phone and email warning: never for seasons or race times, always for real ones', warned.join() === 'false,false,false,true,true,true,true,true', warned);
  await t.clickSel('#publish-btn'); await t.sleep(600);
  const stick = await t.ev(`const g = document.querySelector('.pub-done') || document.querySelector('.pub-go'); return !!g`);
  expect('back to an up-to-date page', stick && (await bar()) === 'Published', await bar());
  // Unpublish asks first (Astra T08): "Keep it live" changes nothing, "Unpublish" takes it down.
  await t.ev(`document.querySelector('.pub-unpub').scrollIntoView({ block: 'center' }); return 1`);
  await t.clickSel('.pub-unpub'); await t.sleep(400);
  expect('unpublish asks first, with Keep it live focused', (await t.ev(`return document.activeElement.classList.contains('pub-keep') && /Unpublish athlesite/.test(document.querySelector('#pub-title').textContent)`)), await t.ev(`return document.querySelector('#pub-title').textContent`));
  await t.clickSel('.pub-keep'); await t.sleep(300);
  expect('Keep it live keeps it live', (await bar()) === 'Published', await bar());
  await t.ev(`document.querySelector('.pub-unpub').scrollIntoView({ block: 'center' }); return 1`);
  await t.clickSel('.pub-unpub'); await t.sleep(300);
  await t.clickSel('.pub-unpub-yes'); await t.sleep(500);
  expect('unpublish takes it back', (await t.ev(`return document.querySelector('#publish-btn').textContent`)) === 'Publish' && !(await t.ev(`return document.querySelector('dialog.pub').open`)), 'still live');
  // Their link stays theirs (both founders, 2026-12-22): publishing again offers no other one.
  await t.clickSel('#publish-btn'); await t.sleep(600);
  const again = await t.ev(`const d = document.querySelector('dialog.pub'); return { field: !!d.querySelector('#pub-slug'), text: d.innerText, go: !d.querySelector('.pub-go').disabled, on: document.activeElement.className }`);
  expect('published before: the same link, not a field, and Publish is ready', !again.field && again.go && /pub-go/.test(again.on) && /athlesite\.com\/aaliyah-grant-11/.test(again.text) && /same link as before/.test(again.text), again);
  await t.shot('again-' + W);
  await t.clickSel('.pub-go'); await t.sleep(600);
  expect('…and it goes live there again', (await t.ev(`return document.querySelector('.pub-url').textContent`)) === 'athlesite.com/aaliyah-grant-11' && (await bar()) === 'Published', await bar());
  await t.clickSel('.pub-done'); await t.sleep(300);
  // Hiding Details takes height and weight off everything public, and says so.
  await t.ev(`Athlesite.studio.store.commit((p) => { p.data.heightIn = 73; p.data.weightLb = 187; p.design.hidden = []; }, { kind: 'content' }); return 1`); await t.sleep(300);
  await t.clickSel('#publish-btn'); await t.sleep(500); await t.clickSel('.pub-go'); await t.sleep(500); await t.clickSel('.pub-done'); await t.sleep(300);
  await t.ev(`Athlesite.studio.store.commit((p) => { p.design.hidden = ['details']; }, { kind: 'design' }); return 1`); await t.sleep(300);
  expect('hiding Details is a change to publish', (await bar()) === 'Publish changes', await bar());
  const off = await t.ev(`const A = Athlesite, p = A.studio.store.get(), out = []; const text = (h) => new DOMParser().parseFromString(h, 'text/html').body.textContent;
    for (const look of Object.keys(A.LOOKS)) { const q = structuredClone(p); q.data.stats = []; q.design.look = look; q.design.palette = ''; q.design.type = ''; q.design.layout.cover = ''; q.design.hidden = ['details'];
      const pub = A.publicView(q); if (pub.data.heightIn || pub.data.weightLb) out.push(look + ' data');
      for (const [n, h] of [['full', A.renderSite(q, { intro: 'never' })], ['public', A.renderSite(pub, { intro: 'never' })], ['card', A.renderCard(q)]]) if (/6.1″|6'1|6’1|187/.test(text(h).replace(/\\{[^}]*\\}/g, ''))) out.push([look, n].join(' ')); }
    const on = structuredClone(p); on.design.hidden = []; on.data.stats = []; on.design.look = 'cinematic'; on.design.palette = ''; on.design.type = '';
    return { out, seenWhenShown: /187/.test(text(A.renderSite(A.publicView(on), { intro: 'never' }))) && A.publicView(on).data.heightIn === 73, kept: p.data.heightIn === 73 }`);
  expect('…and height and weight leave every look, cover, card and the public data; the draft keeps them', !off.out.length && off.seenWhenShown && off.kept, off);
  await t.clickSel('#publish-btn'); await t.sleep(500); await t.clickSel('.pub-go'); await t.sleep(500); await t.clickSel('.pub-done'); await t.sleep(200);
  // Another athlete's page chooses its own link.
  await t.ev(`Athlesite.studio.store.load(Athlesite.normalizeProfile(Athlesite.EXAMPLES['maya-rodriguez'])); return 1`); await t.sleep(700);
  await t.clickSel('#publish-btn'); await t.sleep(500);
  expect('a different page picks its own link, and is told it can’t change later', await t.ev(`const d = document.querySelector('dialog.pub'); return !!d.querySelector('#pub-slug') && /can’t change your link after you publish/.test(d.innerText)`), await t.ev(`return document.querySelector('dialog.pub').innerText.slice(0, 300)`));
  await t.shot('first-' + W);
  await t.clickSel('.pub-cancel'); await t.sleep(200);
  expect('no sideways scroll', !(await t.ev('return document.documentElement.scrollWidth > innerWidth')), 'scrolls');
  t.log('PROBLEMS ' + (P.length ? P.join('; ') : 'none'));
};
