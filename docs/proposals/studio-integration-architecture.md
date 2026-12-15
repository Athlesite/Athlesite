# Studio integration: architecture and readiness

Status: **proposal for the two founders. Analysis only.** It adds no SQL, no code and no storage group, and it
authorizes no merge, push, deployment, hosted-project or policy change. **Nothing here has had an independent
(Codex) review.** Written 2026-12-15 from `main` (`cf2ad48`), the draft chain (PRs #49 to #51), the local branches
named in §1, Willy's approved `design-v1.2` (`3a1784a`), and a read of the Next.js 16 docs bundled in
`node_modules/next/dist/docs` (this repo's `AGENTS.md` requires that before any Next code is written; none is).

## 0. The short version

- **The smallest practical path is to port the look renderer first.** Willy's five looks are one pure function
  (`renderSite(profile)` returns an HTML document). I ran it in plain Node on all 15 examples × 5 looks: 75 renders,
  none threw, all deterministic, 11 KB on average. That makes a **fidelity-tested port with golden fixtures**
  possible before any editor, auth or storage work, and it is the part with the most visual risk.
- **Preview and published page should use the same renderer**, so what the athlete previews is what is published.
- **Nothing needs the database for the first slices.** The editor, the status states and the adapter all run
  against the existing mock backend.
- **Hosted work and anything public stay behind explicit gates** (§9).
- **No blocking conflict with Willy's design was found.** There are eight things his prototype does that must not
  be ported as they are (§11); none stops the plan.

## 1. Dependency map

### 1.1 Branches and what contains what

```
main (cf2ad48)  ← M1 slice 2 merged (PR #47): db/m1 SQL source, draft rules, design contract
 └─ m1-draft-client   PR #49  draft   e724794     reviewed (Codex: pass with notes)
     └─ m1-autosave   PR #50  draft   23007eb     reviewed (Codex: pass with notes, after repair)
         └─ m1-draft-hook  PR #51  draft  3b87b10 reviewed (Codex: pass with notes)
             ├─ m1-draft-create        local 4bee274  NOT fully reviewed (last two fixes unreviewed)
             └─ studio-draft-adapter   local 5ff8b68  not reviewed   (also merges design-demo a62ebcf)
                 └─ studio-field-contract  local 5c5eb7f  not reviewed (docs only)
                     └─ studio-adapter-compat  local cc1b8cc  not reviewed
design-v12-contract  local cd8ea8e  off main, not reviewed   (changes TypeScript AND db/m1 SQL)
design-demo          local a62ebcf  off main, not reviewed   (local demo tooling only)
```

`m1-draft-create` does **not** contain the adapter chain, and the adapter chain contains neither
`m1-draft-create` nor `design-v12-contract`. They can be combined later in any order; none depends on another.

### 1.2 What the integration needs, by review state

| Needed piece | Where it lives | State | Needed for |
| --- | --- | --- | --- |
| Draft rules, M1 SQL source (31 fields) | `main` | merged, reviewed, tested on real PostgreSQL 17 in CI | everything that saves |
| Draft client, autosave, React hook | PRs #49, #50, #51 | **reviewed, still drafts, not merged** | any real saving |
| Studio mapping, link rule, status, bridge | adapter chain | **unreviewed** | Studio saving |
| `shade` and `motion` in design settings | `design-v12-contract` | **unreviewed; touches SQL** | saving the v1.2 design settings |
| Draft creation | `m1-draft-create` | **unreviewed** | first draft, first-run flow |
| Field storage groups (29 Studio-only fields) | proposal only (`studio-field-privacy-contract.md`) | **not designed into SQL; decisions D1 to D10 open** | saving those fields |
| Look renderer (TypeScript) | does not exist yet | to be written, slice U1 | preview and any published page |
| Draft/published split, publish action | does not exist | not started | anything public from the Studio |
| Photo upload and Storage policy for drafts | not built; H0/H1 CONDITIONAL, H0-15 unresolved | blocked on review | photos |
| M1 SQL applied to a project | applied **nowhere** | needs a **hosted test project** and founder authorization | real draft saving |

### 1.3 Contracts that must hold

The 18-column public function is unchanged; no new column is selectable by `anon`; saves go only through
`save_profile_draft` with the revision check; the draft table is owner-only; every Studio value is private unless
the visibility process says otherwise (`studio-field-privacy-contract.md` §3).

## 2. Where Willy's design lands in the app

### 2.1 What is there today

| Today | File | Becomes |
| --- | --- | --- |
| Public athlete page: older design, server component, `notFound()`, owner "edit" link, signed hero photo | `src/app/(site)/[slug]/page.tsx`, `AthleteProfileView.tsx`, `src/components/profile/*` | rendered by the new look renderer after the public projection |
| Editor: form, with the sign-in, attestation and blocked gates decided on the server | `src/app/(site)/edit-profile/page.tsx`, `EditProfileForm.tsx` | the Studio editor. **Keep the server-side gating exactly as it is** and swap only the final component |
| First-run wizard: age gate, email code, adult terms, athlete info | `src/app/(site)/get-started/page.tsx`, `src/components/onboarding/*` | the Studio's setup, keeping the product's age-gate and OTP logic and tests |
| Marketing homepage (older design) | `src/app/(site)/page.tsx`, `src/components/marketing/*` | Willy's new homepage, **last** (handoff §5) |
| Site chrome (header, footer) for every `(site)` route | `src/app/(site)/layout.tsx` | not used by the Studio (see below) |

### 2.2 New places

- **A `(studio)` route group with its own layout and no header or footer.** The Studio is a full-screen
  application with its own top bar. The repo already separates chrome this way: `/guardian/*` sits outside
  `(site)`. The editor route can stay `/edit-profile`; only the layout wrapping it changes.
- **A development-only route** (for example `/studio-lab`) that renders the Studio with **mock data only** and
  answers `notFound()` outside development, with a test for that. It is where slices U1 to U4 are seen.
- **A static asset folder** for the look stylesheets and the page script (cacheable, same origin).
- **`src/lib/studio-render/`** (new, pure TypeScript): the renderer.
- Everything the adapter already provides (`studio-draft-mapping`, `studio-link-check`, `studio-save-status`,
  `studio-draft-bridge`) is framework-free and stays in `src/lib/`.

### 2.3 The CSS collision

`src/app/globals.css` is Tailwind v4 (`@import "tailwindcss"`) with its resets and dark brand tokens. Willy's Studio
chrome (`studio.css`, 613 lines) and every look (1,400 lines of CSS) assume they own the page. So:
**the page a look makes is always rendered inside an iframe** (preview and, later, published), which isolates it
completely; and **the Studio chrome is scoped under one root class** (or a CSS module) in the `(studio)` layout, so
neither side changes the other. No look is ever rendered as React children of the app.

## 3. Architecture decisions

### D-A. How the five looks are produced

| Option | What | Verdict |
| --- | --- | --- |
| **1. Port the string renderer to TypeScript** (about 3,000 lines of JS plus 1,400 of CSS) | Pure `renderSite(profile)`; one code path for preview and published page; fidelity proven by golden tests | **Recommended** (also handoff §4.2 option 1) |
| 2. Rebuild each look as React components | Idiomatic, but a rewrite of every look, new fidelity risk, and preview would need the same | Later, if ever |
| 3. Ship Willy's JavaScript as a "legacy island" | Fastest to start | **Rejected**: global state, browser storage, no types, cannot be reviewed or tested the way the rest is |

### D-B. How the page is shown

- **Preview (owner only, in the editor):** a sandboxed iframe with `srcdoc`, `sandbox="allow-scripts"` and
  **without** `allow-same-origin`, so the page's script gets an opaque origin: no cookies, no storage, no access to
  the app, no network identity. Willy's own preview uses an iframe with no sandbox; this is the one deliberate
  difference. The page's only storage use (an "opening plays once" flag in `sessionStorage`) is already inside a
  `try`/`catch`; U1 must test that it degrades quietly.
- **Published page (later, behind its own gate):** the same renderer on the server after the public projection.
  Because it carries its own script and styles, it must be served with its own **Content-Security-Policy**. The
  bundled Next docs say a nonce policy needs dynamic rendering and is set in the request proxy (as the guardian
  route already does in `src/proxy.ts`); a route handler returning the whole document, or an iframe of one, are the
  two candidates. **Choosing between them is a security design to review before it is built.** It is not part of
  the first slices.

### D-C. How Studio connects to the draft code

There are two reviewed-or-nearly-reviewed layers that overlap:

- the **hook's host** (`createDraftEditor`, PR #51): loads the signed-in athlete's draft, hides it on sign-out or
  account change, rechecks the sign-in before showing it again, reloads, and exposes `edit`, `flush`, `retry`;
- the **adapter's bridge** (`openStudioDraft`, local): maps the Studio profile to fields, sends only differences,
  tracks unsupported values and link problems, resolves a conflict explicitly.

**Recommendation: the Studio hook is the host plus a thin Studio layer**, not two parallel identity systems:

```
useStudioDraft()                       (React, one hook)
  ├─ useDraftEditor(deps)              reviewed host: load, sign-in, hidden, recheck, reload
  │     └─ ReadyDraft { fields, values, save, edit, flush, retry }
  └─ Studio layer (pure, already built, tested):
        studioToDraft(profile) → diffFields → ready.edit(changes)     // undo and redo are edits
        toStudioStatus(ready.save, { notStored, issues, mock })       // the 15 honest states
        linkIssues(profile.data.highlightLinks)                       // before saving
        resolveConflict("theirs") = host.reload()
        resolveConflict("mine")   = capture my fields → reload → ready.edit(only those fields)  [new, small]
```

Why: the host already has the identity and lifecycle behaviours that took several review rounds to get right. The
bridge class remains useful for the demo and as the reference for the Studio layer, but production should not run
two copies of the same identity logic. **This needs a small refactor of the bridge to take a host-shaped port, to be
done in slice U3 and reviewed.** For U1 and U2 neither is needed.

## 4. Unsupported fields: visible and explicitly unsaved

Until a field has a storage contract, the Studio **keeps it in memory and shows it everywhere it is edited**, and
says so every time. Spec for the UI (Willy's look, with new states he must design):

1. **Where the athlete types it**: a small marker beside the control, "Only on this page for now", in the same
   quiet style as his existing "Private" tag. It is **not** the "Private" tag (that means stored and private).
2. **In the status line**: the short label already built, `Saved (mock) · N not stored`, and the detail view lists
   the names. **Never plain "Draft saved"** while any such value holds something.
3. **On leaving**: values that cannot be saved are **lost when the tab closes**, so they **must count as unsaved
   work for the leave warning**. Today the adapter's `hasUnsavedWork` leaves them out. Change: warn with "N fields
   can't be saved yet and will be lost" while any exist. This is a behaviour change to specify and test in U3.
4. **Committed status**: shown as chosen, marked not saved, and the draft keeps its earlier status (built).
5. **Link metadata** (poster, focus point): kept in the Studio, listed as not stored (built).
6. **When a field gains storage**: its marker disappears and its values are sent on the next edit. No data
   migration for these is possible because nothing was ever stored.

## 5. Browser and UI behaviour

All of this is already implemented and tested in the adapter/bridge for the demo; the table is the contract the
React port must keep. "Kept" means held in the tab's memory and the Studio's own state, never in browser storage.

| Situation | What the athlete sees | What happens | Edits |
| --- | --- | --- | --- |
| Typing, rapid edits | "Unsaved changes" then "Saving…" | one save after a pause (1.5 s, 10 s at most); one request at a time | kept |
| Saved | "Draft saved" (mock: "Saved (mock)") plus the not-stored count | only for a draft the backend confirmed | stored |
| Save refused for a field | "Some changes refused", the field named, the reason in words | the rest still saves; the refused value stays visible | kept |
| Uncertain outcome (lost answer) | "Checking last save…" (an **error** state, never green) | read back; **never resent unasked**; if not found, "Last save not found" with a **Try again** button | kept |
| Conflict (changed in another tab) | "Changed elsewhere" and two explicit choices | nothing is sent until chosen: **Keep mine** (only my edited fields overwrite) or **Use the newer draft** (drops mine) | kept until chosen |
| Offline | "Couldn't save" and a **Try again** button | no automatic retry loop | kept |
| Not invited / revoked | "Not invited yet" / "Can't save here" | nothing is sent | kept |
| Sign-out (reported or discovered by a save) | the editor is **hidden**; "Signed out" | nothing is sent; only a verified sign-in as the same account shows it again | kept for that account |
| Another account signed in | hidden; "Another account"; **nothing of the draft is named** | nothing is sent or shown; the other account's draft loads only on an explicit action | kept for the first account only |
| Switch back | the editor returns after the sign-in is **verified first** | edits made while hidden are then sent | kept |
| Closing or reloading the tab | the browser's "leave?" prompt while anything is unsaved or cannot be saved (§4) | saves are tried when the tab is hidden; a save cannot be relied on at unload | warned |
| Navigating inside the app (links, Back) | Next's client navigation does **not** fire the browser prompt, so the Studio's exits must call `flush()` first and **ask** if it returns false ("Stay" or "Leave and lose N changes") | the hook's own cleanup drops unsaved edits | warned |
| Unmounting the component | nothing shown | timers and listeners removed, a save still checking the sign-in is withdrawn | dropped |

**The cover for another account in the demo is cosmetic.** In the app the Studio must be **unmounted**, and its
React state cleared, on sign-out and on account change. This is a requirement for U3, with a test.

## 6. What can be ported now, and what cannot

| Piece | Can start now with mock data | Must wait for |
| --- | --- | --- |
| Look renderer (five looks), preview iframe | **Yes** (slice U1) | independent review before it renders real athlete text |
| Studio shell: top bar, device switch, edit/visitor view, status line | **Yes** (U2) | nothing |
| Design panel and profile editors for the 23 supported fields | **Yes** (U3, mock) | nothing |
| Wiring to the hook, adapter and the mock backend | **Yes** (U3) | review before real use |
| The 29 Studio-only fields in the editor | **Yes, visible and marked not saved** (U4) | storage groups and decisions D1 to D10 |
| `shade` and `motion` saved | no | review and merge of `design-v12-contract` |
| Real draft saving, sign-in, account behaviour against a server | no | PRs #49 to #51 merged; **a hosted test project with the M1 SQL applied** (founder authorization) |
| Draft creation, first-run setup (real) | mock only | review of `m1-draft-create` |
| Photos | no | Storage review (H0/H1/H0-15) |
| Publish, the public page from the Studio | no | draft/published split; CSP design; privacy contract; review |
| Opt-in public statistics | no | privacy contract and security review |
| Academics and NIL collection | no | counsel |
| Homepage port | yes, but last | design agreement; fonts and licences |

## 7. Integration sequence, milestones and acceptance

Each milestone is local, reversible, and ends with `npm test`, lint, typecheck and build passing.

| # | Milestone | Acceptance |
| --- | --- | --- |
| M0 | **This plan approved**; the decisions in §10 made | founders sign off on D-A, D-B, D-C and the font rule |
| **U1** | **Renderer port and sandboxed preview, mock data, dev route** | §8 |
| U2 | **Studio shell** (top bar, status line, device and view switches, the sandboxed preview from U1) in the `(studio)` layout, mock data | visual match to the snapshot by screenshot comparison at three widths; no storage used; keyboard and screen-reader behaviour as the snapshot's own tests |
| U3 | **Editors and wiring**: the design panel, the 23 supported fields, `useStudioDraft` over the host and the Studio layer, the mock backend, the states of §5, the leave rules and unmounting | every row of §5 has a test; undo and redo; the five looks; all 15 examples load and save with only §4's fields reported unsaved |
| U4 | **Unsupported fields visible and marked** (the 29), the marker and leave warning | §4 holds; nothing unsupported is ever called saved |
| R1 | **Independent review** of U1 to U4 and of the adapter chain | no must-fix findings |
| G | **Merge the reviewed draft chain** (#49 to #51), then the adapter chain | founder authorization per merge |
| H | **Hosted test project with M1 applied**; swap the mock for the real backend and sign-in; run the real-server scenarios | founder authorization; CI-equivalent run; checked against a disposable project only |
| S | **Storage groups** one at a time, each with TypeScript, SQL and shared cases | reviews, D1 to D10 |
| P | Photos, draft/published split, publish, CSP, public page | separate gates (§9) |
| W | Homepage and first-run setup port | last |

## 8. The first practical UI slice: U1

**Name:** look renderer and sandboxed preview, with mock data.
**Why this one:** it is the largest fidelity risk, it needs no editor, no auth and no storage, and it is testable
without a browser. It also proves the single most important claim of the plan (preview equals published).

**Scope (narrow):**
- `src/lib/studio-render/`: the renderer and the five looks, ported from `render.js`, `looks/*.js`, `color.js` and
  the parts of `sports.js` and `profile.js` the renderer reads, as pure functions. No DOM, no storage.
- The look stylesheets and the page script as static assets, copied **unchanged** from the approved snapshot.
- A development-only route showing the 15 mock athletes, a look switcher and a Desktop/Phone switch, each in the
  sandboxed iframe. **No editor, no save, no auth, no network, no database.**
- Mock data only: the snapshot's 15 fictional athletes. No real athlete information.

**Out of scope:** the editor, any input, the draft code, photos (built-in example images are used as the
snapshot does), publishing, the public route, fonts in production.

**Acceptance criteria**
1. **Golden fidelity.** For each of the 15 examples and each of the five looks (75), the TypeScript output equals
   the snapshot renderer's output (hash per render, a few full fixtures). A script regenerates the hashes from the
   approved snapshot; the snapshot itself is never edited.
2. **Determinism.** The same input gives the same output.
3. **Hostile text.** Names, bios, labels and links containing `<script>`, quotes, `javascript:`, `data:`, a
   bidirectional override and an oversized value produce an escaped, inert page (no executable markup from athlete
   text); every link and image address passes the snapshot's own checks.
4. **Sandbox.** A rendered test asserts the iframe has `sandbox="allow-scripts"` and **not** `allow-same-origin`,
   and that the page script still runs and fails quietly where storage is unavailable.
5. **No leaks.** No look reads a field outside the profile it is given; the public view (Willy's
   `publicView`) is applied before rendering where the dev route offers "Published today".
6. **Gated.** The route answers `notFound()` outside development, with a test.
7. **No new storage, network or secret use**; lint, typecheck, build and the full test run pass.
8. Fonts: see decision F below.

**Estimated size:** about 3,000 lines of renderer to port and about 1,400 of CSS to copy, plus tests. The
fixtures are small (75 documents of about 11 KB).

## 9. Approval and review gates (exact)

| Gate | Before | Who | What is approved |
| --- | --- | --- | --- |
| **G0** | starting U1 | founders | this plan; the dev-only route; **fonts for the dev route (decision F)** |
| **G1** | merging U1 to U4 | independent reviewer | the renderer's escaping, the sandbox, the route gate, the adapter chain |
| **G2** | merging PRs #49 to #51, then the adapter chain | founders | each merge, one at a time |
| **G3** | merging `design-v12-contract` | independent reviewer, then founders | the TypeScript and the SQL change |
| **G4** | merging draft creation | independent reviewer, then founders | the last two fixes and the whole path |
| **G5** | creating any hosted project or applying M1 SQL anywhere | **founders** | the project, its cost, its lifetime, what is run |
| **G6** | each storage group | independent reviewer; counsel for academics and NIL | TypeScript, SQL, shared cases, privacy table |
| **G7** | photos | Storage review | resolves H0-15 and the draft-photo policy |
| **G8** | any public use of Studio data (stats, jersey number) | privacy contract, security review, counsel | the opt-in, the projection, the policy |
| **G9** | the Studio-rendered public page | independent reviewer | the draft/published split, the CSP and route design |
| **G10** | production fonts, Reel/Folio motion | founders | self-hosted fonts (SIL OFL); the motionin licence |

**Decision F (fonts).** Willy's looks load Google Fonts at runtime. For the **dev-only route** that is acceptable
only if the founders say so (it sends the developer's address to Google and is blocked by any future strict CSP).
Otherwise U1 renders with the closest installed fonts and the golden tests compare markup only, with a visual
check done separately. Either way **production requires self-hosted fonts** (G10). The app already self-hosts
Anton, Oswald and Geist through `next/font`, which shows the mechanism, but the preview is a separate document and
needs its own `@font-face` files.

## 10. Decisions needed now

| # | Decision | Recommendation |
| --- | --- | --- |
| I1 | D-A: port the renderer to TypeScript (not React, not a legacy island) | yes |
| I2 | D-B: preview in a sandboxed iframe without `allow-same-origin`; published page's CSP design deferred and reviewed | yes |
| I3 | D-C: one hook = the reviewed host plus the Studio layer; the bridge refactored in U3 | yes |
| I4 | A dev-only route for U1 to U4, with mock data only | yes |
| I5 | Fonts for the dev route (decision F) | markup-only golden tests, no Google Fonts; visual check separately |
| I6 | Unsupported values count as unsaved work for the leave warning (§4.3) | yes |
| I7 | Whether Willy's team will design the new states (conflict, signed-out, not-invited, refused, uncertain) before U3 | yes; until then the demo's plain styling stands in |
| D1 to D10 | the storage and privacy decisions in `studio-field-privacy-contract.md` §12 | unchanged |

## 11. Conflicts with Willy's design

None blocks the plan. These things in the prototype must not be ported as they are:

| Prototype behaviour | Why it conflicts | Resolution |
| --- | --- | --- |
| Stores the whole profile in `localStorage` and photos in IndexedDB | rule: no profile data on the device | removed in the port; the demo already blocks it from outside |
| Simulated sign-up and login (any code works) | must never reach the app | keep the product's age gate and email code and their tests; restyle only |
| Global JavaScript (`window.Athlesite`) and global CSS | cannot be reviewed or typed; collides with Tailwind | TypeScript port; chrome scoped; looks in an iframe |
| Three save states | a draft has fifteen | the adapter's status; **Willy to design** the extra states |
| Loads fonts from Google at runtime | privacy and CSP | self-host before production (G10) |
| Preview iframe without a sandbox | a script in athlete-influenced markup | sandbox without same-origin (D-B) |
| The File menu, test-athlete picker, `?ex=` switches | prototype stand-ins for an account | not ported |
| One Film list entry holds a poster and focus point | not stored | kept in the Studio, listed as not stored |

Also noted, not a conflict: his `heroPhotoPositionY` default (0.3) differs from the stored 0 (decision D6), his
`committed` status is not storable yet (D7), and his example data has only single positions.

## 12. Housekeeping recorded here

- **Permission cleanup** is proposed in the chat report for the founders. It is **not** in this repository (it
  names local paths) and nothing was changed.
- **The invisible-character gap in the link rule** is recorded for a coordinated TypeScript and SQL security review
  in `docs/proposals/url-rule-invisible-characters.md`. **No validator behaviour was changed.**
