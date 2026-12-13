# Proposal: private drafts and explicit Publish Changes

Status: **proposed, not approved, nothing applied.** No migration files exist for it.
Written against `main` @ `0de310f8`. Live database state is taken from the founder record in
`docs/ai/NOW.md` (11 migrations, through `20261012000001`); it was not verified live and must be
before any rollout.

Founder decisions already made: one private draft covering profile content **and** design;
switching looks resets incompatible palette, type and cover to the new look's defaults.

## The problem today

`athlete_profiles` is both what the athlete edits and what the public reads. Saving a published
profile changes the public page immediately. Owners also hold direct `INSERT`, `UPDATE` and
`DELETE` on that table, and can upload and delete their own media, from any client with their
session.

## Shape

| Data | Where | Who reads | Who writes |
| --- | --- | --- | --- |
| Published snapshot | `athlete_profiles` (existing) | public through the existing RPC; owner directly | publish; unpublish |
| Private draft | `athlete_profile_drafts` (new) | owner only | owner, under RLS |

The public RPC, the 18-column projection and the hero read policy do not change.

## Schema changes

**New table `athlete_profile_drafts`**

| Column | Definition |
| --- | --- |
| `owner_user_id` | `uuid` primary key, references `auth.users` on delete cascade |
| `draft_id` | `uuid not null`, **assigned by trigger**, ignoring any caller value |
| `revision` | `bigint not null`, assigned by trigger |
| content columns | the same names, types and checks as `athlete_profiles`, `slug` through `nil_interests`, including media paths and framing. `slug` is not unique here |
| `design_settings` | `jsonb not null default '{}'`; `octet_length(design_settings::text) <= 4096`; value check below |
| `design_settings_version` | `smallint not null default 1`, `check (= 1)` |
| `created_at`, `updated_at` | as on `athlete_profiles` |

Typed columns rather than one JSON blob: publish is a column-to-column copy with the same
constraints, and the existing mappers apply. A new profile field must be added to both tables.

Size limits, since autosave writes repeatedly: 16 KB for `highlight_links`, 5,000 characters for
`bio`, 500 for other text. **Put the same checks on `athlete_profiles` in the same migration.**
Nothing limits those columns today, so an oversized live row could otherwise never be copied into
a draft. If any existing row breaks a limit, the migration fails as a whole and the founders
decide what to do; nothing is truncated.

**New columns on `athlete_profiles`:** `design_settings`, `design_settings_version` (same
definitions) and `revision bigint not null default 1`. None is in the public RPC's return list.

**Design value check, on both tables.** A `check` calling an immutable SQL function that accepts
only an object matching the contract in `src/lib/design-settings.ts`: known keys, nested ones
included, with allowed values per look. `{}` is allowed. A CI test keeps the two allow-lists in
step. A size limit alone would let arbitrary data into the snapshot that M3 later exposes.

## Concurrency

Triggers, so RLS stays the authorization layer and no writer can skip the check.

- Draft, `before insert`: set `draft_id = gen_random_uuid()` and `revision = 1`.
- Draft, `before update`: unless `new.revision` equals `old.revision + 1`, raise `errcode 'PT409'`
  (HTTP 409 through PostgREST). Refuse changes to `owner_user_id` and `draft_id`.
- Live row, `before insert`: set `id = gen_random_uuid()` and `revision = 1`.
- Live row, `before update`: set `revision = old.revision + 1`, whatever was sent; refuse changes
  to `id` and `owner_user_id`. This covers unpublish without changing its function.

Server-assigned identities matter: owners can delete and recreate either row, and a caller-chosen
`id` or `draft_id` would let a stale publish match the replacement.

A save filters on owner and `draft_id` and sends `revision = expected + 1`. Of two racing tabs,
the second waits on the row lock, sees the committed revision and is rejected.

Zero rows with no error is **not** a conflict: a failed RLS `using` clause looks the same. It
means "not applied"; reread to find out why.

## Publish and unpublish

`publish_profile_draft(p_draft_id uuid, p_draft_revision bigint, p_live_id uuid,
p_live_revision bigint, p_hero_object_id uuid, p_hero_object_version text,
p_profile_object_id uuid, p_profile_object_version text)`, `security definer`,
`set search_path = ''`. It takes no user id.

