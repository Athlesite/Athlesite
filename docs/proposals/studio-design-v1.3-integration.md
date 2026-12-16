# Design-v1.3: what changed, and the path into U2 and U1

Status: **analysis and a plan. Nothing from v1.3 is adopted yet.** U1's renderer, its fidelity tests and the copied
site files are still design-v1.2 (`3a1784a`). Read 2026-12-15, from the tag `design-v1.3` (annotated object `dd0c09f`,
commit **`7408451`**, "design: design-v1.3, sharing, CFul's film-link rule, a calmer Calm"), through `git archive` into
a scratch folder. No worktree was moved or created, and the approved snapshot checkout (`athlesite-design-ref`) still
sits at `design-v1.2`. v1.3 supersedes v1.2; this file says exactly what adopting it means.

Sources: `design-reference/04-TECHNICAL-HANDOFF.md` sections 8 to 10, the 23-file diff `3a1784a..7408451`, and a
side-by-side run of both renderers on all 15 fictional athletes in all five looks.

## 1. What v1.3 changes

| Area | Change | Files (reference) |
| --- | --- | --- |
| Film links (section 10, CFul's rule) | The Studio uses the product's exact rule (`highlight-url.js`, a step-for-step copy of `src/lib/highlight-url.ts`, 0 differences on 60,027 addresses). A refused link shows a red message under the Link box once the athlete leaves it (`aria-invalid`, `aria-describedby`); the typed text is never changed; empty is allowed; on the page only accepted links are linked, and YouTube forms typed without `https` get it added. | `src/highlight-url.js` (new), `render.js` (`A.highlightHref`), `studio/fields.js`, `studio/editors.js`, `studio/studio.css` (`.field-error`, `.is-invalid`) |
| Calm motion | Calm now means: things fade in, nothing moves. Every animation inside the page (cover zooms, slides, Highlight's ticker) is replaced by one soft fade of the whole page; the opening keeps its own switch. | `site/base.css`, `studio/panel.js` (hint text) |
| Slow-phone navigation | The sticky nav's hero measurement is repeated once the entrance animations have really finished, so a slow phone no longer lets the big number pass under a see-through nav. | `site/site.js` |
| Sharing (section 8) | Link-preview meta tags (description, Open Graph, Twitter), the 1200x630 link image and 1080x1920 story image (`share.html`), a QR code (`qr.js`), the share kit in Publish, the coach sheet (printing any page prints one US Letter page), and "Updated December 2026" on the page and sheet. | `render.js` (`shareMeta`, `printSheet`, `updatedLabel`), `share.html`, `share.js`, `share.css`, `qr.js`, `studio/publish.js`, `site/base.css` (print styles, `.foot-updated`) |
| Visitor view | Passes `updated: Date.now()` so the date shows. | `studio/preview.js` |
| Proposal only (section 9) | Four private fields (stat source, schedule, coach reference, more academics) and playing film in a viewer. Not built; need founder decisions. | none |

## 2. How U2 differs from v1.3 today

Compared in Chrome on `jordan-bell`, desktop, next to the v1.3 reference (the reference served from a scratch copy).

Same: the top bar's segments and buttons, the panel's design card and section list (names, statuses, eye toggles, the
"Private" tags), the page in its inset stage with the 24 px margin, look cards, swatches, font cards, the bottom sheet
on narrow screens. (Two things were aligned during this check because they were also v1.2 behaviour: the stage margin
and "Private" tags, taken from `A.PRIVATE_SECTIONS`.)

Different, and not v1.3-specific (already listed in `studio-u2-shell.md`): brand image, File menu, Remix, Publish
(disabled), "Draft saved" (ours says "Mock-saved, nothing stored"), "Drag to reorder" (ours: arrow keys), the section
row title in quotes (`Story "About"`), crossfade and animations.

Different, because of v1.3 (what adopting it must add):

- the Link box has no refusal message and no `aria-invalid`;
- Calm's hint still reads the v1.2 sentence;
- the page the renderer builds lacks the link-preview meta tags, the (screen-hidden) coach sheet and the "Updated" line;
- the copied `base.css` and `site.js` are the v1.2 versions (no calmer Calm, no slow-phone fix, no print styles).

## 3. Minimal changes to adopt v1.3

None of these touch Supabase, add a public database field, add photo Storage or add a publishing route.

1. **Point the provenance scripts at v1.3.** `scripts/studio-lab/{port-from-snapshot,golden,static-manifest,scope-studio-css}.mjs`
   read a snapshot folder (`DESIGN_ROOT`) and write "design-v1.2 (3a1784a)" into headers and the golden file. Change
   the default source and the strings to `design-v1.3 (7408451)`. The approved snapshot checkout is the founders' to
   move; until then run with `DESIGN_ROOT` pointing at an extract of the tag.
2. **Port `highlight-url.js`** with the same converter (it is a pure function): one new generated file
   `ported/highlight-url.ts`, installed before `render` in the registry (`index.ts` and `sections.ts`).
3. **Regenerate** `ported/render.ts` (the converter reports exactly one changed file: `render.ts`; the 15 examples
   and the five looks are byte-identical), the golden hashes, the copied `base.css` and `site.js` (and their
   manifest), and the scoped `studio.css`.
4. **Studio, film links only:** the Link field of the Film editor shows `highlightUrlProblem(value)` under the box
   after the field loses focus (`aria-invalid`, `aria-describedby`, the `.field-error` class), clears when fixed, never
   edits the text; the row note uses `highlightHref`. Update the Calm hint sentence.
5. **Decide the save rule for a refused link** (handoff section 10): Willy suggests saving the rest of the draft with
   that row's `url` sent as `""` and keeping the typed text in the editor; the alternative holds the whole save and
   says "Not saved: fix the link". The adapter's `filmLinksForDraft` already sends `{label, url}` only. This is a U3
   decision (it is the first time a save and the editor disagree), and Willy designs the wording.

## 4. Effect on the U1 renderer and its fidelity tests

- **All 240 hashed outputs change** (75 looks, 15 saved designs, 75 public views, 75 with the preview options): every
  page now carries the meta tags and the hidden coach sheet. So `golden/reference-hashes.json` must be regenerated;
  the tests themselves (equality of the TypeScript port with the reference renderer) do not change, and are what
  proves the port again.
- **The screen look is unchanged for the default motion.** Checked on all 150 full and public renders (15 athletes x 5
  looks x 2 views): once the `<meta name="description">...twitter:card` group and the hidden `<aside class="print-sheet">`
  are removed, v1.3's output equals v1.2's character for character. The visible differences are Calm (CSS), the nav
  fix (JS) and, when `updated` is passed, the footer date.
- `render.test.ts` provenance checks and `static-manifest` (8 files; `base.css` and `site.js` change, the five look
  stylesheets and `showcase.css` do not) are regenerated the same way.
- **Preview document and policy:** the new markup adds no script. The coach sheet's photo is a relative `assets/img`
  path inside the existing image rule; its `style="object-position:..."` is covered by the existing inline-style
  allowance; the QR is inline SVG from `qr.js` and is not loaded in U2 (the sheet then uses its text-only variant).
  The pinned opening-script pattern and the prologue check should be rerun after regeneration; nothing here is expected
  to change them.
- **Privacy to keep in view:** the coach sheet writes private facts (weight, GPA, film links in full) into screen-hidden
  markup in the edit preview. The visitor view passes through `publicView`, which is what a published sheet must use.
- `constrain.ts` already uses the repository's own film-link rule, the same rule v1.3 copies, so a link v1.3 shows as
  refused is already emptied before it reaches the renderer.

## 5. Publishing dependencies (documented, not built, not part of mock saving)

| Needed for | Dependency | Owner / status |
| --- | --- | --- |
| Link preview tags on `/[slug]` | `generateMetadata` in the app, from public fields only | app change, not started |
| Link image and story image | A server route rendering PNG from the **published** copy (`opengraph-image` / `ImageResponse`) | not started |
| "Updated December 2026" | `published_at` in `get_published_profile_by_slug`: the one new public field v1.3 asks for | **founder and SQL decision**; not added |
| QR code | `qr.js` or an npm package in the browser; PNG download | not started |
| Coach sheet | Print styles in `base.css` (copied with v1.3); the sheet is built from the same public projection | ships with the copied CSS |
| Share kit in Publish | The routes above; always the published version, never the draft | needs Publish (U3 or later) |

None of these is simulated by the mock save, and U2 shows none of them.

## 6. Recommended next slice

**U3-0, adopt v1.3 into U1 and U2 (mechanical, no new behaviour except one error line):** steps 1 to 4 above, then the
full test suite, lint, typecheck, the production build and `check-production-build.mjs`. It keeps U2 local and mock only,
has a ready proof (the golden hashes against the v1.3 reference, and the 150-render equivalence above), and unblocks
every later slice. Step 5 and the share work wait for the founders.

## Adoption status (U3-0, branch `claude/studio-u3-0-design-v13`)

Design-v1.3 (`7408451`) is adopted. The converter, golden, CSS-scope and static-manifest
scripts now read `../athlesite-design-ref-v1.3/design-reference` (extracted with
`git archive`; the v1.2 checkout is untouched). All 240 renders match the v1.3 reference.

- Ported: `highlight-url.ts` (film-link rule and messages) and `qr.ts`; link-preview meta
  and the hidden coach sheet are in `render.ts`. Calm, print styles and the slow-phone nav fix
  are in the static `base.css` / `site.js`.
- Film links: one rule (the ported copy, proven equal to `src/lib/highlight-url.ts` over a
  15,000-address corpus). The editor shows the message under an invalid link after blur,
  clears it when fixed, never changes typed text, and accepts empty or unfinished rows.
- Mock save marks an invalid replacement as "not saved until fixed" without holding back
  other fields.

### Film-link saving policy for U3 (not implemented against Supabase)

Valid links may be saved. An invalid replacement stays visible locally, marked unsaved. A
valid saved URL is never overwritten by an empty string only because an edited replacement
is invalid. Unrelated valid fields save independently. An intentionally cleared link may
save as empty.

### Observation for Willy

The default footer is the only place that writes `.foot-updated`, and all five looks override
the footer, so "Updated Month Year" appears only on the hidden coach sheet.
