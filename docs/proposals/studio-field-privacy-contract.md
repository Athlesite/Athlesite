# Studio field and privacy contract

Status: **proposal for the two founders. Analysis only.** It changes no SQL, no application code, no policy and no
visibility. It authorizes no migration, RLS, Storage, auth or deployment change. **Nothing in it has had an
independent (Codex) review.** Written 2026-12-15, from `main` + the M1 draft work (`db/m1/`), Willy's approved
`design-v1.2` (`3a1784a`), and the local branches `claude/studio-draft-adapter` and `claude/design-v12-contract`.

## 0. Read this first

**Correction to earlier work.** The demo, its notes and my earlier messages said the example athletes'
highlight links were refused because they had "no web address". **That is wrong.** All 24 example links have an
empty address, and a draft **accepts** an empty address (an empty slot is valid). The one example that is refused
(Jordan Bell, the one used in the demo) is refused because its link carries extra keys, `poster` and the focus
point `x`/`y`, and a draft accepts a link of exactly `{label, url}`. Details in §6. **Fixed since** on branch
`claude/studio-adapter-compat`: the adapter sends links as `{label, url}`, the demo's misleading note and its
workaround are gone, and `committed` is held and reported (§10).

**How the evidence was gathered.** Studio side: the approved snapshot read directly (`src/profile.js`,
`src/studio/editors.js`, `src/sports.js`, `src/render.js`, `src/public-view.js`, `02-VISIBILITY-MATRIX.md`),
plus the 15 example athletes (fictional). Draft side: `src/lib/draft-fields.ts`, `db/m1/`, `highlight-url.ts`.
Public side: `get_published_profile_by_slug` in `supabase/migrations/20260928000001`. The "used by looks" column is
a **static text search** of the look and renderer files, not a behavioural test; treat it as a strong hint.
No real athlete data was used.

**Numbers.**

| | |
| --- | --- |
| Fields in the Studio profile (`data`) | 52, plus `design` |
| Draft fields accepted today | 31 (28 profile fields, 2 photo paths, `design_settings`) |
| Mapped one to one | 23 |
| Studio-only fields (no draft field) | **29** (listed in §1) |
| Public fields (anonymous read) | 18 columns: 16 athlete fields, the owner id and the published flag |

## 1. Field inventory

Legend. **Where:** S = first-run setup, E = an editor screen (all editor fields stay editable afterwards).
**Status:** *Supported* = a draft field takes it as typed; *Partial* = mapped with a difference; *Unsupported* =
no draft field. **Looks:** which published looks read it (static search; "shared" = the common renderer, so every
look). **Today:** visibility today (§3 explains each class).

Limits are **the Studio's own input limits**; "draft" limits are what the draft contract enforces. A Studio limit
tighter than the draft's is a UI choice and must not be copied into the database.

### 1.1 Identity and athlete details

| Studio field | Label | Type and Studio limits | Where | Draft field and rule | Status | Looks | Today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `slug` | Link name (Publish) | `[a-z][a-z0-9-]`, 3 to 30, reserved list | Publish | `slug`: same rule, no `--`, reserved list | Supported | shared (address) | Public |
| `firstName` | First name | text, 40 | S, E | `first_name`, text 500 | Supported | shared | Public |
| `lastName` | Last name | text, 40 | S, E | `last_name`, text 500 | Supported | shared | Public (minor: initial only) |
| `sport` | Sport | **a catalog id** (19, e.g. `football`, `other`) | S, E | `sport`, text 500 | **Partial**: see below | shared | Public |
| `position` | Position | text, 50; up to 3, joined by `,` or `&` | S, E | `position`, text 500 | Supported | 4 looks, cards | Public |
| `classYear` | Class of | one of 7 years (high school) | S, E | `class_year`, text 500 | Supported | shared | Public |
| `jerseyNumber` | Number | digits, 3 | S, E | none | Unsupported | 4 looks, cards | Private, **decide** |
| `tagline` | Headline | text, 90 | E | none | Unsupported | 4 looks, cards | Private, **decide** |
| `level` | Level | `hs` `college` `pro` `amateur` | S, E | none | Unsupported | Prospect, shared | Private |
| `league` | League (pros) | text, 50 | E | none | Unsupported | Prospect | Private |
| `academicYear` | Year (college) | Freshman to Graduate | S, E | none | Unsupported | shared | Private |
| `redshirt` | Redshirt | boolean | E | none | Unsupported | shared | Private |
| `eligibility` | Eligibility left | `1 year` to `5 years` | E | none | Unsupported | shared | Private |
| `division` | Division | 7 options (NCAA I, II, III, NAIA, NJCAA, U SPORTS, Club) | E | none | Unsupported | Prospect | Private |
| `conference` | Conference | text, 40 | E | none | Unsupported | shared | Private |
| `schoolOrTeam` | School or team | text, 60 | E | `school_or_team`, text 500 | Supported | 4 looks, cards | **Private** (stored, not in the 18) |
| `city` | Hometown | text, 40 | E | `city`, text 500 | Supported | shared | Public (minor: omitted) |
| `state` | State | text, 20 | E | `state`, text 500 | Supported | shared | Public |
| `heightIn` | Height | integer inches, from feet and inch selects | E | `height_in`, 12 to 108 | Supported | Cinematic, Prospect, cards | Public (minor: private) |
| `weightLb` | Weight (lb) | integer, 3 digits | E | `weight_lb`, 20 to 800 | Supported | Prospect, cards | Public (minor: private) |
| `bio` | About you | text, 2000 | E | `bio`, 5000 | Supported | 3 looks | Public |

