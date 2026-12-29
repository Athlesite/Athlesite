/*
 * Athlesite Studio — wiring: top bar, preview, panel, keyboard, and the phone bottom sheet.
 */
(function () {
  const A = window.Athlesite, S = A.studio, store = S.store;
  const $ = (s) => document.querySelector(s);
  const narrow = () => innerWidth < 800;

  // Screen-reader announcements (moves, remixes, undo).
  const live = $('#studio-live');
  const announce = (msg) => { live.textContent = ''; setTimeout(() => (live.textContent = msg), 30); };
  S.announce = announce;

  // — Phone: the panel is a bottom sheet (peek / half / full) —
  const panelEl = $('#panel'), handle = $('#sheet-handle');
  const SHEET = ['peek', 'half', 'full'];
  // Astra A4. Expose detents directly. Keep drag, keyboard and the previous height.
  const rail = document.createElement('div');
  rail.className = 'sheet-tools';
  handle.before(rail); rail.append(handle);
  handle.insertAdjacentHTML('beforeend','<b>Tools</b>');
  const sizes = SHEET.map((state,i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = ['Peek','Split','Full'][i];
    b.setAttribute('aria-label', ['Lower tools','Split preview and tools','Expand tools'][i]);
    b.setAttribute('aria-pressed',String(i === 0));
    b.onclick = () => setSheet(state);
    rail.append(b); return b;
  });
  let onSheet = null; // set once the preview exists
  // How much of the page each sheet height covers (the preview keeps picked things above it).
  const sheetCover = (state) => (!narrow() || state === 'away' ? 0 : state === 'full' ? innerHeight : state === 'half' ? innerHeight * 0.52 : 132);
  function setSheet(state) {
    // v1.9 phones: My page and Design fill the screen; Preview is the page alone. No in-between heights.
    if (S.phoneDock && S.phoneDock.on() && (state === 'peek' || state === 'half')) state = 'full';
    panelEl.dataset.sheet = state;
    sizes.forEach((b,i) => b.setAttribute('aria-pressed',String(state === SHEET[i]))); // Astra A4
    if (onSheet) onSheet(state);
    panelEl.style.transform = '';
    handle.setAttribute('aria-expanded', String(state !== 'peek'));
    handle.setAttribute('aria-label', state === 'full' ? 'Show less of the tools' : 'Show more tools');
  }
  handle.addEventListener('click', () => {
    if (handle._dragged) { handle._dragged = false; return; }
    const i = SHEET.indexOf(panelEl.dataset.sheet);
    setSheet(i === SHEET.length - 1 ? 'peek' : SHEET[i + 1]);
  });
  // Working on a gallery photo (its caption, or what stays in frame) brings it onto the page's Album.
  const photoWork = (e) => {
    if (openScreen !== 'section:gallery') return;
    const row = e.target.closest('[data-fieldkey^="data.gallery."]'), thumb = e.target.closest('.focus-thumbs [data-i]');
    const i = row ? row.dataset.fieldkey.split('.')[2] : thumb ? thumb.dataset.i : null;
    if (i !== null) preview.showPhoto(i);
  };
  panelEl.addEventListener('focusin', photoWork);
  panelEl.addEventListener('click', photoWork);
  // Keyboard on phones: Tab into a tool that's below the lowered sheet and the sheet rises to full,
  // then the tool scrolls into view. Only for Tab: tapping the page also focuses a field, and that
  // keeps its own half-height sheet (the tapped thing stays above it).
  let tabbedAt = 0;
  addEventListener('keydown', (e) => { if (e.key === 'Tab') tabbedAt = performance.now(); }, true);
  panelEl.addEventListener('focusin', (e) => {
    if (!narrow() || performance.now() - tabbedAt > 400 || rail.contains(e.target) || panelEl.dataset.sheet === 'full') return;
    if (e.target.getBoundingClientRect().bottom <= innerHeight - 4) return;
    setSheet('full');
    setTimeout(() => e.target.isConnected && e.target.scrollIntoView({ block: 'nearest' }), 380);
  });
  // The on-screen keyboard on phones covers the bottom of the screen, where a half or peek sheet keeps
  // its fields. While someone types in the tools, the sheet rises to full and the field scrolls to just
  // above the keyboard; when the keyboard goes away, the sheet goes back to where it was.
  const vv = window.visualViewport;
  let sheetBeforeKeys = '';
  const isField = (el) => el && panelEl.contains(el) && el.matches('input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=file]),textarea,select,[contenteditable=true]');
  const keyboardUp = () => vv && vv.height < innerHeight * 0.8;
  function keepFieldAboveKeys() {
    if (!narrow() || !vv) return;
    const el = document.activeElement;
    if (keyboardUp() && isField(el)) {
      if (panelEl.dataset.sheet !== 'full') { sheetBeforeKeys = panelEl.dataset.sheet; setSheet('full'); }
      // After the sheet has risen: bring the field up just above the keyboard, inside its own screen.
      setTimeout(() => {
        if (!el.isConnected || document.activeElement !== el) return;
        const screen = el.closest('.screen'), r = el.getBoundingClientRect(), bottom = vv.offsetTop + vv.height - 16;
        if (screen && r.bottom > bottom) screen.scrollTop += r.bottom - bottom;
        else if (screen && r.top < vv.offsetTop + 64) screen.scrollTop -= vv.offsetTop + 64 - r.top;
      }, 460);
    } else if (!keyboardUp() && sheetBeforeKeys) {
      setSheet(sheetBeforeKeys);
      sheetBeforeKeys = '';
    }
  }
  if (vv) vv.addEventListener('resize', keepFieldAboveKeys);
  panelEl.addEventListener('focusin', (e) => { if (isField(e.target) && keyboardUp()) keepFieldAboveKeys(); });
  // Drag the handle; let go and it snaps to the nearest height.
  handle.addEventListener('pointerdown', (e) => {
    if (!narrow()) return;
    handle._dragged = false; // Astra A4. A cancelled drag must not consume the next tap.
    handle.setPointerCapture(e.pointerId);
    const y0 = e.clientY, H = panelEl.offsetHeight;
    const start = new DOMMatrix(getComputedStyle(panelEl).transform).m42;
    panelEl.classList.add('is-dragging');
    const move = (ev) => {
      const y = Math.min(H - 96, Math.max(0, start + ev.clientY - y0));
      if (Math.abs(ev.clientY - y0) > 4) handle._dragged = true;
      panelEl.style.transform = `translateY(${y}px)`;
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      panelEl.classList.remove('is-dragging');
      if (!handle._dragged) return;
      const y = new DOMMatrix(getComputedStyle(panelEl).transform).m42, visible = H - y;
      const snaps = { peek: 132, half: innerHeight * 0.52, full: H };
      setSheet(Object.keys(snaps).reduce((a, b) => (Math.abs(snaps[b] - visible) < Math.abs(snaps[a] - visible) ? b : a)));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });

  // — Preview and panel —
  // data-item lists on the page → the section that edits them and the field to put the cursor in.
  const ITEM_SECTION = { stats: 'stats', highlightLinks: 'film', results: 'results', milestones: 'milestones', gallery: 'gallery' };
  const ITEM_FIELD = { stats: 'value', highlightLinks: 'label', results: 'a', milestones: 'title', gallery: 'caption' };
  let openScreen = 'home';
  const preview = S.createPreview($('#canvas'), {
    onPick: ({ section, field, item }) => {
      if (narrow() && panelEl.dataset.sheet === 'peek') setSheet('half');
      // A stat, video, result, milestone or photo opens its own row (even when it was clicked on the cover).
      const [list, index] = item ? item.split(':') : [];
      if (ITEM_SECTION[list]) {
        // What they tapped is on screen already: don't scroll to the section, only keep it above the sheet.
        panel.go('section:' + ITEM_SECTION[list], { focusTitle: false, scroll: false });
        panel.focusField(`data.${list}.${index}.${ITEM_FIELD[list]}`);
        preview.reveal(item);
      } else {
        panel.go('section:' + section, { focusTitle: false, scroll: narrow() });
        if (field) panel.focusField((S.fieldFor && S.fieldFor[field]) || field);
      }
    },
    onKey: (e) => keys(e),
    onReady: () => document.body.classList.add('is-ready'),
    drop: {
      over: (spot, dt) => S.drops.over(spot, dt),
      on(spot, dt) {
        const f = [...dt.files].find(S.files.looksLikePageFile);
        if (f) return openPage(f); // a saved page opens wherever it's dropped
        if (S.drops.isWebPicture(dt)) return toast(S.drops.NOT_A_FILE, { error: true });
        if (!dt.files.length) return;
        if (!spot) return toast('Go back to Edit to add photos.', { error: true });
        S.drops.put(S.drops.resolve(spot, dt.files.length), dt.files);
      },
      paste: (e) => S.drops.paste(e, spotOfScreen(document.activeElement)),
    },
  });
  /** Where a photo would go from the tools: the section that's open, or the row or video under the pointer. */
  function spotOfScreen(el) {
    const row = el && el.closest && el.closest('.sec-row');
    if (row) return { section: row.dataset.key };
    const key = openScreen.startsWith('section:') ? openScreen.slice(8) : '', video = key === 'film' && el && el.closest && el.closest('.list-row');
    return { section: key, item: video ? `highlightLinks:${[...video.parentElement.children].indexOf(video)}` : '' };
  }
  // Astra A4. Move between tools without losing sheet height.
  const jump = document.createElement('select');
  jump.className = 'tool-jump'; jump.setAttribute('aria-label','Jump to another section');
  const panel = S.createPanel($('#panel-inner'), { preview, announce, onScreen(id) {
    openScreen = id;
    if (S.phoneDock) S.phoneDock.screen(id);
    if (narrow() && id !== 'home' && panelEl.dataset.sheet === 'peek') setSheet('half');
    jump.hidden = id === 'home';
    jump.replaceChildren(new Option('Jump to…',''),new Option('Design','design'));
    for (const k of ['cover',...S.effectiveOrder(store.get())]) {
      const title = k === 'cover' ? 'Cover' : A.sectionTitles(store.get())[k] || k;
      jump.add(new Option(title,'section:'+k));
    }
  }});
  panelEl.querySelector('.panel-head').append(jump);
  jump.onchange = () => { const dest = jump.value; jump.value = ''; if (dest) panel.go(dest); };
  onSheet = (state) => preview.setInset(sheetCover(state));
  onSheet(panelEl.dataset.sheet);
  addEventListener('resize', () => onSheet(panelEl.dataset.sheet));

  // — Top bar —
  const device = S.ui.Seg({ label: 'Preview size', onPick: (v) => preview.setDevice(v) });
  device.items([{ id: 'desktop', label: 'Desktop' }, { id: 'phone', label: 'Phone' }]);
  // Two small icons (the words are their names for screen readers and on hover), so Edit / Preview leads.
  device.el.classList.add('seg-icons');
  for (const [v, d] of [['desktop', '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M9 20h6M12 16.5V20"/>'], ['phone', '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 17.8h2"/>']]) {
    const b = device.el.querySelector(`[data-v=${v}]`);
    b.title = b.textContent + ' size'; b.setAttribute('aria-label', b.textContent);
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  }
  device.set('desktop', true);
  $('#device-slot').append(device.el);

  // Phones: in visitor view the page can also be seen the way a computer shows it, shrunk to fit,
  // so an athlete building on their phone can check the desktop page without another device.
  // Editing always uses the phone view (a quarter-size page is too small to tap).
  let smallPick = 'phone';
  const small = S.ui.Seg({ label: 'See your page on', onPick: (v) => {
    smallPick = v; preview.setSmallView(v);
    announce(v === 'computer' ? 'Computer view: your page as a laptop shows it, shrunk to fit your screen.' : 'Phone view.');
  } });
  small.items([{ id: 'phone', label: 'Phone' }, { id: 'computer', label: 'Computer' }]);
  small.set('phone', true);
  const smallWrap = document.createElement('div');
  smallWrap.className = 'pv-size';
  smallWrap.append(small.el);
  // Its own strip above the page on phones (visitor view only), so it never sits on the page (Astra B06).
  $('#canvas').before(smallWrap);
  // v1.15: Preview says what it leaves out and why. A line above the page on computers; on phones a button in the
  // strip above, and the same words once when Preview opens.
  const left = document.createElement('p');
  left.className = 'pv-left'; left.hidden = true;
  $('#canvas').append(left);
  const leftBtn = document.createElement('button');
  leftBtn.type = 'button'; leftBtn.className = 'link-btn pv-left-btn'; leftBtn.textContent = 'What’s missing?'; leftBtn.hidden = true;
  smallWrap.append(leftBtn);
  leftBtn.addEventListener('click', () => toast(left.textContent, { long: true }));
  function syncLeft() {
    const words = document.body.classList.contains('is-visitor') && S.leftOut ? S.leftOut(store.get()) : '';
    left.textContent = words; left.hidden = !words; leftBtn.hidden = !words;
    preview.setTopBar(words && !narrow() ? left.offsetHeight : 0);
    return words;
  }
  addEventListener('resize', () => { if (!left.hidden) syncLeft(); });
  store.subscribe(() => syncLeft());

  let sheetBeforeVisit = '';
  const showMode = (v) => {
    preview.setMode(v); document.body.classList.toggle('is-visitor', v === 'visitor');
    preview.setSmallView(v === 'visitor' ? smallPick : 'phone');
    // Phones: a visitor sees the page, not the tools. The sheet drops to its handle and comes back
    // to where it was on Edit (a full sheet used to cover the whole page in visitor view).
    if (narrow()) {
      // The tools slide fully away so the whole page is the visitor's; Edit brings them back where they were.
      if (v === 'visitor') { sheetBeforeVisit = panelEl.dataset.sheet; setSheet('away'); }
      else if (sheetBeforeVisit) { setSheet(sheetBeforeVisit); sheetBeforeVisit = ''; }
      requestAnimationFrame(() => preview.layout());
    }
    announce(v === 'visitor' ? 'Viewing as a visitor: only what your published page shows. Clicks work like on your real page.' : 'Editing. Click anything on your page to change it.');
    // Visitor view shows the draft as it would be published, so say so when it differs from the live page (Astra T23).
    const waiting = v === 'visitor' && S.publishState && S.publishState.pending() ? 'Public preview, with changes you haven’t published yet.' : '';
    const missing = syncLeft();
    if (waiting || (missing && narrow())) toast([waiting, narrow() ? missing : ''].filter(Boolean).join(' '), { long: narrow() && !!missing });
  };
  const mode = S.ui.Seg({ label: 'Preview mode', onPick: showMode });
  mode.items([{ id: 'edit', label: 'Edit' }, { id: 'visitor', label: 'Preview' }]);
  mode.set('edit', true);
  $('#mode-slot').append(mode.el);

  $('#play').addEventListener('click', () => preview.play());
  // Undo and Redo show what came back: the page goes to it and outlines it for a moment. Where the page can't show
  // it (the tools cover the page on a phone, or it isn't on the page), a short note names it instead.
  const FIELD_PLACE = { bio: ['story', 'bio', 'Bio'], tagline: ['cover', 'tagline', 'Tagline'], firstName: ['cover', 'name', 'Name'], lastName: ['cover', 'name', 'Name'],
    highlightLinks: ['film', '', 'Film'], stats: ['stats', '', 'Stats'], results: ['results', '', 'Results'], resultsTitle: ['results', '', 'Results'], resultColumns: ['results', '', 'Results'],
    milestones: ['milestones', '', 'Milestones'], gallery: ['gallery', '', 'Gallery'], custom: ['custom', '', 'Your section'], gpa: ['details', '', 'Details'], intendedMajor: ['details', '', 'Details'],
    sportDetails: ['details', '', 'Details'], heightIn: ['details', '', 'Height'], weightLb: ['details', '', 'Weight'], social: ['footer', '', 'Social links'], profileLinks: ['details', '', 'Recruiting profiles'],
    recruitingContact: ['details', '', 'Contact'], recruitingNotes: ['details', '', 'Recruiting'], recruitingStatus: ['details', '', 'Recruiting'] };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  /** The first thing that differs between two versions of the page: { section, item, field, name }. */
  function whatChanged(a, b, moved) {
    const keys = Object.keys(b.data).filter((k) => !same(a.data[k], b.data[k])), key = keys[0];
    if (keys.length > 6) return { name: 'Your whole page' }; // Undo back across an opened file
    if (key) {
      if (/^heroPhoto/.test(key)) return { section: 'cover', field: 'heroPhoto', name: 'Cover photo' };
      if (/^nil/.test(key)) return { section: 'nil', name: 'NIL' };
      const [section, field, name] = FIELD_PLACE[key] || ['cover', '', 'Your details'];
      const list = b.data[key], was = a.data[key];
      // A row: the first one that differs (a removed row leaves its section to point at).
      const i = ITEM_SECTION[key] ? list.findIndex((x, n) => !same(x, was[n])) : -1;
      return { section, field, name, item: i >= 0 && list.length >= was.length ? `${key}:${i}` : '' };
    }
    const g = Object.keys(b.design).find((k) => !same(a.design[k], b.design[k]));
    if (!g) return null;
    if (g === 'hidden') {
      const k = [...b.design.hidden, ...a.design.hidden].find((x) => a.design.hidden.includes(x) !== b.design.hidden.includes(x));
      return { section: k, name: `${A.SECTIONS[k]} ${b.design.hidden.includes(k) ? 'hidden' : 'showing'}` };
    }
    if (g === 'order') {
      const full = (p) => A.fullOrder(p, A.LOOKS[p.design.look].order), x = full(a), y = full(b);
      // The section that was moved, as the list said when it moved; otherwise the one that, taken out, leaves the
      // two orders the same (two neighbors swapped both qualify, so that alone could name the wrong one).
      const k = moved || y.find((s) => same(x.filter((v) => v !== s), y.filter((v) => v !== s)));
      return { section: k, name: `${k ? A.SECTIONS[k] : 'Section'} order` };
    }
    if (g === 'layout') {
      const k = Object.keys(b.design.layout).find((v) => a.design.layout[v] !== b.design.layout[v]);
      return { section: { cover: 'cover', mirror: 'cover', shade: 'cover' }[k] || k, name: `${{ stats: 'Stats', gallery: 'Gallery', film: 'Film' }[k] || 'Cover'} layout` };
    }
    // The whole page changed (look, colors, fonts…): it's all on screen already.
    return { name: { look: 'Look', palette: 'Colors', accent: 'Colors', type: 'Fonts', photo: 'Photo style', intro: 'Opening', motion: 'Motion' }[g] || 'Design' };
  }
  function timeTravel(dir) {
    const was = structuredClone(store.get()), word = dir === 'undo' ? 'Undone' : 'Redone';
    const step = store[dir]();
    if (!step) return;
    const at = whatChanged(was, store.get(), step.what), note = `${word}: ${at ? at.name.charAt(0).toLowerCase() + at.name.slice(1) : 'your last change'}`.replace(': nIL', ': NIL');
    const covered = narrow() && !document.body.classList.contains('is-visitor');
    if (covered) { toast(note); return; }
    announce(note);
    if (at && at.section) preview.showRestored(Object.assign(at, { done: (found) => { if (!found) toast(note); } }));
  }
  $('#undo').addEventListener('click', () => timeTravel('undo'));
  $('#redo').addEventListener('click', () => timeTravel('redo'));

  // The bar's name follows the page.
  const barName = $('#bar-name');
  const showName = () => { const d = store.get().data; barName.textContent = barName.title = [d.firstName, d.lastName].filter(Boolean).join(' ') || 'Your page'; };
  store.subscribe(showName); showName();

  const saveEl = $('#save-state');
  let lastSave = 'saved';
  store.onSaveState((s) => {
    saveEl.dataset.state = s;
    saveEl.textContent = s === 'error' ? 'Couldn’t save your draft' : s === 'conflict' ? 'Paused · changed in another tab' : s === 'saving' ? 'Saving…' : 'Draft saved';
    // A failed save must never be just a colored dot (Astra T04): narrow screens show "Not saved", and the toast
    // says what to do. It's announced once per failure, and the status stays until a save succeeds.
    saveEl.dataset.short = s === 'error' ? 'Not saved' : s === 'conflict' ? 'Paused' : '';
    if (s === 'conflict') saveEl.dataset.state = 'error'; // shown like a problem (it needs a choice), worded as a pause
    if (s === 'error' && lastSave !== 'error' && S.toast) S.toast('Your latest changes aren’t saved yet. Keep this tab open: we’ll keep trying.', { error: true });
    lastSave = s;
  });

  // — v1.10 (Astra #05): another tab saved this page while this one has unsaved edits. Saving pauses; the athlete
  //   picks which version to keep (the wording CFul's connected Studio uses, COPY-STUDIO-STATES-for-CFul.md §3).
  const clash = document.createElement('div');
  clash.className = 'clash'; clash.setAttribute('role', 'alertdialog'); clash.setAttribute('aria-labelledby', 'clash-h'); clash.hidden = true;
  clash.innerHTML = `<h2 id="clash-h">Your page changed in another tab</h2><p>Saving is paused here so nothing gets overwritten. Pick the version to keep.</p>
    <div class="clash-actions"><button type="button" class="btn btn-go clash-mine">Keep what I typed here</button><button type="button" class="btn clash-other">Use the other version</button></div>`;
  document.body.appendChild(clash);
  clash.querySelector('.clash-mine').addEventListener('click', () => store.resolve(true));
  clash.querySelector('.clash-other').addEventListener('click', () => store.resolve(false));
  store.onConflict((on) => { clash.hidden = !on; if (on) { clash.querySelector('.clash-mine').focus({ preventScroll: true }); announce('Your page changed in another tab. Saving is paused here.'); } });

  // — Toast: a short confirmation (saved, opened) or problem, also read out to screen readers —
  const toastEl = $('#toast');
  let toastTimer = 0;
  function toast(msg, { error = false, long = false } = {}) {
    clearTimeout(toastTimer);
    toastEl.hidden = true;
    toastEl.textContent = msg;
    toastEl.classList.toggle('is-error', error);
    void toastEl.offsetWidth;
    toastEl.hidden = false;
    announce(msg);
    toastTimer = setTimeout(() => (toastEl.hidden = true), error || long ? 6000 : 3600);
  }
  S.toast = toast;

  // — Publish: the link name, a look as a visitor, then live (publish.js) —
  S.publish.attach($('#publish-btn'), {
    get: () => store.get(),
    setSlug: store.setSlug,
    // Phones: through the dock, so Preview is marked and My page / Design lead back (Astra v1.9 #1).
    visit: () => { if (S.phoneDock && S.phoneDock.on()) S.phoneDock.preview(); else { mode.set('visitor'); showMode('visitor'); } },
    subscribe: store.subscribe,
    // "Add your first name to publish": straight to the field (the Cover screen holds the name).
    editName: () => { mode.set('edit'); showMode('edit'); panel.go('section:cover'); setTimeout(() => panel.focusField('name'), 380); },
  });

  // — File: save the page to a file, open one, start a new page (files.js, firstrun.js) —
  const fileBtn = $('#file-btn'), fileMenu = $('#file-menu'), fileInput = $('#open-file');
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  fileMenu.querySelectorAll('kbd[data-key]').forEach((k) => (k.textContent = (mac ? '⌘' : 'Ctrl ') + k.dataset.key));
  const items = () => [...fileMenu.querySelectorAll('[role=menuitem]')];
  function menu(open, focusFirst) {
    fileMenu.hidden = !open;
    fileBtn.setAttribute('aria-expanded', String(open));
    if (open && focusFirst) items()[0].focus();
  }
  fileBtn.addEventListener('click', () => menu(fileMenu.hidden, true));
  fileMenu.addEventListener('keydown', (e) => {
    const list = items(), i = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length].focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); menu(false); fileBtn.focus(); }
    else if (e.key === 'Tab') menu(false);
  });
  document.addEventListener('pointerdown', (e) => { if (!fileMenu.hidden && !e.target.closest('.menu-wrap')) menu(false); });
  fileMenu.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    menu(false);
    ({ save: savePage, open: () => fileInput.click(), new: () => startFirstRun({ replacing: true }) })[b.dataset.act]();
  });

  async function savePage() {
    try { toast(`Saved ${await S.files.save(store.get())}. Open it any time with File › Open.`); }
    catch (e) { toast('Couldn’t save the file. Try again.', { error: true }); }
  }

  // v1.10 (Astra #06): an example or test athlete saves to a scratch copy. Opening a file or making a page is
  // the athlete's own draft again: saves go back to it, and the address stops naming the example.
  function ownDraft() {
    store.ownPage();
    const u = new URL(location.href);
    if (!u.searchParams.has('ex') && !u.searchParams.has('a')) return;
    u.searchParams.delete('ex'); u.searchParams.delete('a');
    try { history.replaceState(history.state, '', u.pathname + u.search + u.hash); } catch (e) {}
  }
  /** Is there a page worth keeping on screen right now (so opening a file should be undoable)? */
  const hasPage = () => store.canUndo() || JSON.stringify(store.get().data) !== JSON.stringify(A.normalizeProfile(A.createEmptyProfile()).data);
  let afterOpen = null; // set while the first run is open: closes it once a file opens
  let opening = 0; // a big file can take a moment: the last one opened is the one that counts
  async function openPage(file) {
    const my = ++opening;
    let res;
    try { res = await S.files.open(file); }
    catch (e) { toast(e.friendly ? e.message : 'That file couldn’t be opened.', { error: true }); return; }
    if (my !== opening) return;
    const name = A.fullName(res.profile.data) || 'the page';
    ownDraft();
    if (afterOpen) { const close = afterOpen; afterOpen = null; close(); settleAddress(); } // from the setup: the page saved before it is still theirs to undo to
    if (hasPage()) { store.commit((d) => { d.data = res.profile.data; d.design = res.profile.design; }, { kind: 'load' }); store.newPage(); } // undoable, but Undo crosses back to the other page
    else store.load(res.profile);
    panel.go('home', { back: true, focusTitle: false });
    toast(`Opened ${name}${res.dropped ? ` (${res.dropped} photo${res.dropped > 1 ? 's' : ''} couldn’t be read)` : ''}.${store.canUndo() ? ' Undo brings your page back.' : ''}`);
  }
  fileInput.addEventListener('change', () => { const f = fileInput.files[0]; fileInput.value = ''; if (f) openPage(f); });
  // Drop a page file anywhere on the editor. (Photo drop zones handle photos themselves.)
  // Anywhere else in the Studio a photo still finds its place, and a note says which one before letting go (drops.js).
  const dropNote = document.createElement('div');
  dropNote.className = 'drop-note'; dropNote.hidden = true; dropNote.setAttribute('aria-hidden', 'true');
  document.body.append(dropNote);
  let dropTimer = 0, dropRow = null, ownDrag = false;
  const covered = () => !!document.querySelector('.fr, dialog[open]') || !document.body.classList.contains('is-ready');
  const endNote = () => { clearTimeout(dropTimer); dropNote.hidden = true; if (dropRow) dropRow.classList.remove('is-drop'); dropRow = null; };
  const hereTo = (e) => S.drops.over(document.body.classList.contains('is-visitor') ? null : spotOfScreen(e.target), e.dataTransfer);
  addEventListener('dragstart', () => { ownDrag = true; }, true);
  addEventListener('dragend', () => { ownDrag = false; endNote(); }, true);
  addEventListener('paste', (e) => { if (!covered() && !e.defaultPrevented && !document.body.classList.contains('is-visitor')) S.drops.paste(e, spotOfScreen(e.target)); });
  addEventListener('dragover', (e) => {
    if (ownDrag || !S.drops.hasFiles(e.dataTransfer)) return;
    if (e.defaultPrevented) { endNote(); return; } // a photo spot of its own is showing it
    e.preventDefault();
    if (covered()) return;
    const t = hereTo(e), row = e.target.closest && e.target.closest('.sec-row');
    if (dropRow && dropRow !== row) dropRow.classList.remove('is-drop');
    dropRow = row; if (row) row.classList.toggle('is-drop', !!t.kind);
    dropNote.textContent = t.label; dropNote.classList.toggle('is-no', !t.kind); dropNote.hidden = false;
    clearTimeout(dropTimer); dropTimer = setTimeout(endNote, 400);
  });
  addEventListener('drop', (e) => {
    endNote();
    if (ownDrag) { ownDrag = false; return; }
    if (e.defaultPrevented) return;
    if (S.drops.isWebPicture(e.dataTransfer) && !e.target.closest('input,textarea')) { e.preventDefault(); toast(S.drops.NOT_A_FILE, { error: true }); return; }
    e.preventDefault(); // never let the browser navigate away to a dropped file
    const f = [...e.dataTransfer.files].find(S.files.looksLikePageFile);
    if (f) openPage(f);
    else if (e.dataTransfer.files.length && !covered()) S.drops.put(hereTo(e), e.dataTransfer.files);
    else if (e.dataTransfer.files.length) toast('Drop your photo on the photo box, or add it once your page is open.');
  });

  // — First run: a new page (no saved page, ?start, or File › Start a new page) —
  // ?from=<example> starts from that homepage example's whole design ("Start with this style"):
  // look, colors, fonts, cover and layouts, photo treatment, section order. Never its words or photos.
  // (A test athlete's key works too, for testing.) ?look=<look> starts in that look's defaults.
  // Otherwise "Create your own" starts in Cinematic.
  const DESIGN_KEYS = ['look', 'palette', 'accent', 'type', 'photo', 'layout', 'order', 'intro'];
  function startingDesign({ from = '', look = '' } = {}) {
    const src = exampleOf(from) || (A.ATHLETES[from] ? A.normalizeProfile(A.ATHLETES[from]) : null);
    if (src) return { design: Object.fromEntries(DESIGN_KEYS.map((k) => [k, structuredClone(src.design[k])])), name: A.fullName(src.data) };
    return { design: { look: A.LOOKS[look] ? look : 'cinematic' }, name: '' };
  }
  // ?slug=<name>: the link they claimed on the homepage, cleaned to the product's rule (a letter first,
  // then a–z, 0–9 and single hyphens, 3–30). Only a suggestion: it's checked again at Publish.
  const cleanSlug = (v) => { const s = String(v || '').toLowerCase().replace(/[^a-z0-9-]+/g, '').replace(/--+/g, '-').replace(/^[^a-z]+/, '').slice(0, 30).replace(/-+$/, ''); return s.length >= 3 ? s : ''; };
  // The setup is over (finished, cancelled, or a page file opened): the address stops asking for it, so a
  // reload opens the page they made instead of the first question again. Phones reload background tabs often.
  function settleAddress() {
    const u = new URL(location.href);
    if (!u.searchParams.has('start') && !u.searchParams.has('login')) return;
    ['start', 'from', 'look', 'slug', 'account', 'login'].forEach((k) => u.searchParams.delete(k));
    try { history.replaceState(history.state, '', u.pathname + u.search + u.hash); } catch (e) {}
  }
  function startFirstRun({ replacing = false, from = '', look = '', slug = '', account = false } = {}) {
    menu(false);
    const start = startingDesign({ from, look });
    const run = S.firstRun.open({
      replacing, design: start.design, account,
      onDone: (p) => {
        afterOpen = null;
        settleAddress();
        ownDraft();
        if (cleanSlug(slug)) p.data.slug = cleanSlug(slug);
        if (replacing && hasPage()) { store.commit((d) => { d.data = p.data; d.design = p.design; }, { kind: 'load' }); store.newPage(); }
        else store.load(p);
        panel.go('home', { back: true, focusTitle: false });
        // Phones open on the athlete's own cover, name and all, with the tools lowered (Peek): the first thing
        // they see is their page, not a sheet over it (Astra 3b #2). One hint at a time: the next-step row
        // covers what to do; the style tip only appears when the page borrowed an example's style.
        if (narrow() && S.phoneDock) S.phoneDock.reveal(); else if (narrow()) setSheet('peek');
        const lookName = A.LOOKS[p.design.look].name;
        if (start.name) panel.hint({ text: `Your page starts in ${start.name}’s style (${lookName}).`, action: 'Try the other looks' });
        announce(narrow() ? 'Your page is ready. Choose Make it yours to edit it.' : 'Your page is ready. Click anything on it to change it.');
      },
      onOpenFile: (close) => { afterOpen = close; fileInput.click(); },
      onCancel: () => { afterOpen = null; settleAddress(); },
    });
    return run;
  }

  // Internal only: swap in a fictional test athlete to try the editor with different content.
  // Also the homepage examples (examples/examples.js, made with tools/add-example.js), to edit one.
  const pick = $('#test-athlete');
  if (!new URLSearchParams(location.search).has('dev')) pick.closest('.test-pick').remove(); // live: never shown
  const EXAMPLES = A.EXAMPLES || {};
  const exampleOf = (k) => (EXAMPLES[k] ? A.normalizeProfile(EXAMPLES[k]) : null);
  if (pick.isConnected) pick.insertAdjacentHTML('beforeend', `<optgroup label="Test athletes">${A.CAST.map(([k, name, note]) => `<option value="${k}">${name} (${note})</option>`).join('')}</optgroup>`
    + (Object.keys(EXAMPLES).length ? `<optgroup label="Homepage examples">${Object.keys(EXAMPLES).map((k) => `<option value="ex:${k}">${A.fullName(exampleOf(k).data) || k}</option>`).join('')}</optgroup>` : ''));
  if (pick.isConnected) pick.addEventListener('change', () => {
    const k = pick.value;
    pick.value = '';
    const p = k.startsWith('ex:') ? exampleOf(k.slice(3)) : A.ATHLETES[k] ? structuredClone(A.ATHLETES[k]) : null;
    if (!p) return;
    store.useScratch(true);
    store.load(p);
    panel.go('home', { back: true, focusTitle: false });
    announce(`Loaded ${k.startsWith('ex:') ? 'example' : 'test athlete'} ${A.fullName(p.data)}`);
  });

  function syncBar() {
    $('#undo').disabled = !store.canUndo();
    $('#redo').disabled = !store.canRedo();
  }

  // — Keyboard: undo/redo anywhere (including inside the page preview), Escape goes back —
  function keys(e) {
    if (document.body.classList.contains('has-fr')) return; // the first run is on top; it has its own keys
    const mod = e.ctrlKey || e.metaKey;
    const typing = e.target && e.target.closest && e.target.closest('input[type=text],input:not([type]),textarea,[contenteditable]');
    if (mod && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); if (!document.querySelector('.fr')) savePage(); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'o') { e.preventDefault(); fileInput.click(); return; }
    if (mod && !typing && e.key.toLowerCase() === 'z') { e.preventDefault(); timeTravel(e.shiftKey ? 'redo' : 'undo'); return; }
    if (mod && !typing && e.key.toLowerCase() === 'y') { e.preventDefault(); timeTravel('redo'); return; }
    if (e.key === 'Escape' && panel.screen && panel.screen !== 'home' && !typing && !e.target.closest?.('select')) { panel.go('home', { back: true }); }
  }
  addEventListener('keydown', keys);

  /*
   * — v1.9 phones: the dock (My page · Design · your own cover) —
   * Mobile 05 (Astra, 2026-12-20), approved by Willy. The tools are the whole screen (My page, Design) or away
   * (Preview: the page as a visitor sees it). The pill that marks the tab is one physical piece: an exact
   * damped spring (frame-rate independent) carries it, it stretches along its path and thins a little, and a
   * second tap turns it round mid-flight with its momentum. It changes width by moving two round ends and
   * scaling a 1px middle, so nothing is laid out while it moves. Your cover is the Preview button; the page
   * grows out of it. The dock tucks away while you scroll down and in Preview after a moment.
   * Calm, Off and reduced motion: everything just changes.
   */
  (() => {
    const dock = document.createElement('nav');
    dock.className = 'dock'; dock.setAttribute('aria-label', 'Studio');
    dock.innerHTML = `<span class="dock-spring" aria-hidden="true"><i></i><b></b><i></i></span>
      <button type="button" class="dock-word" data-tab="page">My page</button>
      <button type="button" class="dock-word" data-tab="design">Design</button>
      <button type="button" class="dock-me" data-tab="preview" aria-label="Preview your page"><span class="dock-me-art" aria-hidden="true"></span></button>`;
    document.body.appendChild(dock);
    const spring = dock.querySelector('.dock-spring'), [capL, mid, capR] = spring.children, art = dock.querySelector('.dock-me-art');
    const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || ['calm', 'off'].includes(store.get().design.motion);
    let tab = 'page', screenId = 'home', hideTimer = 0;
    const on = () => narrow();
    // An exact damped spring between input events: x(t) for stiffness k, damping c (mass 1).
    const evolve = (st, dt, k, c) => {
      const a = c / 2, w = Math.sqrt(k - a * a), q = st.x - st.target, h = (st.v + a * q) / w, z = Math.exp(-a * dt), co = Math.cos(w * dt), si = Math.sin(w * dt);
      st.x = st.target + z * (q * co + h * si);
      st.v = z * ((w * h - a * q) * co - (w * q + a * h) * si);
    };
    const center = { x: 0, v: 0, target: 0 }, width = { x: 0, v: 0, target: 0 };
    let active = false, last = 0, raf = 0;
    function paint() {
      const speed = Math.min(1, Math.abs(center.v) / 1430), r = 23, wd = Math.max(46, width.x), half = wd / 2 - r;
      spring.style.transform = `translate3d(${center.x.toFixed(2)}px,0,0) scale(${(1 + 0.2 * speed).toFixed(3)},${(1 - 0.12 * speed).toFixed(3)})`;
      capL.style.transform = `translateX(${(-half - r).toFixed(2)}px)`;
      capR.style.transform = `translateX(${(half - r).toFixed(2)}px)`;
      mid.style.transform = `translateX(${(-half).toFixed(2)}px) scaleX(${Math.max(0.001, 2 * half).toFixed(2)})`;
    }
    function rest() { for (const st of [center, width]) { st.x = st.target; st.v = 0; } active = false; cancelAnimationFrame(raf); raf = 0; }
    function step(t) {
      const dt = Math.max(0, (t - last) / 1000); last = Math.max(t, last);
      evolve(center, dt, 515, 30); evolve(width, dt, 500, 33);
      if ([center, width].every((st) => Math.abs(st.x - st.target) < 0.06 && Math.abs(st.v) < 1)) rest();
      paint();
    }
    const tick = (t) => { raf = 0; if (!active) return; step(t); if (active) raf = requestAnimationFrame(tick); };
    function aim(instant) {
      const b = dock.querySelector(`[data-tab="${tab}"]`); if (!b) return;
      const t = performance.now();
      if (active) step(t);
      center.target = b.offsetLeft + b.offsetWidth / 2; width.target = b.offsetWidth;
      if (instant || still() || !b.offsetWidth) { rest(); paint(); return; }
      active = true; last = t; if (!raf) raf = requestAnimationFrame(tick);
    }
    function mark() {
      dock.querySelectorAll('[data-tab]').forEach((b) => { if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
      aim(false);
    }
    // Out of reach (a section's editor, the reveal, wider screens) the dock is inert, so Tab never lands on a
    // button below the screen. Merely tucked (scrolling down) it stays in the Tab order and comes back on focus.
    const reach = () => {
      const html = document.documentElement, cv = $('#canvas');
      dock.inert = !on() || html.classList.contains('dock-away') || html.classList.contains('is-reveal');
      // v1.10 (Astra #07): on a phone the tools cover the page; Tab must not wander through it until Preview.
      const covered = on() && tab !== 'preview' && !html.classList.contains('is-reveal');
      cv.inert = covered; if (covered) cv.setAttribute('aria-hidden', 'true'); else cv.removeAttribute('aria-hidden');
    };
    const tuck = (yes) => { clearTimeout(hideTimer); if (yes && dock.querySelector(':focus-visible')) return; /* keyboard focus only: after a tap the button keeps focus, and the bar stayed over the page's last links (Codex sweep #5) */ dock.classList.toggle('is-tucked', !!yes); if (yes && typeof hideTip === 'function') hideTip(); };
    dock.addEventListener('focusin', () => tuck(false));
    // The cover thumbnail: the public cover, as a visitor sees it (no jersey number).
    let artKey = '';
    function drawArt() {
      if (!A.renderCard) return;
      const p = store.get(), pub0 = A.publicView ? A.publicView(p) : p, pub = S.photos ? S.photos.resolve(pub0) : pub0, key = JSON.stringify([pub.design, pub.data.firstName, pub.data.lastName, pub.data.heroPhotoUrl, pub.data.heroPhotoPositionX, pub.data.heroPhotoPositionY, pub.data.sport, pub.data.position]);
      if (key === artKey) return; artKey = key;
      const href = A.cardFonts && A.cardFonts(pub);
      if (href && !document.querySelector(`link[href="${href}"]`)) document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'stylesheet', href }));
      art.innerHTML = A.renderCard(pub);
      dock.querySelector('.dock-me').setAttribute('aria-label', `Preview your page${A.fullName ? ', ' + A.fullName(p.data) : ''}`);
    }
    let artTimer = 0;
    store.subscribe(() => { clearTimeout(artTimer); artTimer = setTimeout(drawArt, 250); });
    if (S.photos) S.photos.onLoaded(() => { if (on()) drawArt(); }); // an uploaded cover arrives after the first draw
    // The page grows out of the thumbnail that was tapped.
    // Transform and opacity only (composited), from the thumbnail's centre (Astra v1.9 #11).
    function growFrom(el) {
      const cv = $('#canvas'); if (!el || still() || !cv.animate) return;
      const r = el.getBoundingClientRect(), c = cv.getBoundingClientRect(); if (!r.width || !c.width) return;
      const s0 = Math.max(0.08, Math.min(1, r.width / c.width));
      cv.animate([{ transformOrigin: `${r.left + r.width / 2 - c.left}px ${r.top + r.height / 2 - c.top}px`, transform: `scale(${s0.toFixed(3)})`, opacity: 0.2 },
        { transformOrigin: `${r.left + r.width / 2 - c.left}px ${r.top + r.height / 2 - c.top}px`, transform: 'none', opacity: 1 }],
        { duration: 420, easing: 'cubic-bezier(.23,1,.32,1)' });
    }
    function go(next, from) {
      if (!on()) return;
      const was = tab; tab = next; tuck(false); settleUntil = Date.now() + 900;
      if (next === 'preview') {
        // The dock stays in reach in Preview (a short page has nothing to scroll, so a tucked dock never came
        // back, Astra v1.9 #1): it only tucks while scrolling down, like the page's own bars.
        document.documentElement.classList.remove('dock-away');
        if (!document.body.classList.contains('is-visitor')) { showMode('visitor'); mode.set('visitor', true); }
        if (was !== 'preview') growFrom(from);
      } else {
        if (document.body.classList.contains('is-visitor')) { showMode('edit'); mode.set('edit', true); }
        setSheet('full');
        const inSection = screenId !== 'home' && screenId !== 'design';
        if (next === 'design' && screenId !== 'design') panel.go('design', { focusTitle: false });
        // From Preview, My page goes back to the editor that was open (its own Back leads home).
        if (next === 'page' && screenId !== 'home' && !(was === 'preview' && inSection)) panel.go('home', { back: true, focusTitle: false });
        if (next === 'page' && was === 'preview' && inSection) document.documentElement.classList.add('dock-away');
      }
      reach();
      mark();
      document.documentElement.dataset.tab = tab;
    }
    // v1.10 (Astra): the cover button is the dock's one thing people might not guess. Say it once, in words,
    // right after the reveal; it goes on the first dock tap or after a few seconds. No pulsing.
    const tip = document.createElement('div');
    tip.className = 'dock-tip'; tip.setAttribute('role', 'status'); tip.hidden = true; tip.textContent = 'Tap your cover to see your page';
    document.body.appendChild(tip);
    const hideTip = () => { clearTimeout(tip._t); tip.hidden = true; };
    function showTip() {
      try { if (localStorage.getItem('athlesite-dock-tip')) return; } catch (e) {}
      const r = dock.querySelector('.dock-me').getBoundingClientRect(); if (!r.width || r.bottom > innerHeight || dock.inert) return;
      try { localStorage.setItem('athlesite-dock-tip', '1'); } catch (e) {}
      const right = Math.max(10, innerWidth - r.right - 4);
      tip.style.right = right + 'px'; tip.style.bottom = (innerHeight - r.top + 12) + 'px';
      tip.style.setProperty('--arrow', (innerWidth - right - (r.left + r.width / 2) - 6) + 'px');
      tip.hidden = false; tip._t = setTimeout(hideTip, 7000);
    }
    dock.addEventListener('click', (e) => { hideTip(); const b = e.target.closest('[data-tab]'); if (b) go(b.dataset.tab, b.dataset.tab === 'preview' ? art : null); });
    // Tuck while scrolling down (tools or page); back on the way up or at the top.
    // Only scrolling the athlete does counts: a page that rebuilds or restores its place also scrolls, and that
    // used to tuck the dock the moment Preview opened (a short page then had no way back, Astra v1.9 #1).
    let lastInput = 0, settleUntil = 0; // settleUntil: a switch moves things for a moment; that isn't scrolling
    const touched = () => { lastInput = Date.now(); };
    const listenInput = (w) => ['pointerdown', 'touchmove', 'wheel', 'keydown'].forEach((ev) => w.addEventListener(ev, touched, { passive: true, capture: true }));
    listenInput(window);
    const watch = (node, read) => {
      let prev = read(), run = 0;
      node.addEventListener('scroll', () => {
        const y = read(), d = y - prev; prev = y; if (!d) return;
        if (Date.now() - lastInput > 1200 || Date.now() < settleUntil) { run = 0; return; }
        if (Math.sign(d) !== Math.sign(run)) run = 0;
        run += d;
        if (run > 8 && y > 18) { tuck(true); run = 0; }
        else if (run < -5 || y <= 0) { tuck(false); run = 0; }
      }, { passive: true, capture: true });
    };
    watch(panelEl, () => { if (tab === 'preview') return 0; const sc = panelEl.querySelector('.screen.is-on, .screen:last-child'); return sc ? sc.scrollTop : 0; });
    const hookFrames = () => document.querySelectorAll('.pv-frame').forEach((f) => {
      const w = f.contentWindow; if (!w || w.__dockWatch) return;
      try { w.__dockWatch = true; listenInput(w); watch(w, () => w.scrollY); } catch (e) {}
    });
    new MutationObserver(hookFrames).observe($('#canvas'), { childList: true, subtree: true });
    setInterval(hookFrames, 1500); // a page rebuilt in place keeps its frame but gets a new window
    // The reveal after setup: the new page, full screen, its opening playing; then "Make it yours".
    const card = document.createElement('div');
    card.className = 'reveal-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', 'Your page is ready'); card.hidden = true;
    document.body.appendChild(card);
    function reveal() {
      if (!on()) return;
      const first = store.get().data.firstName || '';
      card.innerHTML = `<small>Private draft · only you can see it</small><h2>This is your page${first ? ', ' + first.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])) : ''}.</h2><p>Add your film and a few lines about how you play, then publish when it’s ready.</p><button type="button" class="btn btn-publish reveal-go">Make it yours</button><button type="button" class="link-btn reveal-later">Keep looking</button>`;
      document.documentElement.classList.add('is-reveal');
      go('preview'); tuck(true); clearTimeout(hideTimer); reach();
      if (!still()) requestAnimationFrame(() => preview.play && preview.play());
      // The card's buttons are only reachable while it's up; focus moves to it when it arrives (Astra v1.9 #12).
      const up = () => { card.classList.add('is-up'); card.inert = false; card.querySelector('.reveal-go').focus({ preventScroll: true }); };
      card.hidden = false; card.classList.remove('is-up'); card.inert = true;
      setTimeout(up, still() ? 0 : 2600);
      card.querySelector('.reveal-go').onclick = () => { card.hidden = true; document.documentElement.classList.remove('is-reveal'); go('page'); dock.querySelector('[data-tab="page"]').focus({ preventScroll: true }); setTimeout(showTip, 450); };
      card.querySelector('.reveal-later').onclick = () => { card.classList.remove('is-up'); card.inert = true; setTimeout(up, 5000); };
    }
    function sync() {
      document.documentElement.classList.toggle('has-dock', on());
      if (!on()) { tuck(false); reach(); delete document.documentElement.dataset.tab; return; }
      drawArt();
      tab = document.body.classList.contains('is-visitor') ? 'preview' : screenId === 'design' ? 'design' : 'page';
      // Visitor chosen on a wide screen and then narrowed: the tools move away and the dock is in reach (Astra v1.9 #5).
      if (tab === 'preview') { if (panelEl.dataset.sheet !== 'away') setSheet('away'); document.documentElement.classList.remove('dock-away'); }
      else { if (panelEl.dataset.sheet !== 'full') setSheet('full'); document.documentElement.classList.toggle('dock-away', screenId !== 'home' && screenId !== 'design'); }
      reach();
      document.documentElement.dataset.tab = tab;
      dock.querySelectorAll('[data-tab]').forEach((b) => { if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
      requestAnimationFrame(() => aim(true));
    }
    S.phoneDock = {
      on,
      reveal,
      preview: (fromEl) => go('preview', fromEl),
      // A section's own editor has its own Back; the dock steps aside there.
      screen(id) {
        screenId = id;
        document.documentElement.classList.toggle('dock-away', on() && id !== 'home' && id !== 'design');
        if (id === 'home' || id === 'design') tuck(false); // a new screen starts with the dock in reach
        reach();
        if (!on() || document.body.classList.contains('is-visitor')) return;
        const t = id === 'design' ? 'design' : 'page';
        if (t !== tab) { tab = t; document.documentElement.dataset.tab = tab; mark(); }
      },
    };
    addEventListener('resize', () => { clearTimeout(sync._t); sync._t = setTimeout(sync, 120); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && on() && tab === 'preview' && !document.documentElement.classList.contains('is-reveal') && !document.querySelector('dialog[open]')) go('page'); });
    // The top bar's Edit/Preview switch (still there for keyboards and on computers) keeps the dock in step.
    document.getElementById('mode-slot').addEventListener('click', () => setTimeout(() => { if (on()) sync(); }, 0));
    sync();
  })();

  // — v1.10 "See it on your page" (Film rows): a laptop points at the row in the editing preview; a phone opens
  //   Preview (the visitor's page, where only working links show, so the row's number there can differ) and
  //   points at it there. My page leads back to the Film editor.
  // Both show the visitor's page, where only working links
  // appear, so the row's place there can differ from the editor's.
  S.seeFilm = (i) => {
    const p = store.get(), draft = p.data.highlightLinks, x = draft[i]; if (!x) return;
    const tryPoint = (item, tries = 14) => { if (!preview.point(item) && tries > 0) setTimeout(() => tryPoint(item, tries - 1), 150); };
    const pub = (A.publicView ? A.publicView(p) : p).data.highlightLinks || [];
    const same = (a) => a.url === x.url && (a.label || '') === (x.label || '');
    const nth = draft.slice(0, i).filter(same).length;
    const vi = pub.map((a, k) => (same(a) ? k : -1)).filter((k) => k >= 0)[nth];
    if (vi == null) return;
    if (narrow() && S.phoneDock && S.phoneDock.on()) S.phoneDock.preview(null);
    else if (!document.body.classList.contains('is-visitor')) { mode.set('visitor', true); showMode('visitor'); } // the tools stay open on a laptop
    setTimeout(() => tryPoint(`highlightLinks:${vi}`), 350);
  };

  // — Start: ?a=<athlete> loads a test athlete; otherwise the last saved page; with no saved page
  //   (or ?start, e.g. the homepage's "Start with this style" with ?look=…) the first run —
  store.subscribe((p, change) => {
    panelEl.classList.toggle('still-tools', ['calm','off'].includes(p.design.motion)); // Astra A4
    document.documentElement.classList.toggle('still-studio', ['calm','off'].includes(p.design.motion)); // and the dock, reveal (Astra v1.9 #11)
    // While typing, the page catches up a moment after you pause instead of rebuilding per key.
    preview.update(p, { delay: change && change.kind === 'content' && change.key ? 320 : 0 });
    panel.sync(p, change);
    syncBar();
  });
  // A stored photo that finishes loading redraws the page and the panel's thumbnails.
  S.photos.onLoaded(() => { preview.update(store.get()); panel.sync(store.get(), { kind: 'photos' }); });
  const q = new URLSearchParams(location.search);
  const saved = store.readSaved();
  const example = exampleOf(q.get('ex'));
  // ?login=1 (the homepage's "Log in"): email and code, then the page saved here. No setup, no age check again.
  const login = q.has('login') && !q.has('start') && !A.ATHLETES[q.get('a')] && !example;
  const fresh = !login && !A.ATHLETES[q.get('a')] && !example && (!saved || q.has('start'));
  if (example || A.ATHLETES[q.get('a')]) store.useScratch(true); // never over the athlete's own draft (Astra #06)
  if (example) store.load(example);
  else if (A.ATHLETES[q.get('a')]) store.load(structuredClone(A.ATHLETES[q.get('a')]));
  else if (saved) store.load(saved, { save: false, samePage: true }); // the athlete's own draft: the same page as saved
  else store.load(A.createEmptyProfile(), { save: false }); // nothing is saved until the first run ends
  // Photos the saved page no longer uses are cleared out (no undo history exists yet at this point).
  // A first run's own uploads aren't in any page yet, so this runs before it starts.
  S.photos.cleanup(() => S.photos.refsIn(store.readSaved() || store.get()).concat(S.photos.refsIn(store.get())));
  panel.go('home', { focusTitle: false });
  if (q.get('device') === 'phone') { preview.setDevice('phone'); device.set('phone', true); }
  if (!fresh && !login) document.documentElement.classList.remove('fr-boot');
  if (login) S.firstRun.login({ hasPage: !!saved, onIn: () => { settleAddress(); announce('Welcome back. This is your page.'); } });
  if (fresh) startFirstRun({ replacing: !!saved, from: q.get('from') || '', look: q.get('look') || '', slug: q.get('slug') || '', account: !saved && q.get('account') !== '0' });
})();