**It bypasses RLS, so it must restate every rule RLS was enforcing.** In one transaction:

1. `v_uid := auth.uid()`; refuse if null. Refuse any null argument, except an object id and
   version whose draft path is null.
   Then read the one-row `publishing_switch` table `for share` and refuse if publishing is off.
   This is what lets a rollback stop calls that already passed the permission check.
2. Lock, `for update`, the draft row **where `owner_user_id = v_uid`**, then the live row **where
   `owner_user_id = v_uid`**. Refuse if either is missing.
3. Compare the identity and revision arguments with `is distinct from`; raise `PT409` on any
   mismatch.
4. Require `participation_allows_retention()` **and** `participation_allows_publication()`.
5. For each non-null media path: exactly three segments; first `v_uid`, second the right slot;
   an object with that name exists **in bucket `athlete-media`**, and its `storage.objects.id`
   **and `version`** are the ones passed in; raise `PT409` otherwise.
6. Apply the slug format rule **and the reserved-name list**, with a CI parity check against
   `src/lib/athlete-profile.ts`. A taken slug raises `23505`.
7. Rebuild `highlight_links` as an array of `{label, url}` strings only. The public RPC returns
   this column as stored, so unknown keys must not be copied into it.
8. Update the live row **where `owner_user_id = v_uid`** from the draft; `is_published = true`.
9. Return the new identities and revisions.

Any failure rolls back everything, so the page is either the old snapshot or the new one.

Grants: revoke from `public` **and** `anon` explicitly (Supabase default privileges grant `anon`
execute on new functions), then grant to `authenticated`.

**The request must carry what the athlete reviewed.** Publish waits for any pending autosave, then
sends the identities, revisions and photo object ids behind the preview. It never fetches the
latest revision just before publishing.

**Unpublish** stays `unpublish_own_profile()`: ungated, no revision required. It bumps the live
revision, so a publish prepared before it is rejected.

**Eligibility changes.** Nothing today can revoke an approved adult. Any future flow that can
must unpublish in the same transaction and take the live-row lock first, as publish does.

## Media: a referenced photo must not change

The draft/published split is not enough on its own. Owners can delete a photo and upload
different bytes at the same path. For a published hero that changes the public page without
publishing. For a draft photo it changes what was reviewed without moving the revision.

- **Restrictive Storage `delete` policy:** an `athlete-media` object cannot be deleted while the
  owner's **draft** references it, or their **published** row does. To delete it, first save a
  draft without it (which moves the revision) and publish or unpublish.
- **Drop the owner Storage `update` policy.** The app never overwrites (`upsert: false`).
- **Publish is bound to the object, not just the path.** A delete can still race the save that
  first attaches a photo, and the path can then be reused without moving the revision. Preview
  reads each object's id and version **before** loading its bytes and publish requires both. A
  re-upload gets a new id; an overwrite keeps the id but changes the version (confirm both on
  hosted Storage).
- Publish locks each referenced `storage.objects` row while it checks it.
- **The editor stops deleting superseded photos** for the pilot. Old objects stay private to the
  owner and are removed at account deletion.

**Retired paths are never reused.** Publish records every path it publishes in
`published_media_paths` (no client grants), and a restrictive insert policy on `storage.objects`
refuses a recorded path. Otherwise a still-valid download URL for a withdrawn photo would serve
whatever was uploaded there next.

**Open gate: signed upload URLs.** Storage checks a signed upload URL when it is issued, not when
it is used. With one issued in advance an owner can **overwrite** a photo after publishing it, or
**recreate** a retired path after its object is deleted. No RLS policy closes either. Before M1,
test on the non-production project whether a trigger on `storage.objects` may be created that
refuses both: any insert at a recorded path, and any change to a referenced or recorded object.
Include the race where an overwrite passes the trigger before the draft first references the
photo and commits after the preview or the publish. The same trigger should refuse any write,
at completion, into the folder of a revoked or deleted owner, which account deletion relies on.
If it cannot, the founders must either accept the exposure or require privileged server-side
copies of published photos. It is a signed-in owner deliberately changing their own photo,
including for holders of older URLs after revocation; it gives no access to anyone else's data.