**`sport` is only partly mapped.** The Studio stores a **catalog id** (all 15 examples do) and looks its label up;
the product's live profiles hold **free text** and the public page shows it as typed. A draft takes either, so
nothing is refused, but the two meanings collide: a stored `football` would be shown as "football" by today's
page. This needs a decision (§12, D5) before athletes are invited.

### 1.2 Photo

| Studio field | Label | Type and Studio limits | Where | Draft field and rule | Status | Looks | Today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `heroPhotoUrl` | Cover photo | a device reference (`idb:…`) or a built-in path | S, E | `hero_photo_path`: an owned Storage path, never a URL | **Unsupported** (needs the upload pipeline) | shared | Public (as a path) |
| `heroPhotoPositionX` | focus, across | number 0 to 1 | E | `hero_photo_position_x`, 0 to 1 | Supported | Highlight, cards | Public |
| `heroPhotoPositionY` | focus, down | number 0 to 1 (**Studio default 0.3**) | E | `hero_photo_position_y`, 0 to 1 (**stored default 0**) | Supported | shared | Public |
| `heroPhotoZoom` | zoom | number 1 to 1.8 | E | `hero_photo_zoom`, 1 to 1.8 | Supported | shared | Public |
| `heroPhotoAlt` | Describe the photo | text, 140 | E | none | Unsupported | shared | Proposed public with the photo |
| `gallery` | Photos | up to 24 `{src, alt 140, caption 60, x, y}` | E | none | Unsupported, **deferred** | all five, cards | Deferred (Storage review) |

### 1.3 Film, recruiting and links

| Studio field | Label | Type and Studio limits | Where | Draft field and rule | Status | Looks | Today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `highlightLinks` | Your videos | up to 8 `{label 60, url, poster?, x?, y?}` | E | `highlight_links`: a list of exactly `{label, url}`, 16 KB, URL rule §6 | **Partial** (poster, x, y not stored) | shared, Prospect | Public |
| `recruitingStatus` | Status (high school) | `undecided`, `open`, **`committed`** | E | `recruiting_status`: `open`, `not_open`, `undecided` | **Partial** (`committed` not allowed) | shared | Private |
| `committedTo` | Committed to | text, 60 | E | none | Unsupported | shared | Private |
| `transferPortal` | In the transfer portal | boolean (college) | E | none | Unsupported | shared | Private |
| `draftEligible` | Draft eligible | boolean (college, some sports) | E | none | Unsupported | shared | Private |
| `recruitingContact` | How coaches reach you | text, 120 | E | `recruiting_contact`, text 500 | Supported | shared (Contact buttons) | **Private** |
| `recruitingNotes` | (no Studio control) | text | none | `recruiting_notes`, text 500 | Supported (model only) | shared | Private |
| `profileLinks` | Find me on | up to 10 `{url}` (+ a transient `hint`) | E | none | Unsupported | shared | Private |
| `social.instagram`, `.twitter` (X), `.tiktok`, `.youtube` | Social | handle, 40 each | E | `social_*`, text 500 | Supported | shared | Private |
| `social.hudl` | Hudl | text, 60 | E | `social_hudl`, text 500 | Supported | shared | Private |
| `social.website` | Website | text, 80 | E | `social_website`, text 500 | Supported | shared | Private |

