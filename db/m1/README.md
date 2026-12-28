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
| `07_design_settings.sql` | Forward-only correction to `01` and `04`: accepts the design settings the approved Studio saves (Highlight's Sideline cover, `motion`, `layout.shade`), refuses a section order that leaves a section out, and lets only `hidden` hide a section. Replaces three functions, adds nothing. **Unaccepted** |
| `08_publication_status.sql` | Forward-only addition to `04`: `publication_status`, with which the publisher finds out what became of an attempt whose answer it lost. Read-only, and nobody may run it yet. **Unaccepted** |
| `09_photo_cleanup.sql` | Forward-only addition to `04`: what the publisher may store and delete in the published bucket, and which photo copies nobody needs any more. Cleanup is **off**, and cannot be switched on without saying how long each kind of photo is kept, which is **not decided** ([options](../../docs/proposals/photo-retention-options.md)). It also answers what the publisher's role has too much or too little of. SQL deletes no photo. Nobody may run its functions yet. Runs last, and stops if row-level security could hide published photos from the owner. **Unaccepted.** Reviewed once by Claude, corrected since; no Codex verdict |
| `draft-fields.cases.mjs` | Accept and reject cases used by both the application and the database |

Who can open a deletion or start a cutover, and what holds against whom: [`m1-trust-boundary.md`](../../docs/proposals/m1-trust-boundary.md).

Tests: `scripts/m1-*.mjs`, part of `npm test`. The specification is
[`docs/proposals/private-draft-m1-spec.md`](../../docs/proposals/private-draft-m1-spec.md), with the amendments of 2026-12-22.

## Publishing (slice 4)

**This does not make publishing work.** There is no publisher role, bucket or Storage policy here, and
the switch is off. The publisher and cleanup programs run on one computer only: [`services/publisher`](../../services/publisher/README.md). Decisions, open questions and what is still needed:
[`m1-publishing-amendments.md`](../../docs/proposals/m1-publishing-amendments.md).

| Step | Who | Function |
| --- | --- | --- |
| 1. Record the exact draft, page and photo reviewed | Athlete, eligible | `begin_publication(draft id, draft revision, live id, live revision, photo SHA-256)` |
| 2. Check the photo's bytes and copy them to the recorded place | Trusted publisher | `services/publisher`, local only |
| 3. Publish that snapshot, or change nothing | Trusted publisher | `commit_publication(publication id, owner)`. **Nobody may run it yet** |
| After a lost answer: ask what became of it | Trusted publisher | `publication_status(owner, the same five values as step 1)`. **Nobody may run it yet** |
| Remove copies nobody needs | Trusted publisher | `sweep_owners`, `sweep_list`, `sweep_mark`; `sweep_report` only looks. **Off, and nobody may run them yet** |
| Turn publishing on or off | Founder, SQL editor | `private.set_publishing(true or false)` |
| Turn cleanup on or off | Founder, SQL editor | `private.set_media_cleanup(true or false, how long replaced, unpublished and withdrawn photos are kept, late-upload bound)` |

| Error | Meaning |
| --- | --- |
| `PT503` | Publishing is off |
| `55000` on applying the file | Something needs a founder-approved cutover plan first. Nothing was changed. `details` is `athlete_profiles:not-empty`, `legacy-media:not-empty`, `media-buckets:already-exist` or `migration-history:unexpected`; see "The checks at cutover" below |
| `55000` on applying `04` or `05`, or switching on | Someone unexpected can publish or write around it. `details` names them, such as `service_role:UPDATE:athlete_profiles`, `x:EXECUTE:public.commit_publication(uuid,uuid)`, `x:owner:athlete_profiles`, `x:member:authenticated`, `authenticator:attribute:bypassrls`, `cli_login_postgres:role:present` or `PUBLIC:row-security-off:athlete_profiles` |
| `55000` on changing an invitation, `deletion:open` | An account deletion is open for that address |
| `55000` on applying `06`, or starting, checking or ending a cutover, `deletion:open` | An account deletion is open, even if its account is gone |
| `55000` with `project-state:…` | `cutover`, `normal`, `label`, `missing` or `protected`: see the end of the first-install runbook |
| `55000`, `invitation:protected` | Someone tried to empty `pilot_invites` with `TRUNCATE`. Never do. Delete an unclaimed invitation by itself |
| `25000` | The transaction is not `READ COMMITTED`. Use an ordinary one. Unpublishing works in any |
| `55000`, `deletion:protected` | Someone wrote the record of a deletion by hand, or changed when it was opened. Use `private.open_account_deletion` |
| `55000`, `deletion:not-complete` | Someone tried to close a deletion, or `06` found one that was closed. Nothing can show yet that one is complete. Leave it open |
| `55000`, `guards-off:…` | These triggers are missing or switched off. See "Maintenance" below |
| `PT409` | Something changed since it was reviewed. `details` is `draft`, `live`, `expired`, `abandoned`, `switched-off` or `photo-missing` |
| `PT429` | More than 20 attempts in an hour |
| `42501`, `23514`, `23505` | As for drafts. New: `first_name:required`, `slug:locked`, `hero_sha256:…` |
| `55000`, `slug:locked` | Someone tried to change or remove the record of a published username by hand. Nothing does that yet |

Things that may surprise:
- Every change to the live row raises its `revision`, including an unpublish of a page already unpublished.
  An attempt begun before it is then stale.
- `published_at` is the last successful publish. Unpublishing keeps it, and it is not in the public read.
- **The username a page was first published with stays with the account.** `private.published_usernames` remembers it, also after the
  athlete unpublishes, or deletes the page, the draft or both. Another username is refused with `slug:locked`, and nobody else gets the
  old one (`23505`). A username that was never public is free to change. It lasts as long as the account: **founder policy**,
  `docs/ai/DECISIONS.md`. Two things are **not decided**, and until both founders do, nothing lets one go:
  - Nothing corrects a published username. A founder's correction, with a record of who, when and why, would be a reviewed function.
  - Removing the account keeps the row, so the username is not free again. What a complete deletion does with it is decided with
    `close_account_deletion`. The row holds a uid and a username.
  - By hand, a live row can be added, or its username or owner changed, only at `READ COMMITTED` (`25000`). Anything else could miss a
    username that was published a moment ago.
- A first name needs one character that can be seen, in any script. Spaces of any kind, control characters, and what Unicode draws as
  nothing (joiners, marks of direction, fillers) are not one by themselves. Beside a letter they are fine. A character that a font does
  not have is not noticed.
- Committing the same attempt again is safe. It changes nothing and says whether it is still public.
- **After a lost answer the publisher asks with the five reviewed values**, because the id may be what was lost. `committed` and `refused` are
  final. `pending` and `unknown` do **not** mean that it failed: a commit or begin already sent may still arrive. So an attempt that expired is
  `unknown` while the reviewed draft and page are unchanged, and so is a revision that does not exist yet: only one that has been passed is refused.
  Any saved change to the reviewed draft settles it. When a step fails, the publisher asks for the status and reports that, not the failure. A pending attempt is finished
  under its own id, never begun again. However it goes, one review is published once at most: a commit needs the live page to be at the
  reviewed revision, and raises it.
- **Nobody writes the live page, the publishing records, invitations or eligibility records directly**, except
  their owner (the SQL editor). An athlete may still delete their own draft and live page. `service_role` keeps
  reading the live page and eligibility records. `private.unexpected_writers()` lists everyone else who could write,
  including through PUBLIC, one column or another role, and every role that can become the owner or act as
  `authenticated`. Two logins of the platform may do the last: `authenticator`, the API's own, and
  `supabase_storage_admin`, Storage's, only by belonging to `authenticator` and without the right to pass that on.
  Because athletes and those two are held back only by row-level security, it also names any of them, or `anon`, if they
  skip it, a table where it is off, and any role that `anon` or `authenticated` belongs to.
- **Who may run each publishing function is a list in `private.unexpected_callers()`**, which names everyone
  else who can. `commit_publication`, `publication_status` and the seven functions of `09` allow nobody yet. Adding the publisher there is part of approving it.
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

**Not run on any hosted project yet, and it needs both founders' permission.** Only in the SQL editor of the disposable
project, before `01` to `09` are tried there:

1. Run [`m1-hosted-role-check.sql`](../../docs/proposals/m1-hosted-role-check.sql). It only reads. Stop unless all 21 rows are ok, and
   keep the answer.
2. Run this too:

```sql
-- Expect every unique index on the address to be partial (indpred is not empty).
select i.indexrelid::regclass, i.indpred is not null as partial
from pg_index i where i.indrelid = 'auth.users'::regclass and i.indisunique;
```

| Row that says no | Do |
| --- | --- |
| 5, 7 or 9, naming a role you do not know | Stop. Do not remove a role or a membership of the platform. The founders decide with the name, and allowing one is a reviewed change to `04` |
| 6 | Storage's login has more than was seen in the review of pull request #54. Stop: `04` refuses it, and that is right |
| 8, `cli_login_postgres` or another `cli_login_…` | Follow "A login of the Supabase CLI", below. It is never allowed |
| 10 or 11 | Stop. Every athlete's pages would be open to others |
| 12 | The role may not use the schema `auth` (`found` says so), or may not add a trigger to `auth.users`. `05` cannot be applied at all |
| 13, 15, 16 or 17 | Someone was given a right that M1 does not take away, or something is not the owner's. In 15 it can be a second function with a name M1 uses. `found` names them. Stop, and find out who gave it and why. Taking it away is a founders' decision |
| 14 | Row-level security is off on a table that has it in every migration. Stop: somebody changed the database by hand. `04` refuses this only for `athlete_profiles`; the check is stricter |
| 18 | Something is there under a name that M1 needs free. M1 would stop with "already exists" and change nothing. `found` names it. Stop, and find out who made it and why. Never remove it only to get past this row |
| 19 | A function that M1 replaces is missing, somebody else's, or not as the migrations made it. M1 would stop. Somebody changed the database by hand: stop, and find out |
| 20 | The role may not add a schema, or not use or add to `public` or an existing `private`, or `private` is somebody else's. `found` says which. M1 would stop, or that role could remove its parts |

`04` asks for itself when it is applied, and the two differ in places. The check is stricter, on purpose, about row-level security, about the schema `private`, and
about a second function with a name M1 uses but other arguments, which it refuses even if only athletes may run it. `04` accepts that one. Only `supabase_storage_admin` was added to what it allows, by its exact name. That a
hosted project has that membership comes from a founder's report and Supabase's public source, not from this check.

#### A login of the Supabase CLI

The CLI can have Supabase make it a login, `cli_login_postgres`, that belongs to `postgres`, the owner of everything M1 creates. While it
exists, anyone holding its password can publish and write around every rule. So `04`, `05` and `06` do not apply, and publishing cannot
be switched on, **whatever the role belongs to at that moment**. The same goes for every other role whose name starts with `cli_login_`. What follows was **not tried on a hosted project**.

1. **Look.** Only on the disposable project, read-only:

   ```sql
   select rolname, rolcanlogin, rolvaliduntil,
     (select count(*) from pg_stat_activity a where a.usename = r.rolname) as connections,
     (select count(*) from pg_shdepend d where d.refclassid = 'pg_authid'::regclass and d.refobjid = r.oid) as owns_or_holds,
     (select rolname from pg_roles me where me.rolname = current_user and pg_has_role(me.oid, r.oid, 'member with admin option')) as may_remove
   from pg_roles r where r.rolname like 'cli\_login\_%';
   ```
2. **Ask.** Both founders confirm that no CLI command is running, on any machine, and agree to remove it. An expired password is not
   enough, and neither is taking its membership away: that it exists is what counts.
3. **Remove it**, only if `connections` and `owns_or_holds` are both 0.
   - If `may_remove` is empty, which is likely because Supabase makes the role and not `postgres`, SQL cannot remove it: `drop role` and
     `revoke` answer `42501`. Supabase's Management API has a request that deletes the CLI's login roles (`DELETE …/cli/login-role`).
     A founder sends it, for the disposable project only, or asks Supabase.
   - If `may_remove` names your role: `drop role cli_login_postgres;`, exactly that name.
   - If either is refused, or `owns_or_holds` is not 0, **stop**. No `drop owned`, no `reassign owned`, and no granting yourself more.
4. **Run the check again**, all of it.

**It comes back.** In the public source of CLI 2.58, every command that connects to the linked project without a database password has
this login made. So `supabase db push` could make `04` refuse its own installation. Nothing would be changed. Given the password in
`SUPABASE_DB_PASSWORD`, that version does not make it. **Whether the version of the release does the same must be shown on the
disposable project first**, and the check run again after the CLI has connected.

#### The triggers on `auth.users`

The triggers run inside Supabase Auth's own transactions, and **an error in them would make a sign-up or a change of address
fail**. They refuse any isolation level but `READ COMMITTED`, which Auth is assumed to use. Try there: signing up and confirming,
an administrator creating a confirmed account, changing an address, a soft deletion, and each while a deletion opens.

After `06`, the project is in the cutover `m1-install` until a founder ends it. H1-D writes an open deletion as one of its test
accounts, so it is refused until then.

### Maintenance

**Do not switch off or drop a trigger of M1, and do not write in a session with `session_replication_role = 'replica'`.** A data
restore may do the second by itself. Our own guards still run then. The two on `auth.users` do not, nor do foreign-key actions, so
an address can be missed. Nothing in the database can show that afterwards.

What is supported, and what is not:

| Work | Supported? |
| --- | --- |
| A later migration, during its own cutover | Yes. Adding or changing a column runs no guard. One that writes rows of `account_deletions`, `pilot_invites` or `published_usernames` is refused where a guard says so, and then needs its own reviewed way |
| Going back to a backup of the whole database | It should: the rows and triggers come back together, so no guard runs. **Not tried on a hosted project.** Then do the steps below: what happened after the backup is lost, a deletion that was opened too |
| Emptying `pilot_invites`, or replacing it with an older copy, also to "start clean" | **No.** `TRUNCATE` is refused, and so is deleting a claimed invitation. An older copy can hold an address as unclaimed that a deletion keeps out |
| Adding or renaming live pages by hand | **No.** Usernames are published through the publishing functions. A mistake is refused, as far as the guards see it |
| Loading only the data of these tables, with or without replica mode | **No.** The guards refuse open deletions, claimed invitations and conflicting usernames. That is right: such data cannot be checked. Do not switch a guard off for it |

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

**Who can do any of this:** only the tables' owner, `postgres`, in the SQL editor or on a release connection, and superusers. `anon`,
`authenticated` and `service_role` have no right to it. The guards stop a mistake by that owner. They do not stop an owner who switches
them off, drops a table or replaces a function: that takes both founders' agreement beforehand, not a check in the database.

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
  themselves, so switching a trigger off does not let them past it. An owner can still get around all of it on purpose.
- **Nobody can close a deletion**, by hand or otherwise: `deletion:not-complete`. **So the first deletion that is opened stops every later
  cutover and migration, also the one that would add `close_account_deletion`.** Finish that function, with gate H4, and install it before
  the first deletion is opened. **On the pilot project no athlete's deletion may be opened before it is available.** The order is in
  `RUNBOOK-m1-first-install.md`, "Before the first athlete". This is not a permission to install anything.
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
