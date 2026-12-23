# M1 database work in progress

**Nothing here is deployed or deployable.** Supabase reads migrations from
`supabase/migrations/`, not from this folder. These files become one migration only after the
founders approve the finished M1, and `20261012000002` is provisionally reserved for it.

| File | What it is |
| --- | --- |
| `01_draft_field_validation.sql` | Private functions that decide whether a draft's fields are acceptable |
| `02_private_drafts.sql` | Invitations, eligibility, the draft table, and the functions that create and save a draft. No publishing, no Storage |
| `03_reserve_studio_lab_slug.sql` | Forward-only correction to `01`: replaces `private.draft_reserved_slugs()` to also reserve `studio-lab`. `01` and `02` stay frozen and unedited |
| `04_publishing.sql` | The database half of publishing, switched off. **Unaccepted: all six independent reviews of 2026-12-22 asked for changes to this work** |
| `05_end_unclaimed_invitation.sql` | Forward-only addition to `02`: opening an account deletion also ends an unclaimed invitation for the account's verified address, and keeps every address the account verifies shut out until every deletion that shut it out is closed. Replaces `private.open_account_deletion`, which now answers with two results. **Adds two triggers to Supabase's own `auth.users`**, for new and changed accounts. **Needs `06` after it**: until then no deletion can be opened. **Unaccepted: reviews asked for changes, and the latest have not been reviewed** |
| `06_project_state.sql` | Forward-only addition: one durable row, `normal` or `cutover`. No deletion opens during a cutover, and no cutover starts while a deletion is open. **It cannot protect the first installation**: [`RUNBOOK-m1-first-install.md`](../../docs/ai/RUNBOOK-m1-first-install.md). **Unaccepted: its first review asked for changes, and the latest have not been reviewed** |
| `draft-fields.cases.mjs` | Accept and reject cases used by both the application and the database |

Who can open a deletion or start a cutover, and what holds against whom: [`m1-trust-boundary.md`](../../docs/proposals/m1-trust-boundary.md).

Tests: `scripts/m1-*.mjs`, part of `npm test`. The specification is
[`docs/proposals/private-draft-m1-spec.md`](../../docs/proposals/private-draft-m1-spec.md), with the amendments of 2026-12-22.

## Publishing (slice 4)

**This does not make publishing work.** There is no publisher role, program, bucket, Storage policy or
cleanup, and the switch is off. Decisions, open questions and what is still needed:
[`m1-publishing-amendments.md`](../../docs/proposals/m1-publishing-amendments.md).

| Step | Who | Function |
| --- | --- | --- |
| 1. Record the exact draft, page and photo reviewed | Athlete, eligible | `begin_publication(draft id, draft revision, live id, live revision, photo SHA-256)` |
| 2. Check the photo's bytes and copy them to the recorded place | Trusted publisher | Not built |
| 3. Publish that snapshot, or change nothing | Trusted publisher | `commit_publication(publication id, owner)`. **Nobody may run it yet** |
| Turn publishing on or off | Founder, SQL editor | `private.set_publishing(true or false)` |

| Error | Meaning |
| --- | --- |
| `PT503` | Publishing is off |
| `55000` on applying the file | Something needs a founder-approved cutover plan first. Nothing was changed. `details` is `athlete_profiles:not-empty`, `legacy-media:not-empty`, `media-buckets:already-exist` or `migration-history:unexpected`; see "The checks at cutover" below |
| `55000` on applying `04` or `05`, or switching on | Someone unexpected can publish or write around it. `details` names them, such as `service_role:UPDATE:athlete_profiles`, `x:EXECUTE:public.commit_publication(uuid,uuid)`, `x:owner:athlete_profiles`, `x:member:authenticated`, `authenticator:attribute:bypassrls` or `PUBLIC:row-security-off:athlete_profiles` |
| `55000` on changing an invitation, `deletion:open` | An account deletion is open for that address |
| `55000` on applying `06`, or starting, checking or ending a cutover, `deletion:open` | An account deletion is open, even if its account is gone |
| `55000` with `project-state:…` | `cutover`, `normal`, `label`, `missing` or `protected`: see the end of the first-install runbook |
| `55000`, `deletion:protected` | Someone wrote the record of a deletion by hand. Use `private.open_account_deletion` |
| `55000`, `guards-off:…` | These triggers are missing or switched off. See "Maintenance" below |
| `PT409` | Something changed since it was reviewed. `details` is `draft`, `live`, `expired`, `abandoned`, `switched-off` or `photo-missing` |
| `PT429` | More than 20 attempts in an hour |
| `42501`, `23514`, `23505` | As for drafts. New: `first_name:required`, `slug:locked`, `hero_sha256:…` |