**Variable-length social links.** The Studio's `social` object has **six fixed keys** with different lengths
(40, 40, 40, 40, 60, 80). Its loader also **keeps any extra keys** found in an imported page file, and a draft has
exactly six, so the adapter reports any extra key as unsupported (already built). Handles are typed "without the
@"; the draft only bounds length (500), so format advice stays in the Studio.

### 1.4 NIL, academics and page content

| Studio field | Label | Type and Studio limits | Where | Draft field and rule | Status | Looks | Today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `nilOpen` | I'm open to NIL deals | boolean | E | `nil_open`, boolean | Supported | shared (section) | Private |
| `nilInterests` | What you're looking for | text, 400 | E | `nil_interests`, text 500 | Supported | shared | Private |
| `nilContact` | Where they go | text, 120 (an email or a link) | E | `nil_contact`, text 500 | Supported | shared | Private |
| `nilOffers` | What you can do | list of text chips | E | none | Unsupported | shared | Private |
| `nilAudience` | Your reach | up to 6 `{label 40, value 12}` | E | none | Unsupported | shared | Private |
| `nilPartners` | Brands you've worked with | list of text chips | E | none | Unsupported | shared | Private |
| `nilContactRole` | Who handles them | `''` `parent` `agent` `school` | E | none | Unsupported | shared | Private |
| `gpa` | GPA | text, 5 | E | none | Unsupported | Prospect, cards | Private |
| `intendedMajor` | Intended major | text, 40 | E | none | Unsupported | shared | Private |
| `stats` | Your numbers | up to 16 `{label 40, value 14, context 40}`; the first three are on the cover | E | none | Unsupported | all five, cards | Private, **candidate opt-in** |
| `milestones` | Milestones | up to 12 `{year 9, title 60, detail 90}` | E | none | Unsupported | all five | Private, decide |
| `results` | Results | up to 60 rows of 5 cells (80) and a best-mark flag | E | none | Unsupported | Editorial, shared | Private, decide |
| `resultsTitle` | Section title | text, 40 | E | none | Unsupported | the Results section | Private |
| `resultColumns` | column names | up to 5 names, 30 each | E | none | Unsupported | the Results section | Private |
| `custom` | Your section | `{title 40, body 1500}` | E | none | Unsupported | shared | Private, decide |
| `sportDetails` | sport extras | keys `^[a-z][a-zA-Z0-9]{0,30}$`, text 80 (seen: hand, club, discipline, handicap, shoots, foot, board, stance, bats, throws) | E | none | Unsupported | shared | Private, decide |

### 1.5 Design

| Studio field | Type | Draft field | Status |
| --- | --- | --- | --- |
| `design.look`, `palette`, `accent`, `type`, `photo`, `layout.{cover,stats,gallery,film,mirror}`, `order`, `hidden`, `intro` | allow-listed ids and flags | `design_settings`, under 4096 bytes | Supported |
| `design.layout.shade`, `design.motion` (design-v1.2) | boolean, `full\|calm\|off` | `design_settings` | **Supported only with the unreviewed branch `claude/design-v12-contract`** |

### 1.6 What the 15 examples use (how much each Studio-only field matters)

Count of the 15 fictional examples with a non-empty value: `tagline`, `heroPhotoUrl`, `heroPhotoAlt`, `stats`,
`milestones`, `highlightLinks`: **15**; `gallery`: 13; `level`: 12; `sportDetails`: 10; `recruitingContact`: 9;
`results`: 8; `nilOpen`: 7; `academicYear`: 7; `division`: 7; `jerseyNumber`: 6; `eligibility`: 5; the NIL lists:
3 to 4; `gpa`, `intendedMajor`, `custom`: 3; `league`: 2. Every example uses stats, milestones, a headline and film, and most use a level, so the Studio
is not usable as designed without somewhere to keep them. **No example uses more than one position**
(none contains a comma or an ampersand), so multi-position is untested on real data.

