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
p_live_revision bigint, p_hero_object_id uuid, p_profile_object_id uuid)`, `security definer`,
`set search_path = ''`. It takes no user id.

**It bypasses RLS, so it must restate every rule RLS was enforcing.** In one transaction:

1. `v_uid := auth.uid()`; refuse if null. Refuse any null argument, except an object id whose
   draft path is null.
2. Lock, `for update`, the draft row **where `owner_user_id = v_uid`**, then the live row **where
   `owner_user_id = v_uid`**. Refuse if either is missing.
3. Compare the identity and revision arguments with `is distinct from`; raise `PT409` on any
   mismatch.
4. Require `participation_allows_retention()` **and** `participation_allows_publication()`.
5. For each non-null media path: exactly three segments; first `v_uid`, second the right slot;
   an object with that name exists **in bucket `athlete-media`**, and its `storage.objects.id`
   is the one passed in; raise `PT409` otherwise.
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
  reads each object's id **before** loading its bytes and publish requires the same id. A
  re-upload gets a new id.
- Publish locks each referenced `storage.objects` row while it checks it.
- **The editor stops deleting superseded photos** for the pilot. Old objects stay private to the
  owner and are removed at account deletion.

Residual, affecting only the owner's own page: a delete that passed its policy check before the
photo was referenced can finish after publish and leave a missing image; and reusing a formerly
public path lets a still-valid signed URL serve the new bytes.

## What unpublish and publish do not guarantee

- **Unpublish removes the page immediately, not every photo URL.** The app requests one-hour
  signed URLs, but Storage accepted seven-day lifetimes in live testing (`NOW.md`), and anyone
  who can read a published hero can request their own. Unpublishing stops new signing only.
  Closing this means serving public media through the application.
- **Photo metadata stripping is client-side.** A direct upload can carry EXIF and still pass
  publish. This is already accepted for the pilot; publishing does not change it.
- **"18+" is self-attested.** `initialize_adult_participation()` accepts any signed-in account
  with no participation row. The age screen is in the app, not the database. For an invite-only
  pilot, either accept that explicitly or add a database-side invite allow-list.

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

**Blocker.** Four guardian migrations are unapplied (`20261013000001`, `20261014000001`–`3`).
`supabase db push` applies every unapplied file, and an earlier timestamp does not change that.
Manual SQL and ledger repair are ruled out.

| Option | What it means |
| --- | --- |
| A. Finish guardian first | Clear the gates in `RUNBOOK-phase2-acceptance.md`. It requires stopping after the volatility migration for a schema-cache reload and hosted checks **before** arming; one full push would skip that stop. |
| **B. Move guardian files aside (recommended)** | A reviewed PR moves the four out of `supabase/migrations/` unchanged; they return with newer timestamps, same order, arming last. First confirm **every** persistent database (production and any staging) has none of them applied. Contract scripts pinning their paths change in the same PR. |

Then:

| Step | Content |
| --- | --- |
| App code | editor saves drafts; preview; Publish Changes; no superseded-media deletion; deletion tooling. Merged, not deployed |
| M1 (**one migration, one transaction**) | drafts table, policies, triggers, live-row columns, publish function, **and** revoke live-row `update`, the insert restriction and both Storage policy changes |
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

**Rollback** is a new migration: revoke execute on publish, restore the `update` grant and the
previous Storage policies, then redeploy the previous app. Never edit an applied migration.

## Account deletion

- `scripts/delete-athlete-account.mjs` unpublishes with a direct `PATCH`. It must call
  `unpublish_own_profile()` and keep its owner and anonymous verification. Worth doing now: the
  Phase 1b retention policy already makes the `PATCH` match no rows for an owner without approved
  participation.
- New order: unpublish, **delete the draft**, delete media, delete the live row, remove the Auth
  user. The draft must go first or its photos cannot be deleted. Include its absence in the final
  proof. The cascade is a backstop only.
- A signed upload URL is checked when issued, and a request accepted before it expires can finish
  later. Keep the deletion open until the lifetime has passed and in-flight uploads have drained,
  then require a final empty scan (confirm the hosted lifetime).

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
- Account deletion removes the draft and its media.

There is no local Postgres here, so runtime acceptance needs a disposable non-production project.

## Open decisions

1. Migration ordering: option A or B.
2. Approve this shape, including a `security definer` publish function.
3. Approve M1's revoked grant and Storage policy changes.
4. Keep superseded and removed photos until account deletion, for the pilot.
5. Accept that issued photo URLs outlive unpublish, or serve media through the app.
6. Accept self-attested 18+, or add a database invite allow-list.
7. A non-production database for acceptance.
8. Who writes the SQL: this repository's Claude settings deny edits under `supabase/**` and to
   several contract scripts.
