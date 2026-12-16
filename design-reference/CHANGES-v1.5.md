# design-v1.5: what changed (for CFul)

Phase 2 of Astra's audit: each look sharpened for coaches, plus homepage clarity. Same format as
`CHANGES-v1.4.md`: what changed, why, and **whether it touches your side**. Design-only: no schema, RLS,
Storage, auth or env changes, and no new saved settings or fields.

**In short for the backend:** nothing new is needed. Everything here uses the 18 public fields you already
serve. The one item to keep in mind: if stats go public at launch, the homepage copy about what's public (example
pop-up, FAQ 01 and 05) changes back.

## Athlete pages

- **Cinematic's cover row is complete at launch (T09).** With stats private, the row showed one orphaned "Height".
  It now fills from public facts after any featured stats: height, weight (lb), hometown. On phones, three sit
  in one row. **Your side: none** (public fields only).
- **Editorial's cover at launch (T12).** The photo caption only repeated the athlete's name when there was no
  school to credit, so it now appears only with a school or team, which at launch is private. With no tagline, the
  hometown line sits closer to the name. I didn't lift a sentence from the bio into the empty standfirst, as
  Astra suggested: that would rewrite the athlete's own words. **Your side: none.**
- **Prospect says each fact once (T13).** Its Profile table repeated the six facts already on the cover. The table
  now keeps only facts the cover doesn't show (eligibility, conference, sport details, major…). When nothing new is
  left, as at launch, the section and its menu link drop away. The hometown moved from a chip (which looked
  tappable) into the plain text line under the name. **Your side: none.**
- **No fake video stills (T14).** A video with no poster used the cover photo as its thumbnail. At launch
  (posters are private) every clip looked like the same portrait, mistakable for a frame of the video. It's now a
  title card naming where it plays ("Hudl", "YouTube") in each look's own type: Cinematic and Highlight in their
  display faces, Editorial in italic serif, Portrait in its quiet serif. **Your side: none.**
- **Small text over bright photos (T15).** Small cover lines (kicker, meta, tagline) in Cinematic and Highlight,
  and the Magazine cover's lines in Editorial, get a soft halo in the page color, so they read over a white towel
  or bright sky, with "Darken the photo" on or off. No boxes. **Your side: none.**
- **Tap targets (T16).** Every nav button's tap area is at least 44px tall, including Portrait's text-style "Watch
  film". The opening's "Skip" is 44px. In the Studio's phone bar, Edit / Visitor and Undo / Redo have 44px-tall
  tap areas; Undo and Redo stay 30px wide (above the 24px minimum) because the bar has no room. **Your side:
  none.**

## Homepage

- **The hero's small lines read over the towel on phones (T15).** A soft dark halo on the small lines, and a
  deeper fade at the bottom of the photo on phones. **Your side: none.**
- **Examples don't promise launch features (T01).** In the example pop-up, the line naming a feature that isn't
  public at launch (results table, NIL or partnerships section, own section, cinema reel, recruiting details) is
  tagged "Coming soon". A new line says what published pages show at launch: name, sport, class, hometown,
  height and weight, bio, cover photo, film links. The examples stay rich (they show where the product is
  going), but nothing implies stats or contact publish today. **Your side: note.** If stats go public at launch,
  this copy changes.
- **The claim field doesn't imply a reservation (T22).** Under it: "You'll confirm your link when you publish." A
  taken name's suggestion ("Use jordanbell-2") is a button that fills it in. **Your side: none.**
- **The "how it works" walkthrough shows the current product (T21).** It was re-shot from the real Studio. The
  share step now includes the share kit (QR code, story image, coach sheet), and the page a coach opens is the
  public version. It used to show the full private example, including his jersey number. **Your side: none.**

## Examples

- **Rhys's stats say their scope (P08).** "Best finish 2nd" next to "Contest wins 2" read as a contradiction. The
  tiles now say "Podiums, 2025–26", "Best Grand Prix" and "Wins in 2025", matching his results. **Your side: none**
  (fictional example).

## Still to come (not in v1.5)

Astra is exploring three pieces in parallel. They'll arrive in a later version, after Willy picks:
- **Highlight's monogram:** the big initials never covering the athlete's face (T10).
- **"One athlete, five looks":** a homepage section showing the same athlete in all five looks (P02).
- **Example copy:** the fictional athletes' bios and taglines rewritten to sound specific (P04).

Phase 3 (bigger decisions for both founders) comes after: the editor's private-vs-public layout (T05), a "next
step" hint (T20), the look picker showing your own photo (P03), the share-card redesign (P06), each look's own film
layout, homepage pacing (P07) and headline (P01).
