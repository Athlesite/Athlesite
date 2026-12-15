# design-v1.2 integration readiness

Status: **proposal for the two founders.** Authorizes no migration, RLS, Storage, auth or
deployment change. Written 2026-12-15 from the approved tag `design-v1.2` (`3a1784a`),
`design-reference/04-TECHNICAL-HANDOFF.md` §6–7 and `studio-v1/DECISIONS-SESSION-10.md`, read against
`main` @ `cf2ad48`.

## 1. Contract: what is missing

The design adds two presentation-only settings. Our code has neither.

| Setting | Design | Our contract today |
| --- | --- | --- |
| `design.layout.shade` | boolean, default `true` | absent; `LAYOUT_KEYS` refuses it |
| `design.motion` | `"full" \| "calm" \| "off"`, default `"full"` | absent; `TOP_LEVEL_KEYS` refuses it |

Every v1.2 Studio save carries both, so **every save would be refused** until they are added.

**Minimal backward-compatible change** (each point is small and testable):

1. `src/lib/design-settings.ts`: add `shade` to `DesignLayout` and `motion` to `DesignSettings`; add both
   to the key lists; **accept them absent** (an older row or client has neither); type-check when present
   (`not-a-boolean`, `unknown-motion`); `normalizeDesignSettings` fills `shade: true`, `motion: "full"`;
   `serializeDesignSettings` and the defaults write them. Older pages come out unchanged.
2. **`db/m1/01_draft_field_validation.sql` also lists the keys exactly and requires all of them**
   (`unknown-key`, `incomplete`). Handoff §7 names only `design-settings.ts`. The SQL needs the same two
   keys, **optional** in the database check, or an old draft would be refused as incomplete. The M1 SQL
   is not applied anywhere, so this is the cheap moment to change it.
3. `src/lib/draft-fields.ts` builds its design rules from the same shape; its tests need the new keys.
4. Not checked yet: `design-settings-persistence.ts` and the live column, which also read these keys.

Neither change is a security boundary: both are allow-listed presentation values. Changing the SQL
validator is reviewable source in `db/m1/`, not a deployment.

## 2. The design's editing workflows against what we have

| Design workflow | What we already have | Gap |
| --- | --- | --- |
| Autosave after each change (400 ms), save on tab close | Autosave controller (1.5 s pause, 10 s max), `flush`, tab-hide save, unload warning (PRs #50, #51) | Same shape. Studio's `commit()` is the plug-in point. |
| "Draft saved / Saving… / Couldn't save" | Phases: saved, unsaved, saving, invalid, uncertain, conflict, blocked | The design has 3 states. Conflict, uncertain, signed-out, not-invited and refused-field need wording and screens. |
| Undo / redo | none needed | Undo replaces the whole profile; the real save must send the difference as edits. |
| Load the page | `fetchDraft` and the hook | Studio loads from the browser today. |
| First-run setup creates the page | Draft creation, built but **not yet reviewed** | Do not depend on it yet. |
| Publish / Publish changes / Unpublish | none | Needs the draft/published split (handoff §3.2). **Autosave must not ship before it.** |
| Photos | none | Studio uses IndexedDB; real upload is separate work and required before the pilot. |
| Fields beyond the product model | Private-draft storage covers the 31 draft fields only | See §4. |

## 3. Where a mock adapter fits

The Studio funnels every change through `store.commit()` → `scheduleSave()` → `writeNow()`, and its status
line listens to `store.onSaveState`. A stand-in for the real draft save therefore replaces `writeNow` and
reports through `onSaveState`, with no change to the screens. The local demo (`npm run demo:design`) does
exactly that from outside, without editing the snapshot: see `scripts/design-demo/`.

## 4. Fields and values that differ

- **Stored nowhere in our model** (the demo lists these live): jersey number, tagline, stats, results,
  milestones, academics, sport details, own section, social/recruiting links, NIL details, level, division,
  league, gallery and more. Handoff §3.5: bounded JSON, private at launch.
- **`heroPhotoPositionY` default:** 0.3 in the design, 0 in our model. Existing crops would shift.
- **Recruiting status `committed`:** the design adds it; the product allows only `open`, `not_open`, `undecided`.
- **Photo reference:** the Studio keeps a photo URL; the product keeps an owned Storage path.
- **Position line:** up to three positions, 50 characters, in the existing `position` field. Fine
  (our limit is 500).

## 5. Concerns

| Area | Concern |
| --- | --- |
| Privacy | Studio fields beyond the 18 public ones must stay private (decided). Its `localStorage` / IndexedDB use must go entirely (rule from PR #26); before sign-in, state stays in memory only. |
| Authentication | The Studio's sign-up and log-in are **simulated: any code works**. They must never reach the real app; the age gate and email code on `main` stay. |
| Data loss | The Studio saves on `pagehide`; a real network save cannot be relied on to finish. The hook already warns and flushes; the screens must use it. Loading a page clears undo history. Switching account must hide and keep, not clear, edits. |
| Licensing | The Reel and Folio motion is adapted from **motionin; its licence is unconfirmed** and blocks shipping those. Example photos are Pexels (credited). The five looks load **Google Fonts at runtime**; self-host (all SIL OFL) before launch, which also avoids sending visitors' addresses to Google. |
| Publishing | One row plus `is_published` means each save goes live. Autosave on a live page would publish every keystroke. The draft/published split comes first. |

## 6. Decisions needed from the founders

1. Approve adding `layout.shade` and `motion` to the TS contract and, as **optional**, to the M1 SQL check.
2. `heroPhotoPositionY` default: keep 0 (existing crops stay) or move to 0.3 (design) with a migration.
3. Allow `committed` as a recruiting status, or drop it from the design.
4. Stats public for adults at launch (handoff §7; the biggest improvement for a coach's first look).
5. Confirm the motionin licence, or replace the Reel and Folio motion.