## 2. Item limits of the list fields (for the storage contract)

Taken from the Studio's own input limits and its loader (`normalizeProfile`):

| List | Items | Per item |
| --- | --- | --- |
| `stats` | 16 | `label` 40, `value` 14, `context` 40 |
| `milestones` | 12 | `year` 9, `title` 60, `detail` 90 |
| `results` | 60 | cells `a` to `e`: first 60, others 40 (the loader allows 80), `pb` boolean |
| `resultColumns` | 5 | 30 |
| `nilAudience` | 6 | `label` 40, `value` 12 |
| `nilOffers`, `nilPartners` | no Studio limit | text chips: **the contract must set one** (proposed 12, 40 each) |
| `profileLinks` | 10 | `url`; the Studio sets none: **the contract must set one** (proposed 300) |
| `highlightLinks` | 8 | `label` 60, `url` |
| `gallery` | 24 | `alt` 140, `caption` 60 (deferred) |
| `sportDetails` | about 10 keys | key `^[a-z][a-zA-Z0-9]{0,30}$`, value 80 |
| `custom` | 1 | `title` 40, `body` 1500 |

Worst-case sizes: stats about 2 KB, milestones about 3 KB, results about 17 KB, the rest under 1 KB each.

## 3. Privacy and visibility

**Policy kept as it is.** Private by default: the public read returns only the 18 columns of
`get_published_profile_by_slug` (16 athlete fields, the owner id and the published flag), and the matrix's
principle stands: a new data category stays private until it has an approved column, projection and review.
**Nothing in this document makes a private field public.** Visibility changes only by the separate process in
`docs/ai/DECISIONS.md` (the minor projection, guardian approval, material-policy gate).

### 3.1 Existing public fields (unchanged)

`slug`, `firstName`, `lastName`, `sport`, `position`, `classYear`, `city`, `state`, `heightIn`, `weightLb`, `bio`,
`heroPhotoUrl` (as a path), `heroPhotoPositionX/Y`, `heroPhotoZoom`, `highlightLinks` (label and link only): 16 fields. For
minors (not in the pilot) the reduced projection applies: first name and last initial, no city, no height or weight.

### 3.2 Private, draft-only (stored for the owner, never public)

`schoolOrTeam`, `recruitingStatus`, `recruitingContact`, `recruitingNotes`, the six social links, `nilOpen`,
`nilInterests`, `nilContact`; and, once storage exists, `level`, `league`, `academicYear`, `redshirt`,
`eligibility`, `division`, `conference`, `committedTo`, `transferPortal`, `draftEligible`, `profileLinks`,
`tagline`, `custom`, `milestones`, `sportDetails`, `results*`, `nilOffers`, `nilAudience`, `nilPartners`,
`nilContactRole`.

### 3.3 Candidate opt-in public athletic statistics (approved in principle, **adults who opt in only**)

`stats`, and the Results table (`results`, `resultsTitle`, `resultColumns`). They stay private until a **separate
privacy contract and security review** exists. Open questions that contract must answer: an opt-in flag and its
wording; which of the first three "cover" stats may be public; whether results (times, places, names of meets)
reveal a **location or schedule** (the bio rules already forbid schedules and locations); how an opted-in adult who
turns out to be a minor is handled; whether the opt-in is recorded with a document version (the material-policy
rule); and a new public column or projection (the public RPC is column-scoped by decision).

### 3.4 Decisions needed before any of these is shown, stored widely or collected from minors

