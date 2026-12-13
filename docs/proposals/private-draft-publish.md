# Proposal: private drafts and explicit Publish Changes

Status: **proposed, not approved, nothing applied.** No migration or function files exist.
Written against `main` @ `0de310f8`. Live database state comes from the founder record in
`docs/ai/NOW.md` (11 migrations, through `20261012000001`); it was not verified and must be before
any rollout.

Founder decisions already made: one private draft covering profile content **and** design;
switching looks resets incompatible palette, type and cover to the new look's defaults; pilot
access is invitation-only, enforced by the database.

## The problem today

`athlete_profiles` is both what the athlete edits and what the public reads. Saving a published
profile changes the public page at once. Owners hold direct `INSERT`, `UPDATE` and `DELETE` on it,
and the public hero photo lives in a folder its owner can write to.

## Shape

| Data | Where | Public can read | Client can write |
| --- | --- | --- | --- |
| Private draft | `athlete_profile_drafts` (new) | no | only through `save_profile_draft` |
| Draft photos | `athlete-media` (existing bucket) | **no, from this change on** | owner, own folder, as today |
| Published snapshot | `athlete_profiles` (existing) | through the existing RPC | no writes except unpublish and delete |
| Published photos | `athlete-media-published` (**new bucket**) | only the hero a published row names | **nobody**; only the publisher function |

The public RPC and its 18 columns do not change.

**One new privileged component.** An Edge Function, `publish-profile`, writes the published bucket
with the platform-provided secret key. This **reverses the recorded decision "No service-role key
in this project"** and needs explicit founder approval. The key stays in the function's
environment: never in the app, the app host or this repository. The reason: no RLS policy can make
a client-writable object immutable, because signed upload URLs are checked when issued.

## Schema changes

**`athlete_profile_drafts`:** `owner_user_id` primary key referencing `auth.users` (cascade);
`draft_id uuid` and `revision bigint`, both assigned by the database; the content columns of
`athlete_profiles` with the same names, types and checks (`slug` not unique here);
`design_settings jsonb not null default '{}'`; `design_settings_version smallint`, `check (= 1)`;
timestamps.

**`athlete_profiles` adds** `design_settings`, `design_settings_version`, `revision`, and
`hero_source_path` (which draft photo the published copy came from). None is in the public RPC.
`hero_photo_path` now names an object in the published bucket. A trigger sets
`revision = old.revision + 1` on every update and `1` on insert, and assigns `id` on insert.

**Checks on both tables:** 16 KB for `highlight_links`, 5,000 characters for `bio`, 500 for other
text; `design_settings` under 4096 bytes and accepted by an immutable SQL function matching
`src/lib/design-settings.ts` (keys and per-look values; `{}` allowed; CI parity test).

**New, with no client grants:** `pilot_invites`, `published_media` (one record per copy: owner,
paths, source hash, the draft and live revisions, state, expiry), `publishing_switch` (one row),
`account_deletions`.

## Saving and concurrency

Client `INSERT` and `UPDATE` on drafts and on the live table are revoked. Writes go through:

- `create_profile_draft()`: creates what is missing, in one transaction: the unpublished live row
  (which reserves the slug) and the draft, copied from the live row when one exists. Safe to repeat.
- `save_profile_draft(draft_id, expected_revision, fields)`: takes the eligibility lock, then
  updates where owner, `draft_id` and revision all match; otherwise raises `PT409` (HTTP 409).

A function, not table writes, because the eligibility lock must be taken **before** the draft row
is locked; a row trigger runs after. Of two racing tabs one commits and one gets `PT409`.

Autosave keeps one request in flight. On conflict it stops and asks the athlete to reload. On an
unknown outcome it rereads and compares. Nothing is stored in the browser.

## One lock order

Every function takes locks in this order, skipping what it does not need:

1. `publishing_switch`
2. the owner's `pilot_invites` row (the **eligibility lock**)
3. `athlete_participation`
4. the draft
5. the live row
6. `published_media` records

| Operation | Locks |
| --- | --- |
| create, save | 2 share, 3 share, 4 |
| begin and commit publication | 1 share, 2 share, 3 share, 4, 5, 6 |
| claim an invite | 2 update, 3 |
| record acceptance | 2 share, 3 update |
| revoke an invite, open a deletion | 2 update, 5 |
| unpublish; owner delete of one row | that row only |
| purge copies | 5, 6 |