Also residual: a delete that passed its policy check before the photo was referenced can finish
after publish and leave a missing image.

## What unpublish and publish do not guarantee

- **Unpublish removes the page, not photo URLs already issued.** See below.
- **Photo metadata stripping is client-side.** A direct upload can carry EXIF and still pass
  publish. This is already accepted for the pilot; publishing does not change it.
- **"18+" is self-attested**, and an invitation does not change that. See Pilot invitations.

## Unpublishing is not revoking a photo URL

| Action | Page | New signed URLs for the public | URLs already issued |
| --- | --- | --- | --- |
| Unpublish | gone at once | refused | **keep working until they expire** |
| Delete the photo object | photo missing | impossible | should stop working; CDN behavior unverified |

The app requests one-hour URLs, but the requester chooses the lifetime. Live testing accepted
seven days (`NOW.md`), and no upper limit has been established. Anyone who saw a published page
could have requested a long one.

**Recommended pilot policy**

- Product wording says Unpublish hides the page. It does not promise that photo links stop.
- To withdraw a photo itself: unpublish, save the draft without it, then delete the object. The
  delete rule above requires that order. A founder can delete from the dashboard when urgent.
  Keeping the picture means uploading it again under a new path.
- Before the pilot, on the non-production project: issue a long URL, delete the object, and
  record when the URL stops working, both before and after its expiry. A CDN may serve a cached
  response after either.

**Exposure that remains:** long-lived URLs between publish and deletion; any CDN delay; and
copies already downloaded, screenshotted or cached by link previews, which nothing can recall.
Serving public photos through the application would only fix the first if anonymous Storage
reads were also removed, which needs a privileged server key the app does not have today.

## Pilot invitations

An invitation says **a founder admitted this email address**. It is not proof of age or identity.
"18+" stays self-attested; any age check a founder makes when inviting is a human process that
the system cannot verify, and the product must not call anyone "age verified".

**Table `pilot_invites`:** `email` (primary key, stored lower-case and trimmed),
`owner_user_id` (unique, nullable, references `auth.users` on delete cascade), `revoked_at`,
`created_at`. RLS enabled with no policies; no grants to `anon` or `authenticated`. Founders add
rows in the dashboard. Addresses never go in a migration or this repository.

**Ships inside M1, not before it.** While owners can still write the live row directly, a write
already in flight could commit after a revocation, and the RLS predicates would not stop it. In
M1 publish is the only path, and it locks the invite row.

**Claiming.** M1 replaces `initialize_adult_participation()` so that, before it
creates anything, it binds the caller's **confirmed** Auth email to an unrevoked, unclaimed
invite, and otherwise returns `refused`. After that the check is by user id.

**Enforcement.** `participation_allows_retention()` and `participation_allows_publication()` are
replaced to also require a claimed, unrevoked invite. The Phase 1b policies, the draft table and
Storage writes inherit it. Publish locks the invite row (`for share`) **before** the draft and
live rows.

**Revocation** is atomic: a trigger on revoking or deleting a claimed invite unpublishes that
owner's row in the same transaction, taking the invite lock first, then the live row. Reading,
deleting and unpublishing stay ungated.

**Fencing writes in flight.** The predicates see a snapshot, so a write that began before a
revocation could commit after it. A `before insert or update` trigger on the draft table, and
`before insert` on the live table, therefore locks the owner's invite row (`for share`) and
refuses if it is missing or revoked. It is `security definer`, since owners have no grant on
invitations. Revocation waits for those writes, and later writes see it.

**Limits.** Anyone can still request a sign-in code and create an Auth account; they just cannot
store or publish. The app needs a plain "not invited" state, and `participation_status()` must not
report a revoked invite as approved. Account deletion must remove the invite row.

## RLS

Drafts, matching the profile table:

- `revoke all` from `anon` and `authenticated`, then grant `select, insert, update, delete` to
  `authenticated`. Nothing for `anon`.
- Permissive owner policies for each operation; `update` has both `using` and `with check`.
- Restrictive `participation_allows_retention()` on `insert` and `update`. `select` and `delete`
  stay ungated.

