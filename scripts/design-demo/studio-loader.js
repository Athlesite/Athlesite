/*
 * Classic script, loaded by scripts/design-demo/server.mjs straight after the Studio's own store.
 * Willy's files are not edited. It does three things, in this order, all before the Studio's other
 * scripts run:
 *
 *   1. BLOCKS the Studio's browser storage of the profile. The Studio's own autosave writes the whole
 *      profile to localStorage and reads it back; here both are refused, so nothing private is kept
 *      on this device. Photos (IndexedDB) are refused too: photo upload is not part of this slice.
 *   2. Puts a stand-in in front of the Studio's store, so that every change is handed to the draft
 *      bridge and the Studio's save-status line shows what the bridge says, not what the browser did.
 *   3. Loads the bridge (studio-boot.js). Until it is running the Studio is "saving", never "saved".
 *
 * Nothing leaves this computer.
 */
(function () {
  'use strict';
  var A = window.Athlesite;
  var real = A && A.studio && A.studio.store;
  if (!real) return;

  // 1 — No device storage of the profile.
  var KEY = 'athlesite-studio-v1';
  var blocked = { writes: 0, reads: 0 };
  try {
    var proto = Storage.prototype;
    var setItem = proto.setItem;
    var getItem = proto.getItem;
    proto.setItem = function (key) {
      if (key === KEY) { blocked.writes += 1; return; }
      return setItem.apply(this, arguments);
    };
    proto.getItem = function (key) {
      if (key === KEY) { blocked.reads += 1; return null; }
      return getItem.apply(this, arguments);
    };
    // Photo storage: refuse to open it. The Studio reports a photo it cannot store.
    if (window.indexedDB && window.indexedDB.open) {
      window.indexedDB.open = function () {
        var request = { error: new Error('blocked in the draft demo'), result: undefined };
        setTimeout(function () { if (request.onerror) request.onerror({ target: request }); }, 0);
        return request;
      };
    }
  } catch { /* storage may be absent: nothing to block */ }

  // 2 — The Studio's store, with its save status driven by the bridge.
  var statusFns = [];
  var current = 'saving';
  var attached = null;
  var lastStatus = null;

  function paint(status) {
    var el = document.getElementById('save-state');
    if (!el || !status) return;
    el.textContent = status.short;
    el.title = status.detail;
  }
  function setState(state, status) {
    current = state;
    statusFns.forEach(function (fn) { fn(state); });
    if (status) { lastStatus = status; paint(status); }
  }

  real.subscribe(function (profile) {
    if (attached) attached.studioChanged(structuredClone(profile));
  });

  A.studio.store = Object.assign({}, real, {
    onSaveState: function (fn) { statusFns.push(fn); fn(current); if (lastStatus) paint(lastStatus); },
  });

  window.__studioDraftHooks = {
    blocked: blocked,
    getProfile: function () { return structuredClone(real.get()); },
    /** Replaces the Studio's profile (a conflict was resolved). Clears undo history, as a load does. */
    loadProfile: function (profile) { real.load(profile, { save: false }); },
    attach: function (bridge) { attached = bridge; },
    setStatus: function (status) { setState(status.studioState, status); },
  };

  // 3 — The bridge. If it cannot start, say so: the Studio must not look saved.
  setState('saving', { short: 'Starting draft…', detail: 'The draft adapter is starting.' });
  import('/__demo/studio-boot.js').catch(function (error) {
    console.error('draft adapter failed to start', error);
    setState('error', { short: 'Adapter not running', detail: 'The draft adapter did not start, so nothing is being saved.' });
  });
})();
