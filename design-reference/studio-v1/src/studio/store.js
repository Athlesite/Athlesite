/*
 * Athlesite Studio — editor state.
 *
 * One profile ({ data, design }) is the whole truth; the panel and the preview only read it.
 * Every change goes through commit(), which keeps undo/redo and autosaves on this device.
 * A burst of changes to one thing (typing in a field, dragging a color) is one undo step.
 */
(function () {
  const A = window.Athlesite;
  const KEY = 'athlesite-studio-v1';
  // v1.10 (Astra's review #05, #06): examples save to their own scratch key, so browsing one never replaces
  // the athlete's draft; and every save carries a revision, so a tab with an out-of-date copy can't overwrite
  // a newer save from another tab (it pauses and asks instead).
  // The scratch copy lives in this tab only (sessionStorage), so two example tabs can't replace each other.
  const SCRATCH = 'athlesite-studio-v1-example';
  let key = KEY, baseRev = null, conflict = null;
  const area = () => (key === SCRATCH ? sessionStorage : localStorage);
  const readRaw = (k) => { try { return JSON.parse((k === SCRATCH ? sessionStorage : localStorage).getItem(k) || 'null'); } catch (e) { return null; } };
  const revOf = (k) => { const raw = readRaw(k); return raw ? raw.rev || null : null; };
  baseRev = revOf(KEY);
  // Which page this is (Astra, v1.10 #04 retest). A different athlete arriving (an opened file, a new page, an
  // example, another tab's import, or Undo back past an import) is a different page, and the Studio says so
  // (change.page), so Publish never keeps the last page's live link for it. Saved with every save.
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  let pageId = (readRaw(KEY) || {}).page || newId();
  const conflictListeners = new Set();
  const LIMIT = 100;       // undo steps kept
  const MERGE_MS = 900;    // changes to the same thing within this window share one undo step

  let profile = A.normalizeProfile(A.createEmptyProfile());
  let undoStack = [], redoStack = [];
  let lastKey = null, lastAt = 0;
  const listeners = new Set();
  let saveTimer = null, saveState = 'saved';

  const snapshot = (p) => structuredClone(p);

  function emit(change) { listeners.forEach((fn) => fn(profile, change)); }

  /**
   * Change the profile. `fn` edits a draft in place. Options:
   *   key   — changes with the same key in quick succession merge into one undo step
   *   kind  — 'design' | 'data' | 'order' … passed to listeners so they can redraw only what changed
   *   what  — which section this step moved (two neighbors swapped look the same from either side)
   */
  function commit(fn, { key = null, kind = 'design', what = '' } = {}) {
    const before = snapshot(profile);
    const draft = snapshot(profile);
    fn(draft);
    const next = A.normalizeProfile(draft);
    if (JSON.stringify(next) === JSON.stringify(profile)) return false;
    const now = Date.now();
    const merge = key && key === lastKey && now - lastAt < MERGE_MS;
    if (!merge) {
      undoStack.push({ p: before, page: pageId, what });
      if (undoStack.length > LIMIT) undoStack.shift();
    }
    redoStack = [];
    lastKey = key; lastAt = now;
    profile = next;
    scheduleSave();
    emit({ kind, key });
    return true;
  }

  function undo() {
    if (!undoStack.length) return false;
    const e = undoStack.pop(), switched = e.page !== pageId;
    redoStack.push({ p: snapshot(profile), page: pageId, what: e.what });
    profile = e.p; pageId = e.page;
    lastKey = null;
    scheduleSave();
    emit({ kind: 'history', key: 'undo', page: switched });
    return { what: e.what || '' };
  }

  function redo() {
    if (!redoStack.length) return false;
    const e = redoStack.pop(), switched = e.page !== pageId;
    undoStack.push({ p: snapshot(profile), page: pageId, what: e.what });
    profile = e.p; pageId = e.page;
    lastKey = null;
    scheduleSave();
    emit({ kind: 'history', key: 'redo', page: switched });
    return { what: e.what || '' };
  }
  /** The link name, set by publishing. It belongs to the page, not to one edit: it isn't an undo step, and every
   *  step of this page carries it, so Undo never splits the saved link from the live one (Codex sweep #7). */
  function setSlug(slug) {
    if (profile.data.slug === slug) return;
    profile = snapshot(profile); profile.data.slug = slug;
    for (const e of [...undoStack, ...redoStack]) if (e.page === pageId) e.p.data.slug = slug;
    lastKey = null;
    scheduleSave();
    emit({ kind: 'content', key: 'slug' });
  }
  /** A different athlete's page from here on (call right after loading or importing one). */
  function newPage() { pageId = newId(); }

  /** Replace everything (open a file, load a test athlete). Clears history. */
  function load(p, { save = true, samePage = false } = {}) {
    if (!samePage) pageId = newId();
    profile = A.normalizeProfile(snapshot(p));
    undoStack = []; redoStack = []; lastKey = null;
    if (save) scheduleSave(0);
    emit({ kind: 'load' });
  }

  // — Autosave on this device —
  const statusListeners = new Set();
  function setSaveState(s) { saveState = s; statusListeners.forEach((fn) => fn(s)); }

  function scheduleSave(delay = 400) {
    clearTimeout(saveTimer);
    setSaveState('saving');
    saveTimer = setTimeout(writeNow, delay);
  }

  function writeNow(force) {
    try {
      const now = revOf(key);
      if (!force && now !== baseRev) { pause(); return; } // another tab saved since: never overwrite it silently
      const rev = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      area().setItem(key, JSON.stringify({ version: 1, rev, page: pageId, savedAt: new Date().toISOString(), profile }));
      baseRev = rev; conflict = null;
      setSaveState('saved');
    } catch (e) {
      // Full storage (big photos) or storage blocked: say so instead of failing silently, and keep trying
      // every few seconds (the next edit tries again too).
      setSaveState('error');
      clearTimeout(saveTimer);
      saveTimer = setTimeout(writeNow, 5000);
    }
  }

  // Another tab saved this page. With nothing unsaved here, take its version; with unsaved edits, pause.
  function pause() {
    clearTimeout(saveTimer); saveTimer = null;
    conflict = { rev: revOf(key) };
    setSaveState('conflict');
    conflictListeners.forEach((fn) => fn(true));
  }
  addEventListener('storage', (e) => {
    if (key === SCRATCH || e.key !== KEY || e.storageArea !== localStorage) return; // the scratch copy is this tab's alone
    const raw = (() => { try { return JSON.parse(e.newValue || 'null'); } catch (x) { return null; } })();
    if (!raw || !raw.profile) return;
    if (saveState === 'saved' && !conflict) { const other = !!raw.page && raw.page !== pageId; if (raw.page) pageId = raw.page; profile = A.normalizeProfile(raw.profile); baseRev = raw.rev || null; undoStack = []; redoStack = []; lastKey = null; emit({ kind: 'load', key: 'other-tab', page: other }); }
    else pause();
  });
  /** The pause's two ways out: keep this tab's version (it saves over the other), or take the other tab's. */
  function resolve(keepMine) {
    if (!conflict) return;
    if (keepMine) { conflict = null; conflictListeners.forEach((fn) => fn(false)); writeNow(true); return; }
    const raw = readRaw(key);
    conflict = null; conflictListeners.forEach((fn) => fn(false));
    if (raw && raw.profile) { const other = !!raw.page && raw.page !== pageId; if (raw.page) pageId = raw.page; profile = A.normalizeProfile(raw.profile); baseRev = raw.rev || null; undoStack = []; redoStack = []; lastKey = null; setSaveState('saved'); emit({ kind: 'load', key: 'other-tab', page: other }); }
  }
  /** Examples (and test athletes) save to a scratch key; the athlete's own draft only when they make or open one. */
  function useScratch(on) {
    if (saveState === 'saving') { clearTimeout(saveTimer); writeNow(); } // what's waiting is saved where it belongs first
    key = on ? SCRATCH : KEY; baseRev = revOf(key); conflict = null;
  }
  /** Leaving an example for the athlete's own page: their saved draft comes back first, so whatever replaces it
   *  can be undone to *their* page, never to the example (Codex sweep #2). */
  function ownPage() {
    if (key !== SCRATCH) return;
    useScratch(false);
    clearTimeout(saveTimer); setSaveState('saved');
    const raw = readRaw(KEY), mine = !!(raw && raw.profile);
    profile = A.normalizeProfile(mine ? raw.profile : A.createEmptyProfile());
    pageId = (mine && raw.page) || newId();
    undoStack = []; redoStack = []; lastKey = null;
    emit({ kind: 'load' });
  }

  function readSaved() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
      return raw && raw.profile ? A.normalizeProfile(raw.profile) : null;
    } catch (e) { return null; }
  }

  // Leaving the page never loses the last change.
  addEventListener('pagehide', () => { if (saveState === 'saving') { clearTimeout(saveTimer); writeNow(); } }); // (an out-of-date tab still won't overwrite)

  A.studio = Object.assign(A.studio || {}, {
    store: {
      get: () => profile,
      commit, undo, redo, load, readSaved, useScratch, ownPage, setSlug, resolve, newPage,
      get page() { return pageId; },
      onConflict: (fn) => conflictListeners.add(fn),
      get scratch() { return key === SCRATCH; },
      canUndo: () => undoStack.length > 0,
      canRedo: () => redoStack.length > 0,
      subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      onSaveState: (fn) => { statusListeners.add(fn); fn(saveState); },
    },
  });
})();