Things that may surprise:
- Every change to the live row raises its `revision`, including an unpublish of a page already unpublished.
  An attempt begun before it is then stale.
- `published_at` is the last successful publish. Unpublishing keeps it, and it is not in the public read.
- Committing the same attempt again is safe. It changes nothing and says whether it is still public.
- **Nobody writes the live page, the publishing records, invitations or eligibility records directly**, except
  their owner (the SQL editor). An athlete may still delete their own draft and live page. `service_role` keeps
  reading the live page and eligibility records. `private.unexpected_writers()` lists everyone else who could write,
  including through PUBLIC, one column or another role, and every role that can become the owner or act as
  `authenticated`. Only `authenticator`, the API's own login, may do the last. Because athletes and that login are
  held back only by row-level security, it also names either of them, or `anon`, if they skip it, a table where it
  is off, and any role that `anon` or `authenticated` belongs to.
- **Who may run each publishing function is a list in `private.unexpected_callers()`**, which names everyone
  else who can. `commit_publication` allows nobody yet. Adding the publisher there is part of approving it.
- Both must be empty for `04`, `05` and `06` to apply and for publishing to be switched on. They do not see superusers, a
  function or view added later that writes with its owner's rights, or a grant made while publishing is on.
  A hosted project has platform roles that were not looked at. One of them may make `04` refuse; the founders
  then decide whether it belongs on the list. See "Check first on a hosted project" below.
- An attempt must be valid after its last write, and again when its transaction commits. So holding the
  transaction open does not help, and the publisher may call a page public only after COMMIT succeeds.
  **This does not guarantee that an attempt is valid at commit**, and both founders accepted that on 2026-12-22. The
  publisher must keep its half of the contract: see the specification, section 7.
- Always run `private.open_account_deletion` before removing an Auth user. Without it, a begin or commit at
  that moment can deadlock with the removal. PostgreSQL cancels one (`40P01`), nothing partial is kept, and
  the removal can be run again.

### Check first on a hosted project

Nobody has looked at a hosted project for this. Read-only, in the SQL editor of the disposable project, before `04`
to `06` are tried there:

```sql
-- What each role may skip, and which roles it belongs to. The names 04 refuses are in its own answer.
select r.rolname, r.rolsuper, r.rolbypassrls, r.rolinherit,
  array(select o.rolname from pg_auth_members m join pg_roles o on o.oid = m.roleid where m.member = r.oid) as belongs_to
from pg_roles r where r.rolname !~ '^pg_' order by 1;
-- May the role that applies the files add a trigger to auth.users?
select current_user, has_table_privilege('auth.users', 'trigger');
-- Expect every unique index on the address to be partial (indpred is not empty).
select i.indexrelid::regclass, i.indpred is not null as partial
from pg_index i where i.indrelid = 'auth.users'::regclass and i.indisunique;
```

Nothing here assumes which roles belong to which. If the trigger may not be added, `05` does not apply at all.