| Field or group | Why it needs a decision | Owner of the decision |
| --- | --- | --- |
| `jerseyNumber` | Several looks lead with it; a number plus school can identify a person | Product |
| `tagline`, `custom` | Free text on a public page: the same safety rules as the bio | Product + security |
| `milestones` | Names awards, teams and camps: can reveal where and when | Product |
| `sportDetails` | Short text, low risk; shown "as typed" | Product |
| **Academics** (`gpa`, `intendedMajor`, `academicYear`, `eligibility`) | Education records. Collecting them is a **new data category**: terms and privacy copy must be classified for materiality before collection, and a minor's grades are the most sensitive class here | Legal + founders |
| **NIL** (all `nil*`) | Commercial offers, audience numbers, partner brands, and a contact route. For minors NIL is restricted by law and by school rules (autographs of minors are already parked) | Legal + founders |
| **Recruiting** (`recruitingStatus`, `committedTo`, `transferPortal`, `draftEligible`, `profileLinks`) | A public commitment or portal entry is high-impact and hard to take back; third-party profile links are outside our control | Product + legal |
| **Direct contact** (`recruitingContact`, `nilContact`) | An email or phone is personal data. Decided: hidden at launch, later a relay that reveals nothing. **Never public as typed** | Decided; relay design pending |
| **Social links** | Personal accounts; low risk for adults, restricted list for minors | Product |
| `gallery`, posters, `heroPhotoAlt` | Need the Storage policy review (photos are out of scope) | Security |
| **Anything about a minor** | The pilot is 18+ only. Every item above stays **private and uncollected for minors** until the guardian flow exists | Decided |
| `city` and `schoolOrTeam` together | A precise locator. `schoolOrTeam` is deliberately excluded from the public grant | Decided |

`recruitingNotes` has **no Studio control**, yet exists in both models. Recommendation: leave it as it is and do
not add a control; if it is not wanted, retire it in a later migration.

## 4. Storage architecture proposal

### 4.1 Principles (from existing decisions)

- Private drafts and published snapshots stay separate; nothing here touches publishing.
- Ownership by `auth.uid()` only; every write goes through the existing `save_profile_draft` (revision check,
  eligibility check, one `update`).
- Strict, **allow-listed** validation; unknown keys refused; every size bounded; one rule written twice (TypeScript
  and SQL) with the shared-case parity suite already in `db/m1/` keeping them equal.
- `docs/ai/DECISIONS.md` says columns map 1:1 onto the domain model and rules out columns with no domain-model
  counterpart "without saying why". This proposal says why, below, and adds the counterpart.

### 4.2 Recommendation: five bounded, versioned JSON groups, split by future visibility

Add **five JSONB columns** to `athlete_profile_drafts` (not to the live `athlete_profiles` table, which is a
separate decision), each a typed group in the domain model, and **one server-owned `extras_version`**. The split is
by **how each group may one day be treated**, so a later decision to publish one group (say, stats) cannot expose
another (say, NIL) through a shared blob.

| Column (draft field) | Holds | Cap | Candidate treatment |
| --- | --- | --- | --- |
| `athlete_details` | `level`, `league`, `academicYear`, `redshirt`, `eligibility`, `division`, `conference`, `committedTo`, `transferPortal`, `draftEligible`, `jerseyNumber`, `profileLinks` | 8 KB | private; `jerseyNumber` is a decision |
| `athletic_record` | `stats`, `milestones`, `results`, `resultsTitle`, `resultColumns`, `sportDetails` | 24 KB | `stats` and `results`: opt-in candidate; the rest private |
| `page_text` | `tagline`, `custom` | 4 KB | decision (free text) |
| `nil_details` | `nilOffers`, `nilAudience`, `nilPartners`, `nilContactRole` | 4 KB | private; legal review |
| `academics` | `gpa`, `intendedMajor` | 1 KB | private; legal review |

Why JSON and not 29 columns: the Studio's lists are ordered and variable-length (the same reason `highlight_links`
is JSONB); the field set is still moving; and a column per field is 29 migrations' worth of review for data that
is private anyway. Why five and not one: one blob forces every edit to resend everything (the draft is replaced per
field), merges conflicts at the coarsest level, and ties every privacy decision together. Five is the smallest
count that keeps the legal and product decision lines apart. (An acceptable fallback if founders prefer fewer
columns: one `studio_details` column with five sub-objects. Everything else below is unchanged, but conflicts and
resends are coarser and a later per-group decision is harder.)

Each group is `{ key: value }` with **only its listed keys**, every key **optional** (an absent key means the
Studio default), strings storable (no control characters, as the existing text rules), numbers and booleans exact,
enums closed:

- `level` in `hs`, `college`, `pro`, `amateur`; `academicYear` and `eligibility` and `division`: the Studio's option
  lists, as closed enums (so they cannot drift into free text); `nilContactRole` in `''`, `parent`, `agent`, `school`.