No function locks `storage.objects`. All run at `READ COMMITTED` and are `volatile`, so a
statement after a lock sees what committed while it waited.

## Publishing

Storage and PostgreSQL cannot commit together, so publish is three steps and **only the last one
changes what the public sees**.

1. **Preview.** The browser downloads the draft hero, shows exactly those bytes, and computes
   their SHA-256. Publish waits for any pending autosave, then sends the `draft_id`, draft
   revision, live id, live revision and hash. It never fetches newer values first.
2. **Begin** (`begin_publication`, run as the athlete): under the locks above, require publishing
   switched on, eligibility, matching ids and revisions (`is distinct from`, nulls refused), a
   valid unreserved slug, and a hero path in the caller's own folder. Record a `pending` copy with
   a server-generated destination `{uid}/{random}.{ext}` and an expiry longer than the function's
   maximum run time. A new pending copy abandons the owner's previous one.
3. **Copy** (the function): verify the caller's token, read the source **as that athlete**, check
   size, type and that the SHA-256 equals the recorded one, then upload those same bytes to the
   destination with `upsert: false`. No server-side copy call, so nothing depends on the source
   staying unchanged.
4. **Commit** (`commit_publication`, service role only): under the locks, recheck the switch,
   eligibility, both revisions, the record's owner, state and expiry, and that the destination
   object exists. Copy the content and design columns to the live row, rebuild `highlight_links`
   as `{label, url}` strings only, set `hero_photo_path`, `hero_source_path` and
   `is_published = true`, mark the record `live` and earlier ones `retired`.

| Failure | Result |
| --- | --- |
| Begin refused | nothing changes |
| Read, hash or upload fails | old page intact; the pending record is purged after expiry |
| Commit refused or errors | old page intact; an unreferenced copy exists, never publicly readable |
| Response lost after commit | a retry conflicts; the app rereads and sees the draft is published |

A publish without a hero skips the copy. The profile photo is not public and is not copied.

**Unpublish** stays `unpublish_own_profile()`: ungated, one row, no dependence on Storage or the
function. It bumps the live revision, so a publish begun before it cannot commit. The app then
asks the function to **purge** this owner's copies.

**Purge** needs only a verified identity, so it works for a revoked athlete. Under locks 5 and 6
it marks `retired` every record not referenced by a published row and not still pending, then
deletes those objects and marks them `purged`. Keys are random and never reused, so a retired copy
cannot be referenced again. A failed delete is retried; the page is already correct.

## Why published photos cannot change

No client role has any `INSERT`, `UPDATE` or `DELETE` policy on the published bucket, so none can
write it or obtain a signed upload URL for it. Each copy has a new key. Draft photos may be
overwritten or deleted by their owner at any time; that affects only the draft, and publish checks
the hash of what was reviewed. The app's existing cleanup of draft photos can stay.

## Unpublishing is not revoking a photo URL

| Action | Page | New public signed URLs | URLs already issued |
| --- | --- | --- | --- |
| Unpublish | gone at once | refused | work until expiry |
| Purge the copy | already gone | impossible | should stop; CDN behavior unverified |

The app requests one-hour URLs, but the requester chooses the lifetime; live testing accepted
seven days (`NOW.md`) and no limit is established. **Pilot policy:** promise that Unpublish hides
the page; purge copies on unpublish; a founder can delete a copy in the dashboard if urgent.
Downloaded, screenshotted or link-preview copies cannot be recalled.

## Pilot invitations and adult participation

An invitation says **a founder admitted this email address**. It does not verify age or identity.
"18+" stays self-attested and the product must not say "age verified".

`pilot_invites`: `email` (primary key, lower-case, trimmed), `owner_user_id` (unique, nullable,
no foreign key), `revoked_at`, `created_at`. Founders add rows in the dashboard; addresses never
enter a migration or this repository.

**Claim and attest are one transaction**, in a replaced `initialize_adult_participation()`:

1. Lock the invite already claimed by `auth.uid()`; if none, the unclaimed or own invite matching
   the **confirmed** email currently in `auth.users`, `for update`. No invite, revoked, or an open
   deletion: return `refused`.