The triggers run inside Supabase Auth's own transactions, and **an error in them would make a sign-up or a change of address
fail**. They refuse any isolation level but `READ COMMITTED`, which Auth is assumed to use. Try there: signing up and confirming,
an administrator creating a confirmed account, changing an address, a soft deletion, and each while a deletion opens.

After `06`, the project is in the cutover `m1-install` until a founder ends it. H1-D writes an open deletion as one of its test
accounts, so it is refused until then.

### Maintenance

**Do not switch off or drop a trigger of M1, and do not write in a session with `session_replication_role = 'replica'`.** A data
restore may do the second by itself. Our own guards still run then. The two on `auth.users` do not, nor do foreign-key actions, so
an address can be missed. Nothing in the database can show that afterwards.

If it was done anyway, or data was restored, both founders treat the project as in a freeze until this is finished:

1. `select private.guards_off();` must answer `{}`. Put back what it names, from the file that created it. Triggers of our own that
   were ALWAYS must be ALWAYS again.
2. `select state, label from private.project_state;` must be the state both founders expect.
3. For **every** open deletion, run `private.open_account_deletion` again, and record the answer:
   `select d.owner_user_id, u.id is not null as account_exists from public.account_deletions d left join auth.users u on u.id = d.owner_user_id where d.closed_at is null;`
4. If the account is gone, "already settled" proves nothing here, because its address may have changed meanwhile. Find its last verified address in the
   Auth logs or your correspondence, and settle it by hand (`RUNBOOK-deletion.md`, section 6a). If nobody can say, write that down and
   leave the deletion open.
5. `select private.unexpected_writers(), private.unexpected_callers();` must both be empty.

A cutover does not start, continue or end while `guards_off()` names anything. It cannot know whether steps 3 and 4 were done.

## Drafts (slice 2)

| Caller | May do |
| --- | --- |
| Owner, eligible | `create_profile_draft(p_fields)`, `save_profile_draft(p_draft_id, p_expected_revision, p_changes)` |
| Owner, always | Read and delete their own draft and live row; `unpublish_own_profile()` |
| Founder, SQL editor | `private.revoke_pilot_invite(email)`, `private.open_account_deletion(uid)`, `private.settle_deletion_address(uid, email)`; add and edit **unclaimed** invitations, except for an address with an open deletion; `private.start_cutover(label)`, `private.clear_cutover(label)` |
| Anyone else | Nothing |

**Eligible** (`private.owner_eligible`) means all of: the account exists, its invitation is claimed and not
revoked, no account deletion is open, and it has an approved **adult** record. An athlete claims the
invitation for their confirmed email address by attesting (`initialize_adult_participation`).

| Error | Meaning | What an editor should do |
| --- | --- | --- |
| `PT409` (HTTP 409) | The draft was saved elsewhere, deleted or replaced | Reload; never resend over it |
| `42501` | Not eligible, or signed out | Read `participation_status()` |
| `23514` | A field is not acceptable; `details` is `field:code` | Show it on the field |
| `23505` | Username taken, on create only | Ask for another. If a draft already exists, **save** the new username first: create then uses the draft's, not the one sent |

Things that may surprise:
- Creating a draft also makes an unpublished live row. It reserves the username and holds **nothing else**,
  so no draft content is stored outside the draft table.
- Changing the username in a draft does not reserve the new one. Publishing will.
- `participation_status()` has a new value, `not_invited`. `src/lib/participation.ts` does not know it yet.
- Clients can no longer insert or update `athlete_profiles`. **Today's editor saves that way, so this must go
  live together with the new editor, never before it.**
- A revoked athlete keeps read and delete access to their data, as today.

### Choices the specification left open

- `revoke_pilot_invite` and `open_account_deletion` are in the `private` schema, so the Data API cannot
  reach them even if a grant were added by mistake.
- A draft made when a live row already exists is filled from `p_fields`. The specification describes
  rebuilding it from the published page, which needs `hero_source_path`; the publishing slice decides.
