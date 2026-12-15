# Studio draft-saving adapter (local, not connected)

Status: **local only, not reviewed, not connected.** Branch `claude/studio-draft-adapter`. It authorizes no
Supabase, migration, RLS, Storage, auth or deployment change, and touches no page or component of the real app
(a test enforces that). Willy's snapshot (`design-v1.2`, `3a1784a`) is not edited.

## What it is

An adapter that lets Willy's Studio save into one private draft through the reviewed draft client and autosave
controller (PRs #49 to #51), plus a demonstration that runs it against a **mock** backend.

| File | Job |
| --- | --- |
| `src/lib/studio-draft-mapping.ts` | The whole mapping between the Studio's profile and the 31 draft fields, in one table. Reports what has nowhere to go. |
| `src/lib/studio-draft-bridge.ts` | One Studio, one draft. Sends only the fields that changed, so undo and redo are ordinary edits. Explicit conflict recovery. |
| `src/lib/studio-save-status.ts` | Eight autosave states become one honest status. `saved` only when truly saved. |
| `src/test-support/draft-backend-mock.ts` | The mock backend: revisions, validation, eligibility, accounts, and faults on demand. In memory only. |
| `scripts/design-demo/` | Serves Willy's design read-only and puts the adapter in front of it, without editing his files. |

Not here: creating a draft (unreviewed; the adapter refuses with "No draft yet"), photos, publishing.

## How to open and test it

```
npm run demo:design          # or: PORT=8739 npm run demo:design   (if 8738 is taken)
```

Open the address it prints, `.../studio-v1/studio.html?ex=jordan-bell`. Needs the design worktree at
`../athlesite-design-ref` on `design-v1.2` (or set `DESIGN_ROOT`).

- Edit anything, switch looks (Design), change colours, cover, "Darken the photo", Motion, positions, undo and redo.
- Watch the top-bar status. It is Willy's line, with the adapter's text: `Saved (mock) · N not stored`.
- Click the yellow **MOCK DRAFT** panel (bottom left): what is waiting, refused or not stored, and buttons that make
  the mock misbehave: offline, lose an answer, lose a request, edit from another tab (a conflict), not invited,
  revoked, sign out, another account.
- Leaving with unsaved work asks first.
- The demo removes the example athlete's highlight links at the start and says so. Willy's Film section reads
  them, so it shows "Empty". **Correction (2026-12-15):** the demo's on-screen note says the links were removed
  for having "no web address". That is wrong. A draft accepts an empty address. The real cause is that the
  example's link carries extra keys (`poster`, `x`, `y`), which a draft does not accept. See
  `studio-field-privacy-contract.md` §6. The note in `scripts/design-demo/studio-boot.js` still has the wrong
  wording and needs fixing in code.

Tests: `npm test` (the new ones are `studio-*.test.ts` and `scripts/design-demo/server.test.mjs`).

## Simulated versus functional

| Real code (the part to be reviewed and reused) | Simulated |
| --- | --- |
| Field mapping, the draft client, autosave timing, one-request-at-a-time, never resending an unknown write, read-back, held (refused) input, conflict choices, status rules, the real field and design validators | The backend (in the page), the sign-in and account switch, other tabs, the invitation, the network |

Nothing is stored in the browser: the loader refuses the Studio's own `localStorage` autosave (and photo
storage) from outside, and the panel counts the refusals. A mock save is never described as stored on a server.

## Field mapping

23 of the Studio's 52 profile fields map to draft fields, one to one, as typed (nothing is clamped or repaired,
so the draft's own rules decide): `slug, firstName, lastName, sport, position, classYear, schoolOrTeam, city,
state, heightIn, weightLb, bio, heroPhotoPosition X/Y/Zoom, highlightLinks, recruitingStatus, recruitingContact,
recruitingNotes, social (6 links), nilOpen, nilContact, nilInterests`, and `design` as `design_settings`.

**29 Studio-only fields have no draft field.** They stay in the Studio's memory, are listed in the status
whenever they hold a value, and are never called saved: `nilOffers, nilAudience, nilPartners, nilContactRole,
profileLinks, level, league, academicYear, redshirt, eligibility, division, conference, committedTo,
transferPortal, draftEligible, jerseyNumber, tagline, heroPhotoUrl, heroPhotoAlt, stats, milestones, gallery,
gpa, intendedMajor, custom, sportDetails, results, resultsTitle, resultColumns`. Also tracked: any social link
beyond our six, and any design key the contract refuses (today `motion` and `layout.shade`, until the contract
branch `claude/design-v12-contract` is reviewed and merged; the adapter asks the real contract, so they switch
on by themselves).

## What happens in each state

| State | Studio line | What the athlete can do | Edits |
| --- | --- | --- | --- |
| Unsaved / saving | Unsaved changes / Saving… | wait | kept |
| Saved | Saved (mock) [· N not stored] | | |
| Unknown outcome | Checking last save… (an error state) | wait; it is read back, never resent | kept |
| Last save not found | Last save not found | **Try again**, explicitly | kept |
| Refused fields | Some changes refused | change them | kept, named |
| Conflict (another tab) | Changed elsewhere | **Keep mine** (only my edited fields overwrite) or **Use the newer draft** (drops mine) | kept until chosen |
| Signed out / other account | Signed out / Other account | check the sign-in; the editor is covered | kept in memory |
| Not invited / revoked | Not invited yet / Can't save here | try again | kept |
| Offline | Couldn't save | try again; no automatic loop | kept |

## Remaining work before real, authenticated draft storage

1. **A real backend and sign-in**: `supabaseDraftBackend` and the auth listener behind the same interface, and the
   hook (`use-draft-editor`) in the React port. The adapter takes any `DraftBackend`; nothing in it is mock-specific.
2. **Port the Studio into the app** (handoff §4). The loader's tricks are demo-only: in the port, delete the
   Studio's `writeNow`/`readSaved`/IndexedDB, **unmount** the editor instead of covering it, and clear its state on
   sign-out and account change.
3. **Draft creation and first run**: the first draft, the username, the not-invited screen. Creation is built but
   unreviewed; this adapter does not depend on it.
4. **Merge the design contract** (`claude/design-v12-contract`, unreviewed) so `shade` and `motion` are stored.
5. **Storage for the 29 Studio-only fields** (bounded private JSON, handoff §3.5). Until then they are lost on
   leaving the tab. This needs founder decisions about what is private.
6. **Photos**: upload, and `heroPhotoUrl` versus our owned Storage path.
7. **Publishing and the draft/published split**: autosave must not reach a live page.
8. **Willy's design for the new states.** The Studio has three states; a draft has fifteen. The demo repaints his
   status text and adds a panel; conflict, signed-out, not-invited and refused-field screens need his design.
9. **Highlight links**: the adapter must send each link as `{label, url}` only (poster, x and y are not stored),
   trimmed, and the Studio should validate with the draft's own rule before saving. See
   `studio-field-privacy-contract.md` §6.
10. **Independent review** of the adapter, especially conflict recovery ("keep mine" sends a whole design when
    any design control changed), the hidden-editor handling, and the mock's fidelity to the SQL.

## Known limits of the demo

- The cover for another account is cosmetic: the Studio is still in the page. A real port must unmount it.
- Undo history is cleared when "Use the newer draft" loads a draft (the Studio's own `load`).
- The mock never forgets until the page closes, and has no real concurrency.
- No Codex review; no hosted Supabase; nothing pushed.