Live row, in M1: `revoke update` from `authenticated`, and a restrictive insert policy requiring
`is_published = false`. `delete` stays: it only reduces exposure, and account deletion needs it.

Draft media needs no read-policy change: non-owners can read only a *published* row's hero.

## Application behavior

- **Autosave:** debounced, one request in flight, full draft with the expected revision. On
  conflict, stop and ask the athlete to reload. On an unknown outcome, reread and compare.
  Nothing is stored in the browser.
- **Draft creation:** on first edit, copied from the live row through the athlete's own session,
  so the retention gate applies. No SQL backfill.
- **Discard changes:** overwrite the draft from the live row as a normal revisioned save.
- **Preview:** an owner-only, `noindex` route that reads the draft and renders it through the
  public view, passing public fields only.
- **Publish review shows everything the public API will return.** The RPC returns `bio` and
  `highlight_links` whether or not a design hides Story or Film. When M3 lets design hide
  sections, the RPC must omit hidden data, not leave it to the renderer.
- **Onboarding:** still creates the unpublished live row, which reserves the slug.

## Migrations and rollout

**Blocker.** Four guardian migrations (`20261013000001`, `20261014000001`–`3`) are recorded as
not in production. `supabase db push` applies every file a database lacks, and an earlier
timestamp does not change that. Manual SQL and ledger repair are ruled out.

**What the evidence does and does not show**

| Source | Says | Limit |
| --- | --- | --- |
| `NOW.md`, `RUNBOOK-phase2-acceptance.md` | production holds 11 migrations; acceptance SQL never run | dated October 2026; not re-checked |
| Any non-production database | nothing recorded either way | **their state is unknown** |
| Work not pushed to GitHub | not inspected | may hold migrations that collide or depend |

Before choosing, a founder runs the read-only `supabase migration list` against **every**
persistent project and records the result, and checks unpushed work for migration files.

| Option | What it means |
| --- | --- |
| A. Finish guardian first | Clear the gates in `RUNBOOK-phase2-acceptance.md`. It requires stopping after the volatility migration for a schema-cache reload and hosted checks **before** arming; one full push would skip that stop. |
| **B. Move guardian files aside (preferred, if the check is clean)** | A reviewed PR moves the four out of `supabase/migrations/` unchanged; they return with newer timestamps, same order, arming last. Contract scripts pinning their paths change in the same PR. Ruled out if **any** persistent database has one applied. |

A **new, disposable** project needs neither option: every file can be pushed to it. The guardian
SQL has no recorded execution, so that push may fail on it.

Then:

| Step | Content |
| --- | --- |
| App code | editor saves drafts; preview; Publish Changes; no superseded-media deletion; deletion tooling. Merged, not deployed |
| M1 (**one migration, one transaction**) | drafts table, invitations, policies, triggers, live-row columns, publish function, retired-path record, **and** revoke live-row `update`, the insert restriction and the Storage policy changes |
| Verify | runtime acceptance on a non-production database, then production checks |
| M3, later | RPC returns published design |

One transaction, so publish never exists beside the old write path. The database API is reachable
even with no deployed app, so verify current row and object counts at cutover, not from a dated
record. Signed upload URLs issued earlier may still overwrite; wait out their lifetime before the
first pilot publish. The app has not been deployed; if that changes, this needs a feature gate and
a way to retire old clients.

M3 **widens the public projection** and needs its own approval. It must drop and recreate the RPC
in one transaction (a `returns table` cannot be replaced), restore grants, change the app and
contract pins together, and return only known design keys.

**Cutover baseline.** M1 starts by taking an exclusive lock on `athlete_profiles`, then
unpublishes every row without a claimed invite, which at that moment is every row. The recorded
pilot data is zero rows; if it is not, stop and decide first.

**Rollback** is a new migration that freezes publishing: turn `publishing_switch` off (the update
waits for publishes holding it `for share`), revoke execute on publish, and **keep** the revoked
grant and the Storage restrictions. `publishing_switch` has no client grants. Published pages stay as they are and unpublish
still works. If direct editing must ever be restored, the same migration must add a restrictive
policy refusing any direct update that leaves `is_published` true; unpublishing rows alone is not
enough, because owners could publish them again. Never edit an applied migration.

