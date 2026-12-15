/*
 * Starts the draft adapter in the Studio demo page. A module, loaded by studio-loader.js.
 *
 * Everything here is a STAND-IN. The backend is `createMockDraftServer`: it lives in this page,
 * keeps its drafts in memory, and forgets them when the page closes. Nothing is sent to Supabase
 * or anywhere else, and nothing is stored in the browser.
 *
 * What is real is the code between the Studio and the backend: the field mapping, the draft client,
 * the autosave controller and the save-status rules. The panel at the bottom left lets you make the
 * mock backend misbehave, to see them work.
 */
import { createDefaultDesignSettings } from '@/lib/design-settings';
import { createEmptyAthleteProfile } from '@/lib/athlete-profile';
import { applyDraftPatch, toDraftFields } from '@/lib/draft-fields';
import { openStudioDraft } from '@/lib/studio-draft-bridge';
import { studioToDraft } from '@/lib/studio-draft-mapping';
import { createMockDraftServer } from '@/test-support/draft-backend-mock';

const hooks = window.__studioDraftHooks;
const OWNER = 'demo-athlete';
const OTHER = 'demo-other-athlete';

const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const list = (items) => (items.length ? esc(items.join(', ')) : 'none');

// — A mock draft that matches the example athlete, and another account's draft —
const studio = hooks.getProfile();

// The example athletes' highlight links are placeholders with no web address, which a draft refuses
// (a link must be https). So that the demo can show a clean save, they are removed at the start and
// the panel says so. This is the DEMO's example only: a real athlete's links are never removed.
let startNote = '';
if (Array.isArray(studio.data.highlightLinks)) {
  const kept = studio.data.highlightLinks.filter((link) => link && typeof link.url === 'string' && link.url.trim() !== '');
  const removed = studio.data.highlightLinks.length - kept.length;
  if (removed > 0) {
    studio.data.highlightLinks = kept;
    hooks.loadProfile(studio);
    startNote = 'This example had ' + removed + ' highlight link(s) with no web address, which a draft refuses. The demo removed them so you can see a clean save.';
  }
}
const blank = (name) =>
  toDraftFields(
    { ...createEmptyAthleteProfile(), slug: name === 'Other' ? 'demo-other' : 'demo-athlete', firstName: name },
    createDefaultDesignSettings(),
    { heroPhotoPath: null, profilePhotoPath: null }
  );
// Only what a draft accepts is "already stored"; anything it refuses stays an unsaved difference,
// and the panel says so.
const mapped = studioToDraft(studio).fields;
const seeded = applyDraftPatch(blank('Demo'), JSON.stringify(mapped), { ownerUserId: OWNER });
const seed = seeded.ok ? seeded.value : blank('Demo');

const server = createMockDraftServer({ [OWNER]: seed, [OTHER]: blank('Other') }, OWNER);
const opened = await openStudioDraft({ backend: server.backend, ownerUserId: OWNER, studio, mock: true });

if (!opened.ok) {
  hooks.setStatus(opened.status);
  throw new Error('the mock draft could not be opened: ' + opened.reason);
}
const bridge = opened.bridge;

// — The Studio's changes go to the bridge, and its status comes back —
let status = bridge.status();
let panelOpen = false;
let note = '';

hooks.attach(bridge);
bridge.onStatus((next) => { status = next; hooks.setStatus(next); render(); });
hooks.setStatus(status);
bridge.studioChanged(hooks.getProfile());

server.onAuth((userId) => bridge.authChanged(userId));
server.onActivity(() => render());