2. Check the participation row. Anything other than absent or adult-approved: `refused`, with
   **nothing claimed**.
3. Set the invite's owner if unset, then create participation and its evidence event.

It is idempotent: a retry by the same uid returns the existing result codes. An email change after
claiming has no effect. A trigger makes `owner_user_id` immutable once set, so an invite cannot be
reassigned; revoke it and invite the other address. `record_acceptance_bundle()` is replaced to
take the eligibility lock and refuse an ineligible owner.

**Eligible** means: Auth user exists, claimed and unrevoked invite, no open deletion, adult and
approved. One private function decides it. `participation_status()` must report a revoked or
missing invite, and the app needs a "not invited" state.

**Revoking** is one transaction: lock the invite, mark it revoked, unpublish. A trigger does the
same for a dashboard edit and refuses deleting a claimed invite while its account exists. Reading,
unpublishing, purging and owner deletes stay available, so a revoked athlete can still withdraw a
photo: unpublish, purge the copy, delete the draft original. None of these needs a draft save.

Anyone can still request a sign-in code and create an Auth account. They cannot store or publish.

## Privileged functions

All are owned by `postgres`, set `search_path = ''`, schema-qualify every reference, and have
`EXECUTE` revoked from `public`, `anon`, `authenticated` and `service_role` before the grant shown.
None takes a user id from a client.

| Function | May execute | Owner binding |
| --- | --- | --- |
| `initialize_adult_participation`, `record_acceptance_bundle`, `participation_status` | `authenticated` | `auth.uid()` |
| `participation_allows_retention`, `_publication` | `authenticated` | argument-free; reveals only the caller's own state |
| `create_profile_draft`, `save_profile_draft` | `authenticated` | `auth.uid()` in every row predicate |
| `begin_publication` | `authenticated` | `auth.uid()`; paths come from the database, not the request |
| `commit_publication`, purge list and mark | `service_role` | uid taken by the function from the **verified** token; must equal the record's owner |
| `unpublish_own_profile` (unchanged) | `authenticated` | `auth.uid()` |
| `is_publicly_referenced_media` (replaced) | `anon`, `authenticated` | boolean, exact name equality, published rows only |
| eligibility helper (private schema, not exposed) | no client role | called by the above |
| revoke invite, open and close deletion, publishing switch | no client role | founder, from the SQL editor |
| trigger functions | no grants | row values only, after the writer's own checks |

The Edge Function never reads a uid, path or bucket from the request body. It can be invoked by
any signed-in user and does nothing the database functions would refuse.

## RLS and Storage

- Drafts: owner `select` and `delete` only. No client `insert` or `update`. Nothing for `anon`.
- Live table: revoke client `insert` and `update`. Keep owner `select` and `delete`.
- `athlete-media`: replace the public read policy with **owner-only** read. Upload, update and
  delete policies are unchanged, including the Phase 1b eligibility gate.
- Published bucket: private, same size and type limits, one `select` policy for `anon` and
  `authenticated` calling `is_publicly_referenced_media`. That requires a published row naming
  the object, in the row owner's folder. Confirm no bucket-agnostic policy grants more.

## Application changes

Editor saves through the functions; owner-only `noindex` preview route; public page signs from the
published bucket; an owner visiting their unpublished URL is sent to preview. **Preview shows
everything the public API returns**, including `bio` and `highlight_links` even where a design
hides a section. When M3 lets design hide sections, the RPC must omit the data.

## Account deletion

Order matters and the founder runs it. The record in `account_deletions` has no foreign key, so it
survives the Auth user.

1. **Fence:** open the deletion. One transaction locks the invite, records the deletion, revokes
   and unpublishes. No save, claim or commit can succeed afterwards.
2. **Drain:** wait out the longest of: signed upload lifetime plus completion time, counted from
   the revocation plus the request timeout; and the publisher's maximum run time.
3. **Purge:** delete the draft; delete `{uid}/` in `athlete-media` (the existing tool, or the
   dashboard) and in the published bucket (dashboard); delete the live row; remove the Auth user.
4. **Prove:** after the drain, a founder checks in the dashboard that both `{uid}/` folders are
   empty. Only then close the deletion and remove the invite and copy records.

