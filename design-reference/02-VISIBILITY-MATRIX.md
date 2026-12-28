# 02 · Field visibility matrix

Every field the Studio collects, and who can see it. CFul asked for it with five columns: adult,
minor, owner preview, guardian review, public.

**Status, updated 2026-12-28 (`design-v1.15`):** both founders agreed on the direction for the 18+ pilot: **what an athlete adds is
public, and hiding a section hides everything typed in it, everywhere.** This replaces the 2026-11-10 principle (only today's
fields). It is a direction, not a finished contract: the server read, the publish step and the review of the fields that become
public for the first time are still to do. **Until then the product keeps showing today's 18 columns.** The lab's list is
`studio-v1/src/public-view.js`. Facts marked "on `main`" were
checked in code at `ef04553`. Everything else follows CFul's porting responses (2026-11-10) or is
marked as needing a decision.

## How to read it

- **Public today:** returned by `get_published_profile_by_slug` (the 18-column contract on `main`).
- **Stored, private:** a column exists on `main`; the owner sees it, the public never does.
- **New, not stored:** only exists in the Studio. In the product it stays private until the field has an
  approved column, projection and review (CFul: "new data categories default private").
- **Agreed:** public for adults under the 2026-12-28 direction, once that work is done.
- **Owner preview:** what the signed-in athlete sees while editing. It's always private.
- **Guardian review** (minors, later): the guardian approves exactly what the minor's public page
  would show, nothing more and nothing less.
- **Public:** what an anonymous visitor or an unrelated signed-in athlete can read.

Two columns are the same for every row, so they aren't repeated in the table:
- **Owner preview** shows everything the athlete entered.
- **Guardian review** shows exactly the minor public value.

## The matrix

| Studio field | On `main` | Adult public | Minor public (when minors open) |
| --- | --- | --- | --- |
| **Identity** | | | |
| `firstName`, `lastName` | Public today | First + last name | **First name + last initial** by default; full name only by athlete *and* guardian choice |
| `slug` (link name) | Public today | Existing rules, chosen near Publish | Athlete-chosen handle; **no real-name default** |
| `sport`, `position` | Public today | Yes | Yes (reduced projection) |
| `classYear` | Public today | Yes | Optional; shown in guardian review |
| `level` (high school / college / pro / club & amateur), `academicYear`, `league` (pros) | New, not stored | **Agreed** | Private |
| `jerseyNumber` | New, not stored | **Agreed** | Private (decide) |
| `tagline` | New, not stored | **Agreed** | Decide (bio rules apply) |
| `schoolOrTeam` | Stored, private | **Agreed** | Private |
| `city` | Public today | Yes | **Omitted** |
| `state` | Public today | Yes | Optional |
| `heightIn`, `weightLb` | Public today | Yes | **Private by default**; public only by deliberate choice |
| `bio` | Public today | Yes | Yes, with guidance: no address, phone, personal email, schedule or locations |
| **Photo** | | | |
| `heroPhotoUrl` → `hero_photo_path` | Public today (hero only) | Yes, via the server pipeline | Optional; in guardian review |
| `heroPhotoPositionX/Y`, `heroPhotoZoom` | Public today | Yes (**default Y differs: 0 vs Studio 0.3**) | Same |
| `heroPhotoAlt` | New, not stored | **Agreed**, with the photo | Reviewed with the photo |
| **Film** | | | |
| `highlightLinks` | Public today | Yes (validated HTTPS video links) | Approved HTTPS destinations only |
| Video posters (thumbnails) | New, not stored | **Deferred** (Storage review) | Deferred |
| **Recruiting** | | | |
| `recruitingStatus` | Stored, private | **Agreed** | Private |
| `recruitingContact` | Stored, private | **Never.** A message button later, see note A | Private |
| `recruitingNotes` | Stored, private | **Never** (it often says how to reach them) | Private |
| `profileLinks` (On3, 247, Rivals…) | New, not stored | **Agreed** (the link only) | Private |
| `committedTo`, `transferPortal`, `draftEligible`, `redshirt`, `eligibility`, `division`, `conference` | New, not stored | **Agreed**, only what applies to their level | Private |
| **Social** | | | |
| `social.*` (Instagram, X, TikTok, YouTube, Hudl, website) | Stored, private | **Agreed**. See note B | Restricted list, needs review |
| **NIL** | | | |
| `nilOpen`, `nilInterests` | Stored, private | **Agreed**, only while open to NIL | Private |
| `nilOffers`, `nilAudience`, `nilPartners` | New, not stored | **Agreed**, only while open to NIL | Private |
| `nilContact`, `nilContactRole` | Stored, private / new | **Never.** A message button later | Private |
| **Academics** | | | |
| `gpa`, `intendedMajor` | New, not stored | **Agreed** | Private |
| **Page content** | | | |
| `stats` | New, not stored | **Agreed** | Private |
| `milestones` | New, not stored | **Agreed** | Private |
| `results`, `resultsTitle`, `resultColumns` | New, not stored | **Agreed** | Private |
| `sportDetails` (bats/throws, dominant foot…) | New, not stored | **Agreed** | Private |
| `custom` (own section) | New, not stored | **Agreed** (bio rules) | Private |
| `gallery` | New, not stored | **Deferred** (Storage + projection review) | Deferred |
| **Design** | | | |
| `design.*` (look, palette, accent, fonts, cover, layouts, order, hidden, mark, intro) | New, not stored | Proposed: allow-listed public presentation config | Same; decide which changes need guardian re-approval |

## What a published page can show today

With only today's 18 public fields, a page shows:
- the name, sport and position, class year, city and state, height and weight;
- the bio, the hero photo (with its crop), and highlight video links;
- the design, once a design field is approved.

Since `design-v1.15` the reference's **"As published"** view renders each example under the agreed list above, which is
more than the product returns today.

## Notes for the founders

**A. Contact. Decided (2026-11-10): hidden at launch,** and later a built-in "Contact Athlete" relay that
routes inquiries to the athlete or an approved guardian without revealing their details. Background:
every Studio look has a **Contact** button: in the nav, the About card, and now the
footer. It uses `recruitingContact`, which is private today. Under today's contract, published pages
would have **no contact at all**, and a coach couldn't reach the athlete. This is probably the most
important field to decide first. One option is a contact-only public field (a relay form or a
masked email) instead of the raw address.

**B. Social links.** These are stored on `main` but not public. The Studio shows them in the footer and
"Find me on". They're low-risk for adults, but they are personal accounts. **Agreed for adults (2026-12-28);** hiding Details hides them.

**C. Jersey number and stats. Agreed for adults (2026-12-28).** Highlight and Cinematic lead with the number. Prospect and the cards
lead with stats. Without them, those covers fall back to their no-number / no-stats layouts, which
already exist and are tested. They still look finished, just less specific.