addEventListener('beforeunload', (event) => { if (bridge.hasUnsavedWork()) event.preventDefault(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') bridge.flush(); });

// — The cover: while signed out or another account is signed in, the Studio is not shown —
const cover = document.createElement('div');
cover.setAttribute('data-draft-cover', '');
cover.hidden = true;
cover.style.cssText = 'position:fixed;inset:0;z-index:2147482000;display:grid;place-items:center;background:#F3F1EC;color:#111;font:500 15px/1.5 system-ui,sans-serif;text-align:center;padding:24px';
document.body.appendChild(cover);

// — The panel —
const panel = document.createElement('div');
panel.setAttribute('data-draft-panel', '');
panel.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483000;width:min(380px,calc(100vw - 24px));max-height:70vh;overflow:auto;font:500 12px/1.45 system-ui,sans-serif;color:#111;background:#FFF6D6;border:1px solid #E5C766;border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.25)';
document.body.appendChild(panel);

const button = (id, label, extra = '') => `<button type="button" data-do="${id}" ${extra} style="margin:2px 4px 2px 0;padding:3px 8px;font:inherit;border:1px solid #B79A3A;border-radius:6px;background:#fff;cursor:pointer">${esc(label)}</button>`;

function render() {
  const hidden = bridge.hidden();
  cover.hidden = !hidden;
  if (hidden) {
    cover.innerHTML = `<div style="max-width:420px"><p style="font-size:20px;font-weight:600;margin:0 0 8px">${esc(status.text)}</p>
      <p style="margin:0 0 6px">The editor is hidden. Your edits are kept in this tab's memory and nothing is sent.</p>
      <p style="margin:0;color:#5E6068;font-size:12px">This cover is the demo's stand-in: a real port unmounts the editor. Use the panel below to sign back in.</p></div>`;
  }

  const actions = status.actions.map((action) => ({
    retry: button('retry', 'Try again'),
    recheck: button('recheck', 'Check sign-in'),
    'resolve-conflict': button('mine', 'Keep my changes (overwrite those fields)') + button('theirs', 'Use the newer draft (drop my edits)'),
  }[action])).join('');

  const head = `<button type="button" data-do="toggle" style="all:unset;cursor:pointer;display:block;padding:8px 12px">
    <b>MOCK DRAFT</b> · ${esc(status.short)} · not saved to Supabase ${panelOpen ? '▾' : '▸'}</button>`;
  let body = '';
  if (panelOpen) {
    body = `<div style="padding:0 12px 10px;border-top:1px solid #E5C766">
      <p style="margin:8px 0 4px"><b>${esc(status.text)}</b></p>
      <p style="margin:2px 0">${esc(status.detail)}</p>
      <p style="margin:4px 0"><b>Waiting or refused:</b> ${list(status.pending)}</p>
      <p style="margin:4px 0"><b>No place to be saved yet:</b> ${list(status.notStored)}</p>
      <p style="margin:4px 0"><b>Mock revision:</b> ${server.rows.get(OWNER).revision} · saves received: ${server.saves}
        · device storage blocked: ${hooks.blocked.writes} writes</p>
      ${startNote ? `<p style="margin:4px 0;color:#5E6068">${esc(startNote)}</p>` : ''}
      ${note ? `<p style="margin:4px 0;color:#7A4B00">${esc(note)}</p>` : ''}
      <div style="margin:6px 0">${actions}</div>
      <p style="margin:8px 0 2px"><b>Make the mock backend misbehave</b> (applies to the next save):</p>
      <div>
        ${button('offline', server.fault === 'offline' ? 'Offline: ON' : 'Go offline')}
        ${button('lose-answer', 'Lose the next answer')}
        ${button('lose-request', 'Lose the next request')}
        ${button('elsewhere', 'Edit from another tab')}
        ${button('not-invited', 'Not invited')}
        ${button('revoked', 'Revoke invitation')}
      </div>
      <p style="margin:8px 0 2px"><b>Accounts:</b> signed in as ${server.who === OWNER ? 'the owner' : server.who === OTHER ? 'ANOTHER account' : 'nobody'}</p>
      <div>${button('signout', 'Sign out')}${button('other', 'Switch to another account')}${button('owner', 'Sign back in as the owner')}</div>
      <p style="margin:8px 0 0;color:#5E6068">Nothing here is Supabase. Photos are not part of this demo.</p></div>`;
  }
  panel.innerHTML = head + body;
}

panel.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-do]');
  if (!target) return;
  const action = target.getAttribute('data-do');
  note = '';
  if (action === 'toggle') panelOpen = !panelOpen;
  else if (action === 'retry') await bridge.retry();
  else if (action === 'recheck') await bridge.recheck();
  else if (action === 'mine' || action === 'theirs') {
    const loaded = await bridge.resolveConflict(action);
    if (loaded) hooks.loadProfile(loaded);
    note = action === 'theirs' ? 'Loaded the newer draft. Your unsaved edits were dropped, as you chose.' : 'Kept your changes over the newer draft.';
  } else if (action === 'offline') server.fault = server.fault === 'offline' ? null : 'offline';
  else if (action === 'lose-answer' || action === 'lose-request' || action === 'not-invited' || action === 'revoked') server.fault = action;
  else if (action === 'elsewhere') {
    const row = server.rows.get(OWNER);
    server.changeElsewhere(OWNER, { city: 'Changed in another tab ' + row.revision });
    note = 'Another tab changed the draft (the city). Your next save will be refused as stale.';
  } else if (action === 'signout') server.signInAs(null);
  else if (action === 'other') server.signInAs(OTHER);
  else if (action === 'owner') { server.signInAs(OWNER); await bridge.recheck(); }
  render();
});

render();