- Text limits: the Studio's own (jersey 3, league 50, conference 40, committedTo 60, tagline 90, custom title 40 and
  body 1500, gpa 5, major 40, stats/milestones/results/nil items as in §2).
- `profileLinks[].url`: https, plain host (the existing link rule), up to 300 characters, 10 items. An empty slot is
  allowed, as in film.
- `sportDetails`: at most 12 keys, key `^[a-z][a-zA-Z0-9]{0,30}$`, value 80.
- Lists in item order, no duplicates rule needed. Item counts as §2.
- Anything the Studio keeps only transiently (`hint`, and `x`/`y` on links) is **never stored** in these groups.

`extras_version smallint not null default 1`, in the forbidden-for-clients list like `design_settings_version`:
bumped only by a migration that changes a group's shape incompatibly. Additive optional keys do not bump it.

### 4.3 The smallest compatible changes

1. **Draft contract** (`src/lib/draft-fields.ts`): add the five names to the allow-list; each rule validates its
   group and returns the normalized object; each is **optional** in a whole-draft check (like `motion`) and
   defaults to `{}`; partial edits replace the group whole (like `design_settings`).
2. **Database validation** (`db/m1/01_draft_field_validation.sql`): one `draft_<group>_violation` function per
   group (five), registered in `draft_field_violation`, and optional in `draft_fields_violation`.
3. **Draft table and writer** (`db/m1/02_private_drafts.sql`): five columns `jsonb not null default '{}'` with a
   byte-size check, `extras_version`, and the groups in `write_draft_fields` and in `create_profile_draft`.
4. **Domain model**: typed groups next to `AthleteProfileData` (so the 1:1 decision still holds), plus the
   mapper. **No** change to `athlete_profiles`, `get_published_profile_by_slug`, grants, RLS or Storage.
5. **Studio adapter** (`studio-draft-mapping.ts`): move each Studio-only key from "unsupported" to its group;
   send a group as one field; strip `poster`, `x`, `y`; trim links; treat `committed` as unsupported until §4.5.
6. **Studio** (later): validate with the shared rules before saving (§6).

### 4.4 Older drafts and migration

- The M1 SQL is **not applied anywhere** (`db/m1/README.md`), so this is a change to source before it becomes
  migration `20261012000002`; no existing hosted draft exists to migrate.
- Once applied, adding a `jsonb not null default '{}'` column rewrites nothing in current PostgreSQL, and every
  older draft is valid with empty groups. An older client that never sends the groups keeps working (they are
  optional in a complete draft and absent in a partial one).
- A draft created before `design-v1.2` stays valid (shade and motion optional; shipped in the contract branch).
- No data migration is needed. Rollback is dropping the columns, which holds only private draft data.

### 4.5 How the named items fit

| Item | Fit |
| --- | --- |
| **Multiple positions** | One line in the existing `position` field (Studio: up to 3, 50 characters, `,` and `&`). No change. The draft stays at 500; the 50 is the Studio's own limit and must not be copied. No example uses more than one, so add one to the tests. |
| **Committed status** | Approved conceptually, **not implemented here.** It needs `recruiting_status` to accept `committed` in the draft table **and** the live table's check, plus `committedTo` (in `athlete_details`). Until then the adapter must **not send** `committed`: today it would send it and the draft would refuse it, leaving the Studio in "Some changes refused". Treat it as unsupported-with-a-note and keep the server value. |
| **Photo cropping** | Existing columns (x, y, zoom) already store the crop. **Do not change the default for existing profiles.** The Studio default of 0.3 differs from the stored 0; loading a stored draft overlays the stored value, so existing crops cannot move. For a **new** draft the adapter can send 0.3 explicitly; that changes no existing profile and no default (decision D6). |
| **Design v1.2** | `layout.shade` and `motion` are optional in the reviewed-pending contract branch (TypeScript and SQL); both stay in `design_settings` (4096 bytes; the new keys add under 60). Merge that branch before the Studio saves them. |
| **Video posters and focus points** (`poster`, `x`, `y`) | **Deferred** with photos: a poster is an image and needs the Storage review. Not stored; reported as unsupported. |

### 4.6 Must be deferred, not invented