If no upper bound is established for step 2, the deletion **stays open** and the scan is repeated;
it is not reported complete. A late upload can land only in the private bucket: it is unreadable
by the public. #41 fixes the existing tool's unpublish step. The tool must also delete the draft,
and must not claim completion for the published bucket.

## Migrations and rollout

**Blocker.** Four guardian migrations (`20261013000001`, `20261014000001`–`3`) are recorded as not
in production. `supabase db push` applies every file a database lacks. Manual SQL and ledger repair
are ruled out. The record is from October 2026; no non-production database is recorded either way,
and unpushed work was not inspected. A founder must read the migration history of **every**
persistent database first.

| Option | What it means |
| --- | --- |
| A. Finish guardian first | Clear the gates in `RUNBOOK-phase2-acceptance.md`, including the stop before arming that one full push would skip |
| **B. Move guardian files aside (preferred if the check is clean)** | A reviewed PR moves the four out unchanged; they return with newer timestamps, same order, arming last. Ruled out if any persistent database has one applied |

**M1 is one migration and one transaction:** everything above, **with publishing switched off**.
It takes an exclusive lock on `athlete_profiles` and **aborts** if any row exists or the published
bucket already exists. Zero rows are expected. Old signed URLs for `athlete-media` cannot reach the
new bucket, which has no history, and `athlete-media` stops being publicly readable.

Order: M1; deploy the function; deploy the app; verify on production with publishing still off;
a founder switches publishing on. M3 (public design) comes later, **widens the public projection**
and needs its own approval.

**Rollback** is forward only: switch publishing off (the update waits for commits holding the
switch), and if needed disable the function. Grants and Storage restrictions stay. Published pages
stay as they are and unpublish still works. Direct client writes are not restored.

## Required tests

Static contract tests in CI for SQL and function; runtime acceptance on a non-production project.

- `anon` and other athletes cannot read, write or publish a draft or read draft photos.
- A second account using the first's real ids, revisions and publication record changes nothing.
- No client role can upload, overwrite, delete or get a signed upload URL in the published bucket.
- A draft save changes neither the public RPC result nor public media.
- Racing saves: one succeeds. Stale, null and recreated-row arguments publish nothing.
- A changed source photo fails the hash check; each injected Storage or commit failure leaves the
  old page intact.
- Publish is refused when switched off, uninvited, revoked, minor, or under deletion.
- Claim: retry, two accounts racing, unconfirmed email, email change, a minor row (no claim made).
- Save, revoke and publish run together repeatedly without deadlock; nothing commits after revoke.
- Unpublish works in every state; purge removes copies and never the referenced published one.
- Account deletion leaves both folders empty.
- The public RPC returns exactly 18 columns and only `{label, url}` in links.

## Hosted tests that remain

| # | Question | Needed before |
| --- | --- | --- |
| H1 | The function can read as the athlete and write the published bucket; clients cannot write or sign uploads there | building the publisher |
| H2 | When an issued download URL stops working after its copy is deleted, cold and cached | production M1 |
| H3 | The function's maximum run time, and whether an upload can complete after it | production M1 |
| H4 | Signed upload lifetime, and whether an accepted upload can finish after expiry | first account deletion |
| H5 | The concurrency and failure tests above | production M1 |
| H6 | Rehearsal of the migration order and rollback, with effective grants and policies | production M1 |

CDN behavior can differ by plan, so H2 needs a project on production's plan.

## Implementation sequence

1. Merge the deletion unpublish fix (#41).
2. Founder: migration histories; a disposable project; H1.
3. Guardian sequencing decision and PR.
4. Publisher function, SQL and app code with contract tests. Merged, not deployed.
5. M1 and the function on non-production; H2, H3, H5, H6.
6. Production M1, function and app; verify; switch publishing on; invite the first athlete.

## Founder decisions needed before SQL

1. **The Edge Function and its privileged key**, reversing the no-service-role decision.
2. Who writes the SQL, function and contract scripts: this repository's Claude settings deny edits
   under `supabase/**` and to several of those scripts.
3. The non-production project, and the migration-history results.
4. Migration ordering, A or B.
5. Invitations as designed, which do not verify age.
6. The revoked grants and the two-bucket Storage policies.
7. The photo URL policy.
