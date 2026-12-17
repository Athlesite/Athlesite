# design-v1.6: what changed (for CFul)

Astra's three creative explorations (from its v1.4 review), reviewed by Claude and approved by Willy. Same format
as before: what changed, why, and **whether it touches your side**. Design-only: no schema, RLS, Storage, auth or
env changes. All 36 design test groups pass.

**In short for the backend: one contract change, approved by CFul on 2026-12-16.** Highlight has a new default
cover, `sideline`, and Big number keeps its id: `covers: ["sideline", "number", "block", "center"]`. Saved pages
with `cover: ""` now show Sideline. Nothing else touches your side.

## Examples

- **The 15 fictional athletes sound like real people (P04).** 60 edits: 15 bios, 15 taglines, 24 film titles, and
  3 own sections (title and body). Each bio is specific to the athlete and in their sport's language, not
  motivational filler. Every fact traces back to the athlete's existing data (nothing invented). No school, team,
  league or number in any public bio. Lengths are similar. **Your side: none** (fictional examples only).

## Athlete pages

- **Highlight's new default cover, "Sideline" (T10).** The initials stand in their own strip beside the photo, tall
  and condensed, with the name on a bar below. They can never cover the athlete's face, however the photo is
  cropped. The strip takes the side away from the photo's focus point (left of 42% → strip right, right of 58% →
  strip left, in between by height), and Mirror flips it. Initials only (the jersey number is private). No
  photo: the initials fill the cover. Works in every palette and font pairing; cards and share images use it too.
  - **"Big number" stays as an option,** with a phone fix: it now follows the focus point on phones too (it was
    always on the right, over a face on the right).
  - **Your side: approved (2026-12-16).** Add `sideline` first in `LOOK_OPTIONS.highlight.covers`:
    `["sideline", "number", "block", "center"]`. The first entry is the default, so saved pages with `cover: ""`
    now show Sideline instead of Big number; saved `number`, `block` and `center` stay as they are. Your Claude
    checks the empty-cover fallback and older saved selections when you integrate.

## Homepage

- **"One athlete. Five looks." (P02).** A new section before the examples gallery: Jordan's public page in all
  five looks, as the real cover cards. All five sit side by side on desktop; phones swipe one at a time (native
  scroll snap) with arrows and keyboard support. The selected look updates a short note, "See the full page"
  (opens his public page in that look) and "Start with [look]" (opens the Studio with that look preselected).
  There's no athlete picker (Willy's call): the 15-athlete gallery follows right after, under its own heading
  ("Every sport, its own page", replacing "No two pages look alike", which overpromised). **Your side: none.**