`gallery` (and `heroPhotoAlt`, posters): photo storage. Any **public** treatment of every group above. `committed`
in the live table. A contact relay. A public statistics projection. **No public-data policy is proposed here.**

## 5. Why not the alternatives

- *One unbounded `studio_data jsonb`*: no size or shape bound, one blob for everything, and it would make a later
  public projection depend on reading a mixed blob. Rejected.
- *A column per field*: 29 columns and 29 validators for private data; rigid while the Studio is still changing.
- *A child table per list*: right if stats ever need querying or per-item rules (the existing decision says to
  promote then); premature now.
- *Keep them out of drafts (browser only)*: rejected by the decision not to store profile data on the device.

## 6. Film and highlight links

**What was measured.** Of the 15 examples: **24 links, all with an empty address**; 1 link has extra keys
(`poster`, plus `x` and `y`); a draft refuses **1 of 15** examples as typed and **0 of 15** once only `label` and
`url` are kept. So a draft accepts empty slots and refuses the extra keys.

**Where the Studio and the draft disagree on an address.** Tested on 24 realistic inputs: 18 agree, 6 differ.

| Input | Studio | Draft |
| --- | --- | --- |
| `""` (an empty slot) | refuses (shows nothing) | accepts |
| `http://example.com/video` | accepts | **refuses** (https required; YouTube `http` forms are allowed) |
| `https://192.168.0.1/x` (an IP address) | accepts | **refuses** (plain host names only) |
| `"  https://www.hudl.com/video/1  "` (padded) | accepts (it trims) | **refuses** (no spaces) |
| `https://localhost/x` | refuses (needs a dot) | accepts |
| `https://exa_mple.com/x` | refuses | accepts |

So an athlete can paste a link the Studio calls fine and the draft will hold as "refused".

**Recommendations.**
1. **Use one rule.** Run the draft's own `isAcceptableHighlightUrl` (it equals the SQL rule step for step and is
   browser-safe) in the Studio as the athlete types, instead of its own pattern. The Studio's note "Paste the whole
   link, starting with https://" already matches it.
2. **Trim in the adapter** before sending.
3. **Tell the athlete why**, in the field, before saving: not `https`, a space, an IP address, a login in the
   address. The draft's violation codes (`insecure-url`) already name the link (`[0].url`).
4. **Strip `poster`, `x`, `y`** from each link in the adapter and report them as unsupported; do not hold the
   whole film list because one entry carries them.
5. **Keep the empty slot valid** while editing (a new row starts blank) but do not count it as a video: the Studio
   already says "Empty, so it's not on your page yet".
6. Apply the same rule to `profileLinks` and to an `nilContact` that is a link.

## 7. Integration sequence (prioritized)

Each step is small, testable and reversible. Steps marked **R** need independent review before they are merged.

| # | Step | Needs |
| --- | --- | --- |
| 1 | **Adapter fixes with no policy content**: strip `poster`/`x`/`y`; trim links; do not send `committed`; fix the demo note | none |
| 2 | **Merge `claude/design-v12-contract`** (shade, motion) | **R** |
| 3 | **Shared link validation** in the Studio (§6) | none |
| 4 | Decisions D1 to D10 (§12) | founders, counsel |
| 5 | **`athlete_details` and `page_text`** end to end (TypeScript rule, SQL rule, shared cases, adapter) | **R**, D1, D4 |
| 6 | **`athletic_record`** (stats, milestones, results, sport details) | **R**, D1 |
| 7 | `nil_details` and `academics` | **R**, **legal D2, D3** |
| 8 | Real backend and sign-in, then the port (see the adapter notes) | **R** |
| 9 | Photos, then `heroPhotoAlt`, gallery, posters | storage review |
| 10 | Draft/published split, then any public use | privacy contract, **R** |

## 8. Acceptance tests

