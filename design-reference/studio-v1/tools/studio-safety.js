// Steps for drive.js: the six "must fix" findings from Astra's v1.10 review, reproduced and checked, plus the
// double-click on Publish. Run at 1440×900 and 390×844. Must print PROBLEMS none.
//  #01 Share sends only the published page's name, never a newer draft name.
//  #02 Choosing Visitor hides the editing page (private fields) at once, before the visitor's page is ready.
//  #03 An emoji at the start of a name renders (initials take a whole character).
//  #04 Opening another page is never live at the last page's link.
//  #05 Another tab's newer save is never overwritten: taken over quietly, or a pause that asks.
//  #06 Opening an example never replaces the athlete's own draft.
//  #08 A double click on Publish doesn't land on Unpublish.
// node tools/drive.js tools/studio-safety.js file:///…/studio-v1/studio.html <outDir> 1440 900
module.exports = async (t) => {
  const P = [];
  const expect = (label, ok, got) => { t.log((ok ? 'ok   ' : 'FAIL ') + label + (ok ? '' : '  got: ' + JSON.stringify(got))); if (!ok) P.push(label); };
  const W = await t.ev('return innerWidth');
  const go = async (q) => { await t.ev(`setTimeout(() => location.href = location.pathname + ${JSON.stringify(q)}, 30); return 1`); await t.sleep(3200); };
  const S = 'Athlesite.studio.store';
  const publishAs = async (slug) => {
    await t.ev(`document.querySelector('#publish-btn').click(); return 1`); await t.sleep(700);
    await t.ev(`const i=document.getElementById('pub-slug'); i.value=${JSON.stringify(slug)}; i.dispatchEvent(new Event('input',{bubbles:true})); return 1`); await t.sleep(600);
    await t.ev(`document.querySelector('.pub-go').click(); return 1`); await t.sleep(900);
  };

  // #06 · an example never replaces the athlete's own draft
  await t.ev(`localStorage.clear(); return 1`);
  await go('?ex=jordan-bell');
  await t.ev(`localStorage.setItem('athlesite-studio-v1', JSON.stringify({version:1, rev:'mine', profile: Object.assign(Athlesite.createEmptyProfile(), {data: Object.assign(Athlesite.createEmptyProfile().data, {firstName:'Avery', lastName:'Stone', city:'Miami'})})})); return 1`);
  await go('?ex=jordan-bell'); await t.sleep(1200);
  await t.ev(`${S}.commit((p)=>{p.data.bio='edited the example';}, {kind:'content'}); return 1`); await t.sleep(900);
  const own = await t.ev(`const r=JSON.parse(localStorage.getItem('athlesite-studio-v1')); return r && r.profile.data.firstName`);
  expect('#06 browsing and editing an example leaves the own draft (Avery) alone', own === 'Avery', own);
  await go('');
  expect('#06 …and plain Studio opens Avery', (await t.ev(`return ${S}.get().data.firstName`)) === 'Avery', await t.ev(`return ${S}.get().data.firstName`));

  // #05 · another tab's newer save
  const otherTabSaves = (first) => t.ev(`const raw=JSON.parse(localStorage.getItem('athlesite-studio-v1')); raw.profile.data.firstName=${JSON.stringify(first)}; raw.rev='other-'+Date.now(); const v=JSON.stringify(raw); localStorage.setItem('athlesite-studio-v1', v); dispatchEvent(new StorageEvent('storage',{key:'athlesite-studio-v1', newValue:v, storageArea:localStorage})); return 1`);
  await otherTabSaves('Cameron'); await t.sleep(500);
  expect('#05 with nothing unsaved here, another tab\'s save is taken over', (await t.ev(`return ${S}.get().data.firstName`)) === 'Cameron', await t.ev(`return ${S}.get().data.firstName`));
  await t.ev(`${S}.commit((p)=>{p.data.city='Tampa';}, {kind:'content', key:'data.city'}); return 1`);
  await otherTabSaves('Dana'); await t.sleep(700);
  const clash = await t.ev(`const c=document.querySelector('.clash'); const r=JSON.parse(localStorage.getItem('athlesite-studio-v1')); return {shown:!!c && !c.hidden, stored:r.profile.data.firstName, here:${S}.get().data.city, status:document.getElementById('save-state').textContent}`);
  expect('#05 with an unsaved edit here, saving pauses and asks (nothing overwritten)', clash.shown && clash.stored === 'Dana' && clash.here === 'Tampa' && /Paused/.test(clash.status), clash);
  await t.ev(`document.querySelector('.clash-mine').click(); return 1`); await t.sleep(400);
  const kept = await t.ev(`const r=JSON.parse(localStorage.getItem('athlesite-studio-v1')); return {city:r.profile.data.city, hidden:document.querySelector('.clash').hidden}`);
  expect('#05 "Keep what I typed here" saves this version', kept.city === 'Tampa' && kept.hidden, kept);

  // #01 + #04 + #08 · publishing
  await t.ev(`localStorage.clear(); return 1`);
  await go('?ex=jordan-bell');
  await t.ev(`window.__shared=[]; navigator.share = async (d) => { window.__shared.push(d); }; return 1`);
  await t.ev(`document.querySelector('#publish-btn').click(); return 1`); await t.sleep(700);
  await t.ev(`const i=document.getElementById('pub-slug'); i.value='safety-check'; i.dispatchEvent(new Event('input',{bubbles:true})); return 1`); await t.sleep(600);
  // #08: two clicks of one press, 55 ms apart, at the same spot
  const r = await t.ev(`const b=document.querySelector('.pub-go').getBoundingClientRect(); return {x:b.left+b.width/2, y:b.top+b.height/2}`);
  await t.click(r.x, r.y); await t.sleep(55);
  await t.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 2 });
  await t.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 2 }); await t.sleep(900);
  const after = await t.ev(`return document.querySelector('#pub-title').textContent`);
  expect('#08 a double click on Publish ends on "Your page is live" (not Unpublish)', after === 'Your page is live', after);
  await t.ev(`document.querySelector('.pub-x').click(); return 1`); await t.sleep(500);
  await t.ev(`${S}.commit((p)=>{p.data.firstName='Unreleased';}, {kind:'content'}); return 1`); await t.sleep(500);
  await t.ev(`document.querySelector('#publish-btn').click(); return 1`); await t.sleep(900);
  await t.ev(`navigator.share = async (d) => { window.__shared.push(d); }; document.querySelector('.pub-share')?.click(); return 1`); await t.sleep(400);
  const shared = await t.ev(`return window.__shared[0] || null`);
  expect('#01 Share sends the published name (Jordan Bell), not the draft one', shared && /Jordan Bell/.test(shared.title) && !/Unreleased/.test(shared.title) && /safety-check$/.test(shared.url), shared);
  await t.ev(`document.querySelector('dialog[open] .pub-x')?.click(); return 1`); await t.sleep(400);
  await t.ev(`${S}.load(Athlesite.normalizeProfile(Athlesite.EXAMPLES['maya-rodriguez'])); return 1`); await t.sleep(600);
  const bar = await t.ev(`return document.querySelector('#publish-btn').textContent`);
  expect('#04 another page opened is not live at the last page\'s link', bar === 'Publish', bar);

  // #03 · an emoji first
  await t.ev(`${S}.commit((p)=>{p.data.firstName='🏀Alex';}, {kind:'content'}); return 1`); await t.sleep(1800);
  const emoji = await t.ev(`const f=document.querySelector('.pv-frame.is-front'); const d=f&&f.contentDocument; return {name:d?(d.body.textContent.includes('Alex')):false, init:Athlesite.initials({firstName:'🏀Alex', lastName:'Rodriguez'})}`);
  expect('#03 an emoji at the start of a name renders, initials "AR"', emoji.name && emoji.init === 'AR', emoji);

  // #02 · Visitor hides the editing page at once
  await t.ev(`${S}.commit((p)=>{p.data.gallery=[{src:'assets/img/team-line.webp',alt:'PRIVATE SCHOOL',caption:'PRIVATE SCHOOL'}];}, {kind:'content'}); return 1`); await t.sleep(1800);
  const veil = await t.ev(`const b=document.querySelector('#mode-slot [data-v=visitor]'); b.click(); const fs=[...document.querySelectorAll('.pv-frame')]; return fs.map(f=>({front:f.classList.contains('is-front'), hidden:getComputedStyle(f).visibility==='hidden', private:!!(f.contentDocument && f.contentDocument.body && f.contentDocument.body.innerHTML.includes('PRIVATE SCHOOL'))}))`);
  expect('#02 the moment Visitor is chosen, no visible frame shows private fields', veil.every((f) => f.hidden || !f.private), veil);
  await t.sleep(1500);
  const settled = await t.ev(`const f=document.querySelector('.pv-frame.is-front'); return {visible:getComputedStyle(f).visibility!=='hidden', private:f.contentDocument.body.innerHTML.includes('PRIVATE SCHOOL')}`);
  expect('#02 …then the visitor\'s page shows, without them', settled.visible && !settled.private, settled);

  // ———— Astra's retest of #04 and the scratch copy (v1.10) ————
  const path = require('path');
  const live = () => t.ev(`return document.querySelector('#publish-btn').textContent`);
  // R1 · published here; another tab imports a different athlete; this tab takes that save over.
  await t.ev(`localStorage.clear(); sessionStorage.clear(); return 1`);
  await go('?ex=jordan-bell');
  await t.ev(`Athlesite.studio.store.useScratch(false); ${S}.load(${S}.get()); return 1`); await t.sleep(700); // Jordan as the own draft
  await publishAs('r1-jordan'); await t.ev(`document.querySelector('dialog[open] .pub-x')?.click(); return 1`); await t.sleep(400);
  expect('R1 setup: Jordan is live', (await live()) === 'Published', await live());
  await t.ev(`const raw=JSON.parse(localStorage.getItem('athlesite-studio-v1')); raw.profile=Athlesite.normalizeProfile(Athlesite.EXAMPLES['maya-rodriguez']); raw.rev='other-'+Date.now(); raw.page='another-page'; const v=JSON.stringify(raw); localStorage.setItem('athlesite-studio-v1', v); dispatchEvent(new StorageEvent('storage',{key:'athlesite-studio-v1', newValue:v, storageArea:localStorage})); return 1`); await t.sleep(700);
  const r1 = { name: await t.ev(`return ${S}.get().data.firstName`), bar: await live() };
  expect('R1 another tab importing a different athlete: this tab shows Maya, not live at Jordan\'s link', r1.name === 'Maya' && r1.bar === 'Publish', r1);
  // R2 · import a different athlete, publish it, then Undo back past the import.
  await go('?ex=jordan-bell');
  await t.ev(`Athlesite.studio.store.useScratch(false); ${S}.load(${S}.get()); return 1`); await t.sleep(700);
  await t.send('DOM.enable');
  const input = await t.send('Runtime.evaluate', { expression: `document.getElementById('open-file')` });
  await t.send('DOM.setFileInputFiles', { objectId: input.result.result.objectId, files: [path.resolve(__dirname, '../examples/maya-rodriguez.json')] });
  await t.sleep(1500);
  expect('R2 setup: the file opened (Maya)', (await t.ev(`return ${S}.get().data.firstName`)) === 'Maya', await t.ev(`return ${S}.get().data.firstName`));
  await publishAs('r2-maya'); await t.ev(`document.querySelector('dialog[open] .pub-x')?.click(); return 1`); await t.sleep(400);
  expect('R2 setup: Maya is live', (await live()) === 'Published', await live());
  for (let i = 0; i < 2; i++) { await t.ev(`document.getElementById('undo').click(); return 1`); await t.sleep(500); }
  const r2 = { name: await t.ev(`return ${S}.get().data.firstName`), bar: await live() };
  expect('R2 Undo back past the import: Jordan again, and not live at Maya\'s link', r2.name === 'Jordan' && r2.bar === 'Publish', r2);
  // R3 · the example scratch copy belongs to this tab: another example tab's save can't replace it.
  await go('?ex=jordan-bell');
  await t.ev(`${S}.commit((p)=>{p.data.bio='scratch edit';}, {kind:'content'}); return 1`); await t.sleep(900);
  const where = await t.ev(`return {local:localStorage.getItem('athlesite-studio-v1-example') !== null, session:sessionStorage.getItem('athlesite-studio-v1-example') !== null}`);
  expect('R3 an example\'s scratch copy is this tab\'s own (not shared with other tabs)', !where.local && where.session, where);
  await t.ev(`const v=JSON.stringify({version:1, rev:'other-ex', page:'other-ex', profile: Athlesite.normalizeProfile(Athlesite.EXAMPLES['maya-rodriguez'])}); dispatchEvent(new StorageEvent('storage',{key:'athlesite-studio-v1-example', newValue:v, storageArea:localStorage})); return 1`); await t.sleep(600);
  expect('R3 …and another example tab\'s save leaves this one alone', (await t.ev(`return ${S}.get().data.firstName`)) === 'Jordan', await t.ev(`return ${S}.get().data.firstName`));

  t.log('PROBLEMS ' + (P.length ? P.join(' | ') : 'none'));
};
