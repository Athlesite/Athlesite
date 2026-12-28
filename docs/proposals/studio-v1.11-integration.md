# Bringing design-v1.11 into the connected Studio

**Continued in [`studio-v1.12-integration.md`](studio-v1.12-integration.md)**, which closes the allow-list section below and has the current list of next slices.

Compared on 2026-12-22: tag `design-v1.11` (`33c667d`) against the connected Studio at `5f80af2`, not against `main`.
The Studio is still a local development lab. Publishing is not connected.

## First slice (this branch): draft and review integrity

| Requirement | Before | Now |
| --- | --- | --- |
| Publish only what was reviewed | The review kept a copy of the page, but no revision, and did not notice a change | A review is tied to one draft load, one page and the stored revision that held it (`shell/review-binding.ts`). A change withdraws its facts and asks for a new check. Sign-out or another account drops it. Publishing stays off |
| Never delete a photo because it was replaced or removed | **Broken:** the file was deleted as soon as the draft saved, so Undo named a missing photo | Only an upload that no draft ever named is deleted. Everything else stays in the athlete's private folder |
| Link outside Undo/Redo | Nothing in the Studio edits the link today, but Undo restored the whole page, link included | Undo and Redo always keep the current link |
| An example never costs the draft | Held: examples exist only in the unconnected Studio | Held, with a regression test |

**For whoever connects publishing:** send `begin_publication` the revision from `publishTarget()`. Never read the latest one
when the button is pressed. The live revision and the photo's SHA-256 must be captured at the same moment as the draft
revision; this slice does not capture them, because the Studio does not read the live page yet. A change made in another tab
is seen here only when this tab next saves or loads, so the database's comparison is the real check.

**Open founder decision:** replaced and removed photos are now kept with no end date. A server-side retention rule (how
long, and what counts as still in use) needs a decision before many athletes use this. Account deletion must clear them too:
the current deletion tool does not remove draft photos, and already refuses to run on a project that has the draft tables.

## What else v1.11 changes

| Item | State |
| --- | --- |
| Five looks, Highlight's Sideline cover, shade, motion, phone dock, plain wording for save and conflict states | Already in (v1.10 or earlier) |
| Top bar: controls exist, but in the older arrangement with a text brand; Play opening always shown | Partial |
| Long names: `fitNames` is the v1.10 version; `fitTitles` and two-line names missing | Partial |
| Jersey number hidden in sports without one (`cleanData`) | Missing. The number is private, so it shows only in the athlete's own editing view |
| Highlight falls back to Sideline for an unknown cover id | Missing. The Studio clears the cover when the look changes, so only odd stored data could reach it |
| Undo and Redo show what came back; phone note | Missing |
| Phones: the dock tucks away again after the cover is tapped | Missing. `dock-hooks.ts` still holds it open for any focus, not keyboard focus only |
| Going-live motion, share screen | Missing. Waits for publishing |
| Setup and login with the new bar; `aria-pressed` choices | Missing. The lab's form uses ordinary fields |
| Homepage: examples in five looks, Start with a look, card opening | Missing. The product homepage is a different, older page |

Prototype only, not to be copied: the File menu, test-athlete picker, URL switches, `localStorage`/IndexedDB storage, the
five-second save retry, simulated sign-in, and publishing in memory.

## Saved-design allow-list: not aligned with v1.10

| Value | Studio | App check (`design-settings.ts`) | SQL (`db/m1/01`) |
| --- | --- | --- | --- |
| `layout.shade` | Offered | Refused | Refused |
| `motion` | Offered | Refused | Refused |
| Highlight cover `sideline` | Offered | Refused by name; stored as `""` | Refused by name; `""` accepted |

The app and SQL agree with each other, and both are behind the Studio. Shade and motion are left out of the save and reported
as not stored, so nothing is lost silently, but they do not survive a reload. Also, `resolvedCover()` still reads an empty
Highlight cover as Big number, where the Studio shows Sideline; only tests call it today. `db/m1/01` is frozen, so the
fix is one later forward-only SQL file plus the matching app change, together.

## Next slices, in order

1. Allow-list alignment (app and a new SQL file together; needs the M1 review process).
2. Top bar, desktop and phone, with the coloured logo.
3. Renderer corrections: jersey number, cover fallback, long names and titles.
4. Undo and Redo show what came back, and the dock fix.
5. Connect the review to publishing, after the M1 release gates pass; then the going-live and share screens.
6. Setup and sign-in screens.
7. Homepage examples.
