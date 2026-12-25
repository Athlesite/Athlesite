# M1 specification: private drafts, invitations and publishing

Status: **specification. Nothing is deployed or approved for deployment.** The field checks of
section 6 exist as development SQL outside the migrations folder (section 13).
Rationale and founder decisions are in [`private-draft-publish.md`](private-draft-publish.md).
Where the two differ, this file governs.

**Amended 2026-12-22** with what both founders approved that day, and again after the founder review of pull request #54.
Section 15 lists every change. Amending it deploys,
builds and enables nothing.

**Hosted testing, 2026-12-14** (disposable Free project; full record in `docs/proposals/h0-h1-results.md`, PR #42):

| Gate | Result |
| --- | --- |
| H0 | **CONDITIONAL.** Image resizing, GraphQL and renewal of the publisher's credential (H0-15) are open |
| H1 | **CONDITIONAL.** Image resizing untested |
| H0-14, revoked signing key refused | **PASS for the requests sent**, after one inconclusive run. Not a guarantee for every server or cache |
| H0-15 | **UNRESOLVED** |
| H1-D, H1-R, H2 to H6 | **Not run.** Draft photo security is untested |

Earlier runs failed and led to the signed-links-only rule. None of this approves production.

## 1. Invariants

| Id | Must always hold |
| --- | --- |
| I1 | The public sees only what the last successful commit wrote; a failed or partial publish changes nothing |
| I2 | No client role can create, change or delete a published photo |
| I3 | Draft content, design and photos are readable only by their owner; no shareable link to them can be made |
| I4 | After a revocation or opened deletion commits, no draft save, claim or publish commits |
| I5 | Unpublish always works and needs neither eligibility, Storage nor the publisher |
| I6 | Publish commits exactly the reviewed revisions and photo bytes, as verified by the publisher |
| I7 | An account deletion is not closed until the Auth user is gone and every folder is proven empty after the drain |
| I8 | The public RPC returns its 18 columns and nothing more |

## 2. Storage buckets

All three are private, 5 MB, JPEG/PNG/WebP.

| Bucket | Client policies after M1 |
| --- | --- |
| `athlete-media-drafts` (new) | **none in M1: no athlete access**. See "Draft Storage is closed until proven" |
| `athlete-media-published` (new) | **no write policy**; `anon` and `authenticated` may make a signed link to one exactly named object when `is_publicly_referenced_media(name)`. No direct download, no file details, no listing |
| `athlete-media` (legacy, quarantined) | owner select and delete only; drop its public read, insert and update policies |

A new draft bucket means URLs and upload tokens issued before M1 cannot address anything the app
reads. The existing Phase 1b Storage policies name only the legacy bucket, so the draft bucket
needs its own restrictive policies.

**Listing.** A plain select policy also permits listing, which would let anyone enumerate the
published athletes' paths. The public policy must be limited to the sign operation
(Storage's operation helper in the policy). Direct download is not allowed, because hosted Storage gives it the same
operation name as reading a file's details, and not the name it documents (seen 2026-12-14). Opening a signed link does
not ask the policy again, and whoever makes a link chooses how long it lasts, possibly years. So unpublishing stops new links
only. Old ones end at their own expiry. To end all links to one photo sooner,
its file must be gone for good (section 8); revoking the link-signing key is documented to end every link in the project. Cached copies may
outlast any of these. Details, and what the
publisher and the Studio must do about it: `published-photo-links.md` (PR #42). This is gate H1; if it cannot be done, the founders
decide whether to accept enumeration before M1.

**The publisher identity** (section 7) has, on the published bucket only:

- insert only where `publisher_may_insert(name)`: a `pending`, unexpired record has that exact
  destination and its owner is still eligible;
- delete only where `publisher_may_delete(name)`: the object's record is `retired` or `abandoned`
  and no published row names it;
- select only where `publisher_may_delete(name)`, for cleanup, and never signing; no update. It
  cannot read or sign an uncommitted or live copy.

It has nothing on the draft buckets: draft photos are read with the athlete's own token. So a
leaked scoped token cannot overwrite, read or delete a live photo. It never issues signed uploads;
whether issuance can be denied to it is part of H1.

### Draft Storage is closed until proven

**No athlete access to draft Storage may be granted until hosted tests prove that draft objects
cannot be publicly listed, downloaded or shared through unauthorized URLs. If those tests fail,
draft Storage access remains disabled.**

M1 creates the bucket private and with **no policy and no grant for any role**. Access is added by
a separate, later migration (M1b), applied to production only after H1-D and the rollback rehearsal
H1-R pass on the non-production project with exactly the policies M1b contains. The intended policies are
(amended 2026-12-22):

- **Insert**: the owner only, at exactly `{uid}/hero/{file}` or `{uid}/profile/{file}`. No nested folders. `{file}`
  follows the file name rule of section 6. Also **restrictive** `participation_allows_retention()`.
- **Update**: none, for anyone. So replacing a photo means uploading a new file name.
- **Delete**: the owner, anywhere in their own `{uid}/`, so that everything there can be cleaned up.
- **Read**: the owner, by authenticated download only, plus the read access that deleting turns out to need and no
  more. Never signing: no signed link to a draft photo exists, for its owner either.

The policies must name the operations the hosted service really sends, which H1-D finds out first. The
published-photo policy must not be reused.

H1-D must show, with those policies in place, that each of these is refused:

- listing, downloading or getting any URL as `anon` or as another athlete, through every read
  endpoint (public, authenticated, signed, image transformation);
- creating a signed download URL, **by the owner too**, one object or in bulk;
- creating a signed upload URL by anyone, and using one to overwrite or recreate a draft;
- copying or moving a draft into any bucket or path the caller could not already read it from;
- **by the owner too**: replacing a photo, uploading over one (`upsert`), and moving or copying a file over one;
- uploading, moving or copying to anywhere but the two exact folders: `{uid}/` itself, a nested folder, another folder
  name, or another athlete's;
- any of the above by the publisher identity.

and that the owner's authenticated download, upload of a new file and delete work, and that upload stops working
when eligibility is revoked. It records the exact operation name the service sends for each of these, because the policies
rest on them.

**Permission changes.** Any later change to this bucket's settings (including its public flag), a
policy or grant that can reach it, a role that holds one, or the Storage operation helper the
policies rely on, reruns H1-D on non-production before it reaches production. A static check in CI
fails on any policy naming this bucket that is not in the reviewed list.

**On failure**, before the grant: do not apply M1b. After it: run the rollback below.

### Draft Storage rollback

Removing policies is not enough: a bucket set to public serves downloads whatever the policies say,
and links already issued are not checked against policies again. The rollback migration (M1b-R) is
written, reviewed and rehearsed on non-production **before M1b reaches production** (gate H1-R).

It runs when H1-D fails, when the bucket is found public or reachable through an unreviewed policy
or grant, when someone obtains a link they should not have, or when the checks cannot be completed.

1. **Contain.** `set_publishing(false)`. If the bucket is public, make it private in the dashboard
   at once, without waiting for the migration.
2. **Restore the closed state**, in one transaction:
   - settings: `public = false`, and the size and file type limits of M1;
   - policies: drop every policy M1b added, and add one **restrictive** policy refusing this bucket
     to `anon`, `authenticated` and the publisher role for every operation. It also overrides a
     permissive policy that does not name the bucket;
   - grants: revoke every grant and role membership M1b added, and `EXECUTE` on any helper only its
     policies used. Table grants on `storage.objects` belong to Supabase and cover all buckets, so
     the closed state rests on row-level security and this policy, not on them.
3. **Read back** the bucket settings, policies, grants and role memberships, and compare them with
   the reviewed closed state. Run H1-D's refusals again; the owner is now refused too.
4. **Outstanding upload links.** One issued earlier can still write or recreate an object. Wait out
   the upload drain of section 9, step 2, counted from the commit of step 2 here. No bound
   established means the drain has not ended.
5. **Outstanding download links.** Delete the affected objects: those a link may exist for, or the
   whole bucket if that cannot be established. This destroys athletes' draft photos, so a founder
   approves it and does it in the dashboard, since no app role can. After the drain, list again and
   repeat until a check made after the drain finds none of them.
6. **Test old links.** Links of every kind issued before the rollback (signed, public and
   transformed) must fail when fetched cold, from a previously cached URL, and after a download that
   was in flight has ended. Copies already downloaded cannot be recalled.

**Access is declared disabled only when steps 3 to 6 have all passed, with recorded results.** Until
then the incident stays open. A missing or inconclusive result counts as a failure.

Afterwards athlete access **stays disabled**, and publishing stays off, until a founder approves a
new migration that has passed H1-D and H1-R. Time passing does not reopen it. Meanwhile unpublish
works as usual, and the founder deletes draft photos on an athlete's request or for an account
deletion, because the owner no longer can.

Until M1b is applied, no athlete can upload a draft photo and **publishing stays switched off**.

Draft paths are `{uid}/hero/{file}` and `{uid}/profile/{file}`. Published paths are
`{uid}/hero/{random}.{ext}`, generated by the database and never reused.

## 3. Tables and grants

`athlete_profile_drafts`: `owner_user_id` (primary key, `auth.users`, cascade), `draft_id`,
`revision`, the fields of section 6, `design_settings_version`, timestamps.

`athlete_profiles` gains: `design_settings`, `design_settings_version`, `revision`,
`hero_source_path`, `hero_source_sha256`, and `published_at`, which **only `commit_publication` sets**. An update trigger sets `revision = old.revision + 1`;
an insert trigger sets `revision = 1` and assigns `id`. `hero_photo_path` now names a published
object.

| Table | Columns |
| --- | --- |
| `pilot_invites` | `email` (key, lower-case, trimmed), `owner_user_id` (unique, nullable, no foreign key), `revoked_at`, `created_at` |
| `account_deletions` | `owner_user_id` (key, no foreign key), `opened_at`, `closed_at` |
| `publishing_switch` | one row: `enabled` (starts false), `generation`; every switch-off increments `generation` |
| `private.deletion_addresses` | `owner_user_id`, `email` (key together, no foreign keys): every address each deletion shut out |
| `private.project_state` | one row: `state` (`normal` or `cutover`, starts as `cutover`), `label`, `started_at` |
| `published_media` | `id`, `owner_user_id` (no foreign key), `source_path`, `sha256`, `destination_path` (unique), draft id and revision, live id and revision, `generation`, `state`, `created_at`, `expires_at`, `purge_after` |

**Grants, explicit for every table, with RLS enabled on all of them.** Each starts with
`revoke all` from `anon`, `authenticated` and the publisher role.

| Table | `authenticated` | Policies |
| --- | --- | --- |
| `athlete_profiles` | `select`, `delete` only. **M1 revokes the existing `insert` and `update`**; without that an owner bypasses the switch and the publisher | owner rows |
| `athlete_profile_drafts` | `select`, `delete` only | owner rows |
| the six tables above | nothing | none |

All writes to the two profile tables go through the functions below. The publisher role has no
table grants at all.

Both profile tables carry the size checks of section 6 as constraints.

## 4. Locks

Order, skipping what is not needed: `private.project_state` → `publishing_switch` (share) → **owner lock** → invite row →
participation row → draft → live row → `published_media` rows.

The **owner lock** is `pg_advisory_xact_lock(<athlesite namespace>, hashtext(uid))`, taken
exclusively by every function below that touches more than one of an owner's rows. One owner's
operations therefore run one at a time, with or without the rows existing yet. No function takes
two owner locks, and none locks `storage.objects`. All functions are `volatile` at
`READ COMMITTED`, so reads after a lock see what committed while waiting.

`unpublish_own_profile()` and owner deletes do **not** take the owner lock. So the owner lock does
not protect the live row against them: any function that decides something from the draft or live
row first locks that row `for update`, draft before live, and only then checks ids and revisions.

**Project state.** Opening a deletion locks the row `for share`, before the owner lock. Starting, checking or ending a cutover
locks it `for update` and takes no owner lock. Drafts, publishing and unpublishing do not read it.

## 5. Functions

Owner `postgres`, `set search_path = ''`, references schema-qualified, `EXECUTE` revoked from
`public`, `anon`, `authenticated` and `service_role` before the grants shown.

| Function | Executor | Contract |
| --- | --- | --- |
| `private.owner_eligible(uid)` | none | Auth user exists, claimed unrevoked invite, no open deletion, adult and approved |
| `participation_allows_retention()`, `_publication()` (**both replaced**) | `authenticated` | `private.owner_eligible(auth.uid())`. Existing Phase 1b policies call these, so invites and deletions bind them too |
| `participation_status()` (replaced) | `authenticated` | below |
| `initialize_adult_participation(versions)` (replaced) | `authenticated` | claim and attest, below |
| `record_acceptance_bundle(versions)` (replaced) | `authenticated` | owner lock; refused unless eligible; a bundle ever accepted before stays a no-op |
| `create_profile_draft(p_fields jsonb)` | `authenticated` | below |
| `save_profile_draft(p_draft_id, p_expected_revision, p_changes jsonb)` | `authenticated` | below |
| `begin_publication(p_draft_id, p_draft_revision, p_live_id, p_live_revision, p_hero_sha256)` | `authenticated` | section 7 |
| `commit_publication(p_publication_id, p_owner)` | publisher role | section 7 |
| `sweep_owners()`, `sweep_list(p_owner)`, `sweep_mark(p_publication_id)` | publisher role | section 8 |
| `publisher_may_insert(name)`, `publisher_may_delete(name)` | publisher role | boolean, section 2 |
| `unpublish_own_profile()` (unchanged) | `authenticated` | one row |
| `is_publicly_referenced_media(name)` (replaced) | `anon`, `authenticated` | true only when a published row names exactly this object in its owner's `hero/` folder |
| `revoke_pilot_invite(email)`, `open_account_deletion(uid)`, `close_account_deletion(uid)`, `set_publishing(bool)` | none (founder, SQL editor) | section 9 |

**Adults only during the 18+ pilot (founder decision, 2026-12-13).** Creating and saving a draft
require an approved **adult** participation record. This is narrower than today's rule: Phase 1b lets
an approved minor store a profile, though not publish it, and replacing
`participation_allows_retention()` removes that. It affects no one in production today, because
nothing on `main` can create a minor's record. It is a limit of this pilot, **not a permanent restriction on minors**.

*Guardian compatibility, future work.* Before any approved minor uses the product, a reviewed forward
migration must let `private.owner_eligible` distinguish storing from publishing again, and decide how
guardian approval, invitations and account deletion combine. Any guardian migration that replaces a
function M1 also replaces must be reviewed against M1 first, because the later one wins.

**Claim and attest**, one transaction: owner lock; find the invite already claimed by `auth.uid()`,
else lock (`for update`) the unclaimed invite for the **confirmed** email now in `auth.users`,
normalized as stored. The email is the one read inside this transaction; a change committing later
has no effect. None, revoked, or an open deletion: `refused`. A participation row that is not
adult-approved: `refused`, **nothing claimed**. Otherwise set the invite's owner if unset, then
create participation and its event. A retry returns the existing result codes.

`participation_status()` distinguishes `not_invited` from an unclaimed invite waiting to be
claimed. An open deletion or revoked invite takes precedence over every other status.

**Invite edits.** Only the claim sets `owner_user_id`; a trigger makes it and the email of a
claimed row immutable, and refuses direct update of `revoked_at` or delete on a claimed invite, so
revocation goes through the function, which takes the locks in order. The trigger lets those
changes through only when a transaction-local marker is set, which `revoke_pilot_invite`,
`open_account_deletion` and `close_account_deletion` set themselves. Unclaimed rows are otherwise
edited freely in the dashboard. `revoke_pilot_invite` reads the owner, takes the owner lock, locks
the row, and raises a retry if the owner changed.

**Create**: owner lock, eligibility; lock the draft if present, then the live row if present; then
insert what is missing: the unpublished live row (reserving the slug) and the draft. `p_fields`
holds every key of section 6 and passes every rule there, **including slug format and reserved
names**, before anything is inserted. A draft rebuilt from an existing live row takes
`hero_source_path` if that object still exists, else null, and a null profile photo. Calling it
again changes nothing.

**Save**: owner lock, eligibility; lock the draft; require owner, `draft_id` and revision to
match, else `PT409`. `p_changes` is a **non-empty subset** of the section 6 keys; each supplied
value passes its rule and only those columns are written, with `revision + 1`. A field not
supplied is not revalidated, so one value that no longer passes a rule cannot block other edits.

Errors: `PT409` stale; `42501` not eligible; `23514` invalid field; `23505` slug taken.

## 6. Draft fields

The allow-list, and the rules the database must apply. `src/lib/draft-fields.ts` (merged, PR #43) is
the same contract in the application; a shared set of accept and reject cases tests both. It is not
enforcement, since the athlete's browser runs it. **Where the two cannot match exactly, the database
is the stricter one**, and `db/m1/README.md` (PR #45) lists every difference.

The application accepts athlete input only as JSON text and sends the **checked result**, never the
original text: the `value` of `validateDraftFields` as `p_fields`, the `changes` of
`applyDraftPatch` as `p_changes`. Input must not be built from non-finite numbers, which JSON writes
as `null` and would clear a field.

Text is measured in characters; NUL and unpaired surrogates are refused. JSON sizes are
`octet_length(value::text)` of the `jsonb`.

| Keys | Type and rule |
| --- | --- |
| `slug` | existing format and reserved-name rules |
| `first_name`, `last_name`, `sport`, `position`, `class_year`, `school_or_team`, `city`, `state`, `recruiting_contact`, `recruiting_notes`, `social_instagram`, `social_twitter`, `social_tiktok`, `social_hudl`, `social_youtube`, `social_website`, `nil_contact`, `nil_interests` | string, at most 500; not null |
| `bio` | string, at most 5,000; not null |
| `height_in` | null, 0, or a whole number 12 to 108 |
| `weight_lb` | null, 0, or a whole number 20 to 800 |
| `hero_photo_position_x`, `_y` | number 0 to 1 |
| `hero_photo_zoom` | number 1 to 1.8 |
| `hero_photo_path`, `profile_photo_path` | null, or at most 500 characters of `{auth.uid()}/{matching slot}/{file}`, `file` of `A-Za-z0-9._-` and not `.` or `..` |
| `highlight_links` | array of exactly `{label, url}` strings, at most 16,384 bytes |
| `recruiting_status` | `open`, `not_open` or `undecided` |
| `nil_open` | boolean |
| `design_settings` | object under 4,096 bytes matching `src/lib/design-settings.ts` (keys and per-look values). The database takes only the **complete** value, every key including every `layout` key, with the accent in upper case. The application turns `{}` (all defaults) and partial changes into that before sending. With `07` (unaccepted): a value without `motion` or `layout.shade`, stored before they existed, is also taken, and `order` is null or names every section |

**Highlight URL:** stored without surrounding whitespace, and either empty, `https://…`, or a
YouTube form the profile page embeds (also without a scheme or with `http`), which is never used
as a link destination. The application and the database apply the same explicit rule (PR #45): plain
host names only, refusing what only a URL parser could judge, such as a user name, an IP address or an
international name.

Zero height or weight means "not shown", as today. A caller can never set owner, ids, `revision`,
`design_settings_version`, timestamps or `is_published`. An unknown key is refused.

**Autosave.** The editor sends the `changes` returned by `applyDraftPatch` and keeps refused edits
pending, so a half-typed field does not discard others. A patch changing the look applies its
palette, type and cover with it or not at all.

## 7. Publisher

A server process, **hosting not yet approved** (see the proposal). Request body: the five
`begin_publication` arguments. It never accepts a uid, path or bucket.

The order is always begin, then this trusted publisher, then commit. Publishing is **off by default**.

1. Verify the caller's token; keep that uid.
2. `begin_publication` **as the caller**: switch on; eligible; lock draft then live; ids and
   revisions match (`is distinct from`, nulls refused); **the whole draft passes section 6**; hero
   path is `{uid}/hero/…`; hash present exactly when there is a hero, as 64 lower-case hex digits.
   At most 20 accepted begins per owner in the past hour, counting every record whatever its
   state. Earlier `pending` records become `abandoned`. Insert a `pending` record with the current
   `generation`, `expires_at`, and `purge_after = expires_at + upload completion bound`. With a
   hero the database generates the destination, its extension taken from `jpg`, `png` or `webp`.
3. With a hero: read the source **as the caller**; check size, that the leading bytes match the
   extension, and that SHA-256 equals the record; upload **those bytes**, `upsert: false`.
   **No upload, first attempt or retry, starts after `expires_at`**, and client-library automatic
   retries are off.
4. `commit_publication` with the publisher identity and the verified uid. Take the locks in order,
   including draft then live `for update`; **then** check, using the current clock: switch on and
   `generation` unchanged; eligible; record is this owner's, `pending`, unexpired; draft and live
   ids and revisions unchanged; slug rules; destination object exists. Update the live row
   `where id and revision` match and require exactly one row: content and design, `highlight_links`
   rebuilt as `{label, url}`, `hero_photo_path`, `hero_source_path`, `hero_source_sha256`,
   `is_published = true`, `published_at`. Record `live`, earlier live records `retired`. The Film and Story of
   a page that hides them are left out **on the server**, so they never reach the public read; hiding them in the page
   is not enough. A page that hides Details leaves out height and weight the same way.

**What a page needs** (founder decisions, 2026-12-22): a first name, which a draft may still lack. And the username it was
first published with, for the pilot, also while it is unpublished.

**Founder policy of 2026-12-23** (`DECISIONS.md`): that username belongs to the account for as long as the account exists. Deleting the
page does not free it. **Not decided:** whether a founder can correct it, with a record; nothing does today. What a complete account deletion does with it is decided
separately. **Until they decide, `04` keeps every published username, and nothing corrects or frees one.**

Replaying a committed record changes nothing and says whether that snapshot is **still published**
or has since been unpublished or replaced. A publish without a hero has no record destination and
skips step 3.

**Expiry.** An attempt is valid for 15 minutes, **provisional until H3 is accepted**. Both founders, 2026-12-22: "The attempt must be unexpired at the final check, made with clock_timestamp()
after every lock is held. The commit may land slightly later."

**What the publisher must do when it finishes:**

- Exactly one call of `commit_publication`, alone in one transaction.
- A bounded statement timeout. H3 measures the value.
- No deliberate delay before the commit, and no running of deferred checks early.
- An uncertain answer, such as a timeout or a lost connection, means **neither success nor failure**. Do not delete the
  photo and do not create another attempt. Retry with the **same** publication id and look at the recorded state. Show
  "still checking" until it is resolved.

SQL can check only that the destination object exists. **That its bytes are the reviewed ones
rests on the publisher**, which is why its credential and code are part of the trust boundary.

The browser computes the hash from the exact bytes it displays in preview, waits for any pending
save, and sends the revisions behind that preview. After an uncertain save it reconciles the
fields first, then reloads the preview bytes and hash before offering publish.

## 8. Cleanup

Record states: `pending` → `live` → `retired` → `purged`, or `pending` → `abandoned` → `purged`.

A **sweeper** runs on a schedule and right after every publish and unpublish, because only deletion ends all signed links to an old photo whatever their lifetime. It is independent of the browser and the
switch, **and keeps running when publishing or the publish route is disabled**. It also covers
dashboard revocations, direct owner deletes and crashed publishes. `sweep_owners` returns, without
locking, the owners with possible work. The sweeper calls `sweep_list` **once per owner, each in
its own transaction**. Under the owner lock then the live row, it moves to `retired` any `live`
record no published row names, and to `abandoned` any expired `pending` one, then returns that
owner's `retired` and `abandoned` paths. The sweeper deletes each object.

`sweep_mark` records `purged` only when `purge_after` has passed **and a fresh check made after
that time finds the object absent**. This applies to retired records too. Until then each run
deletes again, so a late or retried upload is caught. Until then, too, an old signed link can work again if
such an upload puts the file back, so a photo is not reported as removed before its record is `purged`. Keys are never reused, so a referenced
object is never selected. Triggering a sweep needs no secret.

## 9. Revocation, withdrawal and account deletion

Revocation: owner lock, invite, set `revoked_at`, unpublish. The athlete can still unpublish and
delete draft photos; the sweeper removes published copies.

Deletion, founder-run:

1. `open_account_deletion`: owner lock; insert the record; revoke the invite; unpublish. It must also revoke an
   unclaimed invite for the verified address (founder decision, 2026-12-13), designed in
   [`account-deletion-invitations.md`](account-deletion-invitations.md). Refused while a cutover is under way (section 10).
   An address stays shut out until every deletion that shut it out is closed.
2. Drain: the later of every record's `purge_after` and the end of the last possible upload. A
   signed upload URL can still be issued by a request in flight at revocation, so for signed
   uploads count: revocation, plus the request timeout (latest issuance), plus the URL lifetime,
   plus the completion bound. Ordinary and resumable uploads count from revocation plus the request
   timeout. Upload modes the app does not use (S3 protocol, resumable) are disabled or denied, and
   that is verified. H4 proves these bounds, or proves issuance is denied; until then the deletion
   stays open.
3. Delete the draft; delete `{uid}/` in all three buckets; delete the live row; remove the Auth
   user.
4. After the drain, `close_account_deletion`. It **refuses** unless the record is open, the drain
   time has passed, no `auth.users` row exists, and `storage.objects` holds nothing under `{uid}/`
   in any of the three buckets. Only then does it remove the invite and media records.
   **It does not exist, because it needs H4. Until it does, the database refuses every write that closes a deletion,
   from anyone.** An open deletion stops every cutover (section 10), so this function must be installed before the first
   deletion is opened: on the pilot project, before the first athlete is invited.

Until it succeeds the fence and the records stay. With no established bound for step 2 the record
stays open.

The existing deletion tool unpublishes correctly (PR #41) but knows only the legacy bucket and no
draft table. **At cutover it must be updated to this workflow or refuse to report completion.**

## 10. Cutover and rollback

What the app must do at the same moment is in [`private-draft-cutover.md`](private-draft-cutover.md).

M1 is one transaction with publishing **off**. It locks `athlete_profiles` exclusively and aborts
if any profile row or legacy object exists, or either new bucket already exists. M1 gives no
access to draft Storage; M1b adds it only after H1-D and H1-R (section 2). Then: publisher,
app, verification with publishing off, founder switches it on. Recheck that the legacy bucket is
still empty after the proven upload drain.

**Deletions and cutovers exclude each other.** After M1, starting a cutover is refused while any deletion is open, and opening a
deletion is refused during a cutover. The state is kept until a founder ends it by its label; nothing resets it. Every later migration
after M1 checks it again as the first step of its own transaction. A missing or unknown state refuses both. M1 itself installs the
state as the cutover `m1-install`. **The first installation is not protected by it**: both founders keep a freeze by hand
([`RUNBOOK-m1-first-install.md`](../ai/RUNBOOK-m1-first-install.md)). None of this binds a database owner who means to get around it
([`m1-trust-boundary.md`](m1-trust-boundary.md)).

M1 also creates the `private` schema if it is missing, with no access for any client role: production
has none, because a guardian migration introduces it.

Before its first change, M1 reads the migration ledger and aborts unless it holds exactly the 11 base
versions of section 14. If the guardian hook is ever armed in the same database, the publisher role
needs `EXECUTE` on its pre-request dispatcher or its calls fail.

Rollback is forward only: `set_publishing(false)` (waits for commits holding the switch and
invalidates pending records), disable the publish route if needed, keep the sweeper. Grants and
Storage restrictions stay; unpublish works; direct client writes are not restored. If draft Storage
is involved, or its privacy is in doubt, also run the draft Storage rollback (section 2).

## 11. Test plan

`U` unit, no database. `S` static check of SQL text in CI. `H` hosted non-production project.

| Test | Kind | Proves |
| --- | --- | --- |
| Draft contract: shared accept and reject cases for application and SQL | U, then H | I3 |
| Partial save writes only supplied columns; an old invalid value does not block it | H | I6 |
| Comparison helper, save classification, reconciliation | U | I6 |
| Publisher: each failing step, hash mismatch, wrong type, no upload after expiry, replay | U with fakes, then H | I1, I6 |
| Definer contract: owner, `search_path`, grants, no user-id argument from clients | S, H | I3, I4 |
| Direct `insert` and `update` on both profile tables are refused | H | I1 |
| Design allow-list and reserved slugs match the app | S | I6 |
| Client roles cannot write or sign uploads in the published bucket, or list it | H | I2 |
| Publisher token cannot overwrite or delete a referenced object | H | I2 |
| Other athlete or `anon`: read, save, begin, commit with real ids | H | I3 |
| Save vs save: one wins. Commit vs unpublish, commit vs owner delete | H concurrency | I1, I6 |
| Revoke vs save, begin, commit, create; repeated for deadlock | H concurrency | I4 |
| Claim: retry, two accounts, unconfirmed email, email change mid-claim, minor row | H | I4 |
| Switch off then on: old pending record cannot commit | H | I1 |
| Sweeper: skips referenced copy; late upload after first delete; runs with publishing off | H | I2 |
| Same-path draft photo change is reported as unpublished | U, H | I6 |
| Deletion cannot close early: Auth present, object present, drain not passed | H | I7 |
| Public RPC: 18 columns, only `{label, url}` | S, H | I8 |
| Cutover abort conditions and rollback | H | I1 |
| A commit that waits for a lock until after its attempt expired is refused | H concurrency | I6 |
| A sweep at the same moment cannot remove the photo of a commit in progress | H concurrency | I1, I2 |
| A lost answer, then a retry: exactly one publication | U with fakes, then H concurrency | I1, I6 |
| Draft Storage rollback, starting from a public bucket, an extra permissive policy, and unused upload and download links | S, H | I3 |

## 12. Hosted testing

**Minimum to start:** a disposable project on production's Postgres version and plan; a separate
release folder for its CLI link (section 14); four test
identities (invited, second invited, uninvited, revoked); no production data.

| Gate | Question | Before |
| --- | --- | --- |
| H0 | Can a custom-role token be limited to section 2's publisher rights under the project's signing keys, and how is it expired and revoked? | choosing publisher hosting |
| H1 | Clients cannot write or sign uploads in the published bucket; the public can make a signed link to a named published object, but not download it directly or list; the publisher can neither sign nor read live or uncommitted copies, nor issue signed uploads | building against it |
| H1-D | The draft Storage refusals and owner operations listed in section 2 | any athlete access to draft Storage (M1b), and again after any permission change |
| H1-R | The draft Storage rollback in section 2, run end to end from a deliberately exposed bucket with links already issued and cached | M1b in production |
| H2 | When signed links stop working: after unpublishing, after expiry, after deletion, and after a deleted file is uploaded and deleted again; cold, cached and in flight; with a lifetime chosen by a visitor; on production's plan | M1b in production |
| H3 | Publisher maximum run time and upload completion bound | production |
| H4 | Completion bounds for signed and resumable uploads; disabling unused upload modes | M1b in production, and the first deletion |
| H5 | The concurrency and failure tests; confirmed-email and email-change behavior | production |
| H6 | Migration order, rollback, effective grants and policies | production |

H0 on a disposable prototype informs the decision; rerun it against the final migrations.

## 13. Coding milestones

1. `src/lib/draft-fields.ts`, merged in PR #43: the section 6 contract as a validator, partial patches
   and the domain mapping. Nothing calls it yet.
2. PR #45 (draft): the same contract as private PostgreSQL functions in `db/m1/`, with shared cases.
   No table, grant, policy or publishing function.

M1 is written in `db/m1/`, which nothing deploys, and becomes one migration only when it is finished,
reviewed and approved.

## 14. Migration histories and the release folder

Migration histories, read live by a founder on 2026-12-13. They show which **versions** were applied,
not that the database still matches the files.

| Project | Applied | Detail |
| --- | --- | --- |
| Athlete production | 11 | The base set, through `20261012000001`. No guardian migration |
| Original Athlesite / Ops | 2 | Ops only: `20260905191404`, `20260906145046` |
| Runtime Acceptance | 23 | The 11 base, the 4 guardian files in this repository, and **8 more that are not on GitHub**, through `20261019000001`. Includes the arming migration |

The 8 files exist, committed but not pushed, in a founder's local clone (found 2026-12-13). None of them
creates or replaces a function that M1 replaces. They still need the review against M1 described in
section 5 before guardian is released: two of them can create a minor's record, which M1's adult-only
rule would then stop from saving.

Production and Runtime Acceptance stay separate. M1 is never tested on or applied to Runtime
Acceptance or Ops.

**The four guardian files stay exactly as they are:** not edited, renamed, moved, reordered or deleted.
`supabase db push` applies every file a database lacks, so a release is **never pushed from a checkout
of this repository**. It is pushed from a folder built for that one release.

**Version.** `20261012000002` is provisionally reserved for M1. It sorts after the last base migration and
before the first guardian one, so production and a rebuild from the repository apply the same order,
and guardian can follow later without an out-of-order override. Recheck every ledger before the file
is created.

**Procedure.** The tool does not exist yet. Each check stops the release when it fails.

1. A reviewed manifest lists the source commit, the 12 files with their SHA-256, the expected ledger
   before and after, and the exact CLI version. All 11 base files are listed; only 5 of them are pinned
   in `scripts/sql-contract.mjs` today.
2. A script builds a **new** folder outside every checkout from that commit, not from the working tree.
   It stops if the folder exists, a hash differs, or there is any file beyond those 12 and a minimal
   configuration.
3. Only that folder is linked, so no existing link is replaced. A founder supplies the expected project
   reference from outside the repository, and it must equal the link. Environment variables that
   could redirect the CLI must be unset.
4. The remote ledger must be exactly the 11 base versions.
5. A dry run must list M1 and nothing else.
6. After founder approval: push, then read the ledger again. It must be exactly those 12.

An empty test project first gets a release of the 11 base files on their own, expecting an empty ledger.
Then M1 is released exactly as above.

The manifest, dry-run output and both ledger readings are kept, so anyone can rebuild the folder and
compare it.

**CLI risks.** The current CLI is version 3. Refusing unknown remote versions and out-of-order files was
confirmed only in version 2's source, so the script makes these checks itself and they are rehearsed
on a disposable project. In version 3 `db push` targets the local database unless given `--remote`.
The CLI compares versions, not contents. In version 2 each file commits on its own, so an earlier file
stays applied when a later one fails.

**Guardian later** uses the same procedure with a longer manifest, the arming migration in a release of
its own, and a review against M1 first (section 5).

## 15. Amendments approved by both founders on 2026-12-22

| Subject | What changed | Where |
| --- | --- | --- |
| Expiry | The exact sentence that says when an attempt must be unexpired | 7 |
| Publisher | What it must do when it finishes, and after an uncertain answer | 7 |
| Tests | Three more. None can run in full until there is a publisher and a sweeper | 11 |
| M1b, draft photos | Uploads only at two exact folders. No update. Delete in the whole own folder. Replacing, `upsert`, and moving or copying over a file must be refused | 2 |
| `published_at` | A new column that only `commit_publication` sets | 3, 7 |
| Hidden Film and Story | Left out on the server | 7 |
| M3 | Below | 15 |
| Deletions and cutovers | **Agreed in principle.** A durable state keeps them apart, and a freeze by hand covers the first installation. The SQL and the freeze are not reviewed or approved in detail | 3, 4, 9, 10 |
| H0-15 | Below | 15 |
| Design v1.10 | Below | 15 |

**Decided after the founder review of pull request #54, the same day:**

| Subject | Decision | Where | Built |
| --- | --- | --- | --- |
| Username | Locked once published, also while unpublished. For the pilot | 7 | In `04`. The editor must follow: a later application change |
| Username, how long | For as long as the account exists, also after the page is deleted (founder policy of 2026-12-23, `DECISIONS.md`). **PENDING:** a founder's recorded correction, and what a complete deletion does with it | 7 | `04` keeps it. There is no correction |
| Details | Hiding it also hides height and weight, and publishing leaves them out | 7 | In `04`. Showing that in the Studio is later work. M3 must do the same for any other Details field it makes public |
| First name | Required to publish: at least one character that can be seen | 7 | In `04`. Saying so in the editor is later work |
| Expiry | 15 minutes, provisional until H3 is accepted | 7 | In `04` |

Unchanged and confirmed: begin, then the trusted publisher, then commit; publishing off by default; a separate bucket for
published photos; the SHA-256 checks; and waiting out late uploads (the drain of section 9).

**M3, the public design.** A separate, reviewed migration. It is **mandatory before the first pilot invitation**. What it adds to
the public read is not decided here. If it adds a column, invariant I8 must be changed first, by its own decision; until then I8 stands.

**H0-15, the publisher's credential.** Try option A first, a secret API key tied to the publisher's own role. Option D is
the fallback, a short-lived token that a founder makes by hand. **Never `service_role`.** The options are described in
`h0-15-credential-renewal.md` (branch `claude/nonprod-test-requirements`). Whether A or D is suitable is **unverified**, H0-15 stays
**UNRESOLVED**, and no credential may be created.

**Design v1.10, a known mismatch.** The design reference has three settings that neither `src/lib/design-settings.ts` nor
`db/m1/01_draft_field_validation.sql` knows, so both refuse them:

| Setting | What it is |
| --- | --- |
| `layout.shade` | Whether the cover photo is darkened behind the words |
| `motion` | Full, Calm or Off |
| `sideline`, a cover of the Highlight look | The new default cover there. A page saved with an empty cover would change its look |

The application and the database must be changed together, in a reviewed change of their own. `01` is frozen, so its part is a
forward-only addition.

**The candidate M1b policies in `docs/proposals/h1-d/` were written before this and do not match section 2.** They still
allow an update and cover the whole `{uid}/` folder. They must be changed and reviewed before H1-D runs.
