# Bringing design-v1.12 into the connected Studio

Tag `design-v1.12` (`7304ee1`), on top of [the v1.11 comparison](studio-v1.11-integration.md). The Studio is still a local
development lab. Publishing is not connected, and no SQL here is installed anywhere.

## This slice: what the athlete chooses is what is saved

| Requirement | Before | Now |
| --- | --- | --- |
| Motion | Lost on reload, reported as not stored | Saved: `full`, `calm` or `off` |
| Darken the photo behind the words (`layout.shade`) | No control in our Studio, and not stored | The approved control, and saved |
| Highlight's Sideline cover | Saved as an empty cover | Saved by its own name. An empty cover still means the look's default, which is Sideline |
| Section order | Any part of a list was accepted | `null`, or every section once. A shorter order already stored is completed on load, exactly as the page renderer does it |
| What hides a section | Preview: only `hidden`. Publishing SQL: also a section missing from the order, so Film could show in Preview and be lost by publishing | Only `hidden`, in both |
| Hidden Details | Height and weight could stay on the cover | Off every cover, card, coach sheet and public view. The athlete keeps both values in the editor |

Three places keep the same rules, and tests compare them:

- **Application:** `src/lib/design-settings.ts`.
- **Database:** `db/m1/07_design_settings.sql`, a new forward-only file. `01` is frozen and `04` belongs to PR #54, so neither
  is edited. It replaces three functions and adds no table, policy or right. **Never independently reviewed.**
- **Renderer:** the ported code is generated from the pinned snapshot and is not edited by hand. It is now pinned at
  `design-v1.12`, which does the hidden-Details rule itself.

Values stored before this keep working: without `motion` or `shade` they mean the defaults. A short order stored before this is
refused by `begin_publication` until the design is next saved, so it can never publish something Preview did not show. No
hosted project has any draft, so no such value exists today.

## Joining this with PR #54

- **The rule that hidden Details blanks height and weight on the live row is in PR #54's `04`, not in this branch's older
  copy.** This branch must not be used for publishing without it. `07` was tried over PR #54's files at `2bd7a09` and the rule held.
- PR #54's publishing suite has five cases that save a short section order. With `07` they are refused instead. Those cases
  must change when the two are joined; everything else in that suite and in the drafts suite passed.

## Conflict to settle before the published page is built (M3)

The anonymous public read returns 18 columns, and `design_settings` is not one of them. That is a deliberate boundary and is
unchanged here. So the chosen look, colours, cover, section order, motion and shade are saved, reviewed and copied to the live
row, but **a visitor's page cannot read them.** M3 needs a founder decision: add the design (and nothing else) to the public
read through a reviewed migration, or have the server read it separately. Hidden content is already removed from the live row
when it is published, so the public read never relies on `hidden`. Any other Details field M3 makes public must be hidden
with Details too.

## Slice 3: the top bar and the page renderer

The port is re-pinned from `design-v1.10` to `design-v1.12` (the reference folder is now
`../athlesite-design-ref-v1.12`).

- **Top bar:** white, the approved full-color mark (`public/brand/`), the athlete's name and the save status on the left,
  Edit / Preview and the two sizes in the middle, Play opening only in Preview. The middle does not move when the status
  changes. On phones the middle and the name step aside. The app's additions are in `shell/bar.css`; the generated
  `studio.css` is unchanged. The prototype's file menu was not ported.
- **Jersey number:** never drawn for a sport without one, and its field and review entry are hidden there.
- **Highlight:** a cover that is not one of its own draws Sideline.
- **Long names and titles:** the approved stacking and shrinking.
- **Hidden Details:** off every page, card and public view, now by the ported code.

Found while checking, and not changed:

- **The connected draft has no jersey number field.** The Studio reports it as not saved, and it is gone after a reload.
  Keeping it needs a founder decision and a reviewed migration.
- **Editorial's footer does not wrap a very long name**, so a 390px page scrolls sideways (by 91px for the name tried).
  The hero name fits. It comes from the approved files, so the fix belongs in the design reference.

## Slice 4: editor interactions

- **Cover panel:** only the look's own covers; an empty or foreign choice shows the first as chosen, without rewriting the
  saved value. "Mirror: swap the sides" is off where a cover has no sides, and says when it will not apply.
- **Undo and Redo:** the page goes to what came back and outlines it (still, not fading, with reduced or calm motion). On a
  phone's tool screens, or when it is not on the page, a short note names it. History is dropped on reload, and no step
  brings back an older link name.
- **Phone dock:** the page's frame now reports that it was touched, so scrolling it tucks the dock at any time, and a tap
  no longer pins the dock open. Keyboard focus still does.
- **Editorial's footer:** `APP_FIXES_CSS` in `preview-document.ts` lets the name wrap. **A published page will need the same
  rule**, and Willy may want it in the reference.

Not held, in the approved files and unchanged: a single unbroken name part of about 40 letters still runs past a phone's
width, mainly in the large cover name (seen in Editorial and Portrait at 360 and 390px).

## For a later, separately reviewed slice: storing the jersey number

Today the connected draft has no field for it: the Studio says it is not saved, and it is gone after a reload. Storing it
takes all of these together:

| Where | Change |
| --- | --- |
| New forward-only SQL file after `db/m1/07` | `jersey_number text not null default ''` on the draft and live tables, length checked. `01` is frozen and `04` is PR #54's |
| Validation in that file | Add `jersey_number` to the draft field list and the type and length rules (replacing the functions, as `07` does) |
| Draft save and publishing functions | Write the column on save; copy it on publish |
| `src/lib/draft-fields.ts` | `DraftFields.jersey_number`, its rule and its limit. The Studio field allows 3 characters; the founders decide the stored limit and whether only digits are allowed |
| `db/m1/draft-fields.cases.mjs` | The shared application and database cases |
| `src/lib/studio-draft-mapping.ts` | `["jerseyNumber", "jersey_number"]` |
| Local lab backend and its tests | The same column |

Decisions to take first: whether a published page shows it (today the public read does not return it, and covers and the
review treat it as private), and that a sport without numbers keeps the stored value but never shows it.

## To verify when design-v1.13 is integrated

The official reference is now `design-v1.13` (24 December 2026): bug fixes, no new saved fields or settings. **It is not ported here.** Check three things in
our own code then:

1. A photo that is still uploading stays with the page and place it was chosen for, if the athlete switches pages meanwhile.
2. Text is cleaned of broken emoji (half a surrogate pair) and stray spaces, for example before a comma, before it is saved or published. Real Unicode must
   survive: joined emoji, combining marks, right-to-left names.
3. After a phone reloads the page while an email code is awaited, the athlete is back at the code step. Nothing that proves who they are may be
   stored before sign-in: no code, no token, and the address only if that is decided on purpose.

## Next slices, in order

1. Connect the review to publishing, after the M1 release gates pass; then the going-live and share screens. After the first
   publish the link is text, not a field, also while unpublished: "You can't change your link after you publish."
2. Setup and the new sign-in screen, on the existing email-code sign-in. The prototype's `DEMO` sign-in and sample code must
   never reach the product.
3. Homepage examples.
4. Still open: how long replaced and removed photos are kept.
