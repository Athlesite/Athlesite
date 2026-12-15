/*
 * MOCK SAVE for the Studio demo. Loaded by scripts/design-demo/server.mjs, straight after the
 * Studio's own store. Willy's files are not edited.
 *
 * It puts a stand-in for the future draft save in front of the Studio's store:
 *   - every change schedules a save, which goes to the LOCAL demo server (POST /__demo/save);
 *   - the Studio's save-status line ("Saving…", "Draft saved", "Couldn't save your draft") is
 *     driven by that save instead of by the browser's storage;
 *   - a small chip says what is simulated, and what our real product would hold back or refuse.
 *
 * Nothing leaves this computer. Not connected to Supabase.
 */
(function () {
  'use strict';
  var A = window.Athlesite;
  var real = A && A.studio && A.studio.store;
  if (!real) return;

  var DELAY = 600; // like the design's own pause before it saves, a little longer
  var listeners = [];
  var state = 'saved';
  var timer = null;
  var sequence = 0;
  var simulate = { fail: false, slowMs: 0 };
  var last = { revision: 0, savedAt: null, heldBack: [], unstored: [], problems: [] };

  function setState(next) {
    state = next;
    listeners.forEach(function (fn) { fn(next); });
    paint();
  }

  function schedule() {
    clearTimeout(timer);
    setState('saving');
    timer = setTimeout(send, DELAY);
  }

  function send() {
    var mine = (sequence += 1);
    var profile = real.get();
    var wait = new Promise(function (resolve) { setTimeout(resolve, simulate.slowMs); });
    wait.then(function () {
      if (simulate.fail) throw new Error('simulated network failure');
      return fetch('/__demo/save', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profile: profile }),
      });
    }).then(function (response) { return response.json(); }).then(function (result) {
      // An older answer must not change what a newer edit is showing.
      if (mine !== sequence) return;
      last = {
        revision: result.revision || last.revision,
        savedAt: result.savedAt || last.savedAt,
        heldBack: result.heldBack || [],
        unstored: result.unstored || [],
        problems: result.problems || [],
      };
      setState(result.ok ? 'saved' : 'error');
    }).catch(function () {
      if (mine !== sequence) return;
      setState('error');
    });
  }

  // The Studio announces every change, undo, redo and load. All of them are saved.
  real.subscribe(function () { schedule(); });

  A.studio.store = Object.assign({}, real, {
    onSaveState: function (fn) { listeners.push(fn); fn(state); },
  });

  // — The chip —
  var open = false;
  var chip = document.createElement('div');
  chip.setAttribute('data-demo-chip', '');
  chip.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483000;max-width:340px;' +
    'font:500 12px/1.45 system-ui,sans-serif;color:#111;background:#FFF6D6;border:1px solid #E5C766;' +
    'border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.25);';
  document.addEventListener('DOMContentLoaded', function () { document.body.appendChild(chip); paint(); });
  if (document.body) { document.body.appendChild(chip); }

  function esc(text) {
    return String(text).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function list(items) {
    return items.length ? esc(items.join(', ')) : 'none';
  }

  function paint() {
    var label = state === 'saving' ? 'saving' : state === 'error' ? 'save failed' : 'saved (mock)';
    var html = '<button type="button" data-toggle style="all:unset;cursor:pointer;display:block;padding:8px 12px">' +
      '<b>MOCK DEMO</b> · ' + label + ' · nothing leaves this computer ' + (open ? '▾' : '▸') + '</button>';
    if (open) {
      html += '<div style="padding:0 12px 10px;border-top:1px solid #E5C766">' +
        '<p style="margin:8px 0 4px"><b>Simulated:</b> the save. It goes to this computer only; no account, no database, no hosted writes.</p>' +
        '<p style="margin:4px 0"><b>Mock revision:</b> ' + last.revision + '</p>' +
        '<p style="margin:4px 0"><b>Our real contract would hold back</b> (not added yet): ' + list(last.heldBack) + '</p>' +
        '<p style="margin:4px 0"><b>Our product has nowhere to keep:</b> ' + list(last.unstored) + '</p>' +
        (last.problems.length ? '<p style="margin:4px 0;color:#9B1C1C"><b>It would refuse:</b> ' + list(last.problems) + '</p>' : '') +
        '<label style="display:block;margin:6px 0 2px"><input type="checkbox" data-fail' + (simulate.fail ? ' checked' : '') + '> Simulate a network failure</label>' +
        '<label style="display:block;margin:2px 0">Slow network: <select data-slow>' +
        [0, 1500, 5000].map(function (ms) {
          return '<option value="' + ms + '"' + (simulate.slowMs === ms ? ' selected' : '') + '>' + (ms ? ms / 1000 + ' s' : 'off') + '</option>';
        }).join('') + '</select></label>' +
        (state === 'error' ? '<button type="button" data-retry style="margin-top:6px">Try saving again</button>' : '') +
        '</div>';
    }
    chip.innerHTML = html;
  }

  chip.addEventListener('click', function (event) {
    var target = event.target;
    if (target.closest('[data-toggle]')) { open = !open; paint(); }
    if (target.closest('[data-retry]')) { schedule(); }
  });
  chip.addEventListener('change', function (event) {
    var target = event.target;
    if (target.matches('[data-fail]')) simulate.fail = target.checked;
    if (target.matches('[data-slow]')) simulate.slowMs = Number(target.value) || 0;
  });
})();