**Saving.** Each group saved with every field at its limit and at limit plus one (refused, held, named by path);
partial edits send only the changed group; a refused group does not block the rest; a lost answer is read back and
not resent; a conflict is explicit.
**Loading.** A stored draft with every group opens in the Studio with every value; a draft with **none** of the
groups (an older draft) opens with the Studio defaults and no error; unknown keys inside a stored group are
dropped on load without failing it (load is lenient, save is strict, as `normalizeDesignSettings`).
**Editing.** Undo and redo of each group; rapid typing in a list item; reordering a list; removing the last item.
**Validation.** For each group, the same shared cases run against TypeScript and the SQL (the existing parity
suite): wrong types, unknown keys, closed enums, over-length text and items, control characters, oversize groups,
`null`. Links: the six disagreements in §6 become cases, plus an empty slot, `poster`/`x`/`y`, padding.
**Privacy.** The public function still returns exactly the 18 columns (the existing column-parity check passes);
none of the new columns is selectable by `anon`, and another signed-in athlete cannot read or write them; a
published page built from a draft containing every group shows only the 18 fields; a minor's projection is
unchanged; **no new group appears in any published payload** (a test over the RPC and over the Studio's
"Published today" view).
**Backward compatibility.** Every older fixture (pre-v1.2 design, no groups, no `extras_version`) still saves and
loads; the committed M1 SQL cases still pass unchanged; `heroPhotoPositionY` of an existing draft is never altered
by load or save.
**Studio.** All 15 examples load and save with nothing reported lost except the fields still unsupported; all five
looks; a multi-position athlete; `committed` shows as "not saved yet" and not as an error.

## 9. What must wait for Codex (or other independent) review

Everything in §4.3 touching SQL or the draft contract; the privacy categories in §3.4 once they become code;
`claude/design-v12-contract` (already waiting); draft creation (already waiting); the adapter, especially conflict
recovery, the hidden-editor handling and the mock's fidelity; any public statistics projection. Documentation and
step 1 of §7 do not need it.

## 10. The smallest safe next engineering task

**Step 1 of §7 is done** on `claude/studio-adapter-compat` (film links sent as label and address only and trimmed,
the draft's link rule and reasons used before saving, `committed` held and reported, the demo note corrected,
with regression tests). The next smallest task is step 3 (use the shared link rule inside the Studio's own input,
which is Willy's code and needs his agreement). Original text of step 1:

**Step 1 of §7**: in the adapter, strip `poster`, `x` and `y` from each film link and report them as unsupported,
trim link addresses, stop sending `committed`, and correct the demo note. It changes no SQL, no contract, no
policy and no visibility, fixes the one real refusal found in the examples, and each part has a one-line test.

## 11. Corrections found while writing this

- The "no web address" explanation for refused highlight links (demo note, adapter notes, earlier messages) is
  wrong; the cause is the extra keys (§0, §6). The adapter notes are corrected; the demo script still needs it.
- The adapter currently sends `recruitingStatus: committed`, which the draft refuses; see §4.5.
- The 29 "unsupported" fields include `heroPhotoUrl` (a photo path, not a text field) and `gallery` (photos); these
  wait for storage, not for a schema choice.

## 12. Founder decisions outstanding

| # | Decision | Recommendation |
| --- | --- | --- |
| D1 | Approve five JSON groups split by visibility (§4.2), instead of columns or one blob | Approve; it keeps every later privacy decision separate |
| D2 | **Academics** (`gpa`, `intendedMajor`, `academicYear`, `eligibility`): collect in the pilot at all, and with what terms and privacy wording | Counsel first; defer collection until classified |
| D3 | **NIL** (all `nil*`): collect in the pilot, and the minor rule | Counsel first; keep the existing three fields only |
| D4 | `jerseyNumber`, `tagline`, `custom`: stored privately now; public later is its own decision | Store privately; decide public with the stats contract |
| D5 | **`sport`: store the Studio's catalog id, or free text.** The two collide today | Store the catalog id, and map it to a label in the product; decide before invitations |
| D6 | New drafts' cover-photo vertical default: 0 (as stored) or 0.3 (as the Studio) | 0.3, written explicitly into new drafts only; never change existing profiles |
| D7 | **Committed** status: when to extend the check in both tables, and whether `committedTo` is public | Defer; the adapter keeps it unsupported meanwhile |
| D8 | **Opt-in public statistics** for adults: the opt-in wording, what is public, the projection | Write the privacy contract first; no public column until reviewed |
| D9 | Retire `recruitingNotes` (no Studio control) | Retire in a later migration, or leave unused |
| D10 | Reel/Folio motion licence | Remains a release prerequisite (unchanged) |