## Account deletion

- `scripts/delete-athlete-account.mjs` unpublishes with a direct `PATCH`. It must call
  `unpublish_own_profile()` and keep its owner and anonymous verification. Worth doing now: the
  Phase 1b retention policy already makes the `PATCH` match no rows for an owner without approved
  participation.
- **Fence first.** Revoke the invite. That unpublishes and stops new drafts, uploads and signed
  upload URLs, from any session.
- **Then drain.** A signed upload URL issued earlier still works, and a request accepted before it
  expires can finish later. A URL request already past its permission check can also be issued
  just after revocation. So count the hosted lifetime (confirm it) from the latest possible
  issuance, the revocation plus the request timeout, then allow for in-flight uploads.
  **Gate before M1:** either the Storage trigger above refuses late writes at completion, or
  hard upper bounds on late issuance and upload completion are established and recorded. Without
  one of the two, an empty scan cannot show that nothing will still arrive.
- **Retired path records** hold the owner's id. Keep them until the drain and final scan are done,
  so the paths stay blocked, then remove them after the Auth user is gone. No credential can write
  that folder by then.
- **Then purge:** delete the draft, delete media, delete the live row, delete the invite row,
  remove the Auth user. The draft goes before media or its photos cannot be deleted.
- Verify by the bound Auth UID, including draft absence and a final empty scan. The cascade is a
  backstop only.

## Required tests

Static contract tests in CI for the SQL, plus runtime acceptance on a real database.

- `anon` and another athlete cannot read, write or publish a draft.
- A second account calling publish with the first account's real ids and revisions changes nothing.
- A draft save leaves the public RPC result and public media access unchanged.
- Two concurrent saves: exactly one succeeds. Stale, skipped and omitted revisions are rejected.
- Caller-supplied `id`, `draft_id` and `revision` are ignored on insert.
- Publish with a stale, null or recreated-row argument changes nothing, including after unpublish.
- Publish is refused for: no participation row, minor, revoked, deleted Auth user.
- A failed publish (taken or reserved slug, missing or foreign media) leaves the old page intact.
- Extra `highlight_links` keys never reach the public RPC.
- Unpublish works in every participation state.
- A photo referenced by a draft or published row cannot be deleted or overwritten; a draft photo
  is not publicly readable.
- Invalid design values, including nested ones, are refused on both tables.
- The public RPC still returns exactly 18 columns.
- Direct `update` of the live row is refused.
- Publish review lists every field the public RPC returns.
- Account deletion removes the draft, its media and the invite row.
- No invite, unconfirmed email, someone else's claimed invite or a revoked invite: no
  participation row, upload, draft write or publish.
- Revoking an invite unpublishes in the same transaction, including while a publish is running.
- A path that was ever published cannot be uploaded to again.
- A signed upload URL issued in advance cannot change a published photo or recreate a retired
  path, or the founders have recorded that they accept it.
- A draft write that races a revocation does not commit after it.
- A publish already in flight does not commit after a rollback freeze.

There is no local Postgres here, so runtime acceptance needs a disposable non-production project.

## Implementation sequence

Each step is its own PR or founder action, and stops if the one before it fails.

1. Fix the deletion script's unpublish call. No database change.
2. Founder: create a disposable non-production project; run the migration-list check.
3. Sequencing PR (option B) or guardian completion (option A).
4. Test the Storage trigger and photo URL behavior on non-production; decide the open gate.
5. App code for drafts, preview, publish and the "not invited" state. Merged, not deployed.
6. **M1**, including invitations, accepted on non-production.
7. Production M1, then deploy and invite the first athlete.

## Founder decisions needed before SQL

1. Who writes the SQL and contract scripts. This repository's Claude settings deny edits under
   `supabase/**` and to several of those scripts.
2. A disposable non-production project, and the migration-list results.
3. Migration ordering: A or B, after seeing those results.
4. Invitations as designed above, including that they do not verify age.
5. The `security definer` publish function, the revoked `update` grant and both Storage policy
   changes.
6. The photo URL policy above, and keeping removed photos until account deletion.
7. If the Storage trigger is not possible: accept the signed-overwrite exposure or not.