- A transaction that is not `READ COMMITTED` is refused, because it could miss a revocation.
- The new tables give nothing to `service_role` either. Nothing uses it. Eligibility is written only by functions
  that run as the owner (attesting, accepting terms, the guardian's answer), by a founder in the SQL editor, and
  by the foreign keys when an account is removed. A future role that issues guardian requests has no defined
  rights yet. If it needs to write a table directly, `04` will refuse it until its rights are designed and reviewed.

### Left for later slices

- Everything publishing still needs (see Publishing, above).
- Both new photo buckets, and every Storage policy.
- **Closing an account deletion.** It needs a proven limit on late uploads (gate H4). Until then a
  deletion, once opened, stays open, and its invitation row, which holds an email address, is kept.
- **Removing an account.** The tool is blocked on every project until the founders approve a way to keep a cutover
  out while it runs: `docs/ai/RUNBOOK-deletion.md`, section 6b. Besides that, `scripts/delete-athlete-account.mjs` does not know drafts, invitations, publishing
  records or the new buckets, so on a project with M1 it refuses to change anything, hand off the Auth user or
  report completion. Open the deletion and stop: `docs/ai/RUNBOOK-deletion.md`, section 6a. The Auth user can
  still be removed by hand in the dashboard, which nothing prevents. Without an open deletion, removing the
  Auth user while the athlete is creating a draft or accepting newer terms can deadlock. PostgreSQL then
  cancels one of the two (`40P01`) and nothing partial is kept; if it was the removal, run it again. A first attestation at that moment fails with `23503`. Saving is not affected.
- `open_account_deletion` ends the invitation the account claimed and, with `05`, an unclaimed one for its
  verified address. An address the account changes to later is shut out as part of that change. If it answers
  `address_unknown`, a founder settles it with `settle_deletion_address(uid, email)`, never with `revoke_pilot_invite`.
  `private.deletion_addresses` holds every address of every deletion. Closing one must one day remove its own rows there, and an
  ended invitation only when no other row names its address.
- **The project state** (`06`) holds for direct writes too, and where ordinary triggers are skipped. The functions also ask for
  themselves, so switching a trigger off does not let them past it. An owner can still get around all of it on purpose. A founder can
  still close a deletion by hand, and nothing checks that it is really finished.
- **Every later migration** must be one transaction that starts with `select private.require_cutover('<label>');`.
  `scripts/check-migration-cutover.mjs` fails in CI for one that is not. It approves nothing. No migration does this yet: the
  candidate M1b files and the four guardian migrations would be refused after M1.
- An account that was never invited also gets an ended invitation when its deletion opens, because nothing else
  would remember the address once the account is gone. So one more email address is kept until deletions can be
  closed. After closing, a founder must still give the invitation back on purpose; nothing does it alone.
- **The checks at cutover** are in `04`, and any failure stops the whole file and changes nothing: no profile
  row, public or not; no photo in the old bucket; no `athlete-media-…` bucket besides it; and exactly the 11
  base migrations in the history. A project that has any of these needs a cutover plan the founders approve.
  Nothing locks Storage, so uploads must also be stopped while M1 is applied.

### Guardian support later

Being 18 or older is a limit of this pilot, not a permanent rule. The tables already hold minor records;
only eligibility refuses them. To admit approved minors, a reviewed migration would:
1. split `private.owner_eligible` into "may store" (approved, adult or minor) and "may publish" (adult, or
   the later guardian approval of an exact revision). `participation_allows_retention` and
   `participation_allows_publication` are still separate functions so each can call its own;
2. make the functions that approve, decline or revoke a minor take `private.lock_owner`, so the rule that
   nothing is written after a revocation still holds;
3. decide how a minor gets an invitation, because claiming one is now part of adult attestation.

Any guardian migration that replaces a function in `02_private_drafts.sql` must be reviewed against it.

## Draft fields (slice 1)

`private.draft_fields_violation(owner, fields, complete)` returns NULL if the fields may be
stored, otherwise the first problem as `field:code`. Creating and saving a draft call it, and
publishing will.

### Three layers, one of which enforces

| Layer | Code | Purpose | Today |
| --- | --- | --- | --- |
| Browser | `applyDraftPatch`, `validateDraftFields` | Tell the athlete early, and send only the checked result | Written. No editor uses it yet |
| Server | The same functions, in the future publish route | An early refusal. It must not be relied on, because drafts are saved from the browser straight to the database | Does not exist |
| Database | The functions here | **Enforcement.** An athlete can skip the other two | Written, and called by the draft functions. Not deployed |

The database checks what it is sent and **never repairs it**.

Today's profile editor is separate from all of this. It saves to the live table and does not check
highlight links.

### Highlight links: one rule on both sides

`src/lib/highlight-url.ts` and `private.draft_highlight_url_ok` follow the same steps and are tested to
give the same answer. **Change both together.** Accepted:
- an empty slot;
- an `https://` address with a plain host name, and a port if it has one;
- a YouTube address the profile page embeds: `watch?v=`, `youtu.be/`, `embed/` or `shorts/`, also typed with
  `http` or without a scheme.

Pilot policy refuses addresses that only a full URL parser could judge, though a browser may open
them:
- a user name, an IP address, or a non-ASCII or `xn--` host name;
- a host ending in a dot, a port with no number, or a control character;
- YouTube without `https://` in an unusual form: a port, `//` with no scheme, `..` or extra parts in the
  path, a percent-encoded video id or parameter name, or a space.

The application used to ask JavaScript's URL parser. SQL has no equivalent, and the parser's answer
changes between Node versions (`https://xn--a/` was refused by one and accepted by another).

### Where the database is still stricter

Changed by the application first, so an athlete never notices:
- spaces around a highlight link;
- a lower-case accent color;
- `{}` for design settings. The application sends all settings written out;
- a height or weight that is only a whole number after JavaScript rounds it.

Accepted by the application, then refused on save:
- a photo position with more than 40 decimal places, which the editor has no reason to produce.

Sent directly to the database, a photo position or zoom in range keeps up to 40 decimal places, where
the application would round it to about 17 digits.

## What the tests do not show

| Where | What | When |
| --- | --- | --- |
| PGlite 0.3.16 | PostgreSQL 17 compiled to WebAssembly, one connection | Every `npm test` |
| A `postgres:17.12` container, pinned by digest | A real server, with several connections | Every `npm test` in CI. Locally with Docker and `ATHLESITE_POSTGRES_TESTS=1` |

The same checks run in both. Permissions, row-level security and simultaneous saves count as tested only
on the real server. The draft tests apply the 11 real base migrations first, over small stand-ins for
`auth`, `storage` and Supabase's roles and default grants.

Without Docker, `ATHLESITE_LOCAL_PG_BIN=<folder with initdb>` runs the same tests on a throwaway cluster made
from installed PostgreSQL 17 programs: a new temporary folder and port, `127.0.0.1` only, a random password,
deleted afterwards. It never uses an installed server or database (`scripts/postgres-local.mjs`). CI ignores it.

The container has no network, password or secret, and is deleted afterwards. It cannot reach a hosted
project. CI fails, rather than skips, if it cannot start.

**Neither place is Supabase.** Still untested until a hosted project exists:
- whether the files apply there: `postgres` is a superuser in the container and is not on Supabase, and the
  real `auth.users` is larger than the stand-in (`deleted_at` and `email_confirmed_at` are assumed), and has
  indexes, triggers and an owner of its own;
- Supabase's event triggers, and whether its roles and default grants match the stand-ins;
- sign-in tokens, `auth.uid()` from a real session, an email change during a claim, and the Data API,
  including that `PT409` arrives as HTTP 409;
- Storage: policies, signed links, listing and caching;
- the publisher credential (gate H0);
- performance on hosted hardware.
