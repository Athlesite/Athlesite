# RUNBOOK — the freeze for the first installation of M1

> **NOT APPROVED AND NOT EXECUTED.** There is no migration to install: `db/m1/` is unaccepted working SQL. This
> says what both founders must do by hand when there is one. It is not permission to do it.

## Why people have to do this

After M1, one row in the project's database keeps account deletions and cutovers apart
(`db/m1/06_project_state.sql`). **Before M1 that row does not exist, so nothing in the database protects this first
installation.** A project from before M1 has no record of a deletion either. A deletion that is half done, with the
photos and page removed and the Auth user still waiting to be removed by hand, looks like an ordinary account to M1. It could
then get an invitation and a draft, while the instruction to delete it still stands.

Two more things the software cannot do for you:

- **The deletion tool on `main` is not blocked.** The block (`CUTOVER_NOT_EXCLUDED`) is on unmerged branches. An
  older checkout, on either computer, still deletes.
- Nothing stops anyone from deleting an Auth user in the dashboard.

So this is an agreement between two people. Each step needs both.

## Record

Keep one record both founders can read, outside this repository and with no athlete's name or address in it.
Write down the project, the start, who confirmed each step and when, and the end. **If a step is not confirmed by both, it is
not done.**

## 1. Start the freeze

Both founders, in writing:

1. **Deletion freeze.** From now until step 7, **nobody deletes an account of this project**: not with the tool, from any
   checkout, on either computer; not in the dashboard; not in the SQL editor. Write down the time it began.
2. No terminal on either computer still has the deletion tool open.
3. A new request for deletion waits. The athlete can be unpublished, and is told the truth: their data is not deleted yet.
4. Nobody restores data, switches off a trigger or runs other SQL on this project meanwhile.

## 2. Show that no deletion is incomplete

Each founder, on their own computer, for this project:

1. Look at every operation file in the deletion work folder (`RUNBOOK-deletion.md`, section 8), and in any other folder ever
   given with `--work-dir`. Each must be at `verified-complete`. **One that is not stops the installation**, also at `bound`.
2. Look through your own messages for deletions asked for or begun without the tool.
3. Tell the other founder: "none is incomplete", or which one is.

No operation file proves nothing by itself: files can be lost. That is why step 3 looks at the accounts.

## 3. Check who has an account

1. Both founders write the list of accounts that should exist, from their own records and not from the dashboard.
2. Compare it with Authentication → Users, by full UID. Read-only:

```sql
select id, created_at, email_confirmed_at is not null as confirmed, deleted_at from auth.users order by created_at;
```

3. **Every account must be on the list, and everyone on the list must have one.** An account nobody expects may be a
   deletion that was never finished. An expected one that is missing may be a removal nobody recorded. Either stops the
   installation until both founders know why.
4. `deleted_at` must be empty for all of them.

## 4. Check profiles and photos

Read-only. M1 refuses to install if any of these is not as said, and changes nothing then. Looking first tells you why.

```sql
select count(*) as profiles from public.athlete_profiles;                                    -- 0
select count(*) as old_photos from storage.objects where bucket_id = 'athlete-media';        -- 0
select id from storage.buckets where id like 'athlete-media-%';                              -- no rows
select version from supabase_migrations.schema_migrations order by version;                  -- exactly the 11 known ones
```

- If there is a profile or a photo, stop. It belongs to somebody. **Never delete it to make the check pass.** Carrying it
  over needs a plan both founders approve, and none exists.
- The read-only questions in `db/m1/README.md`, "Check first on a hosted project", must have been answered, with every row ok. That
  includes that no `cli_login_…` role exists, and that the way the release connects does not make one.

## 5. Stop uploads, and wait them out

Nothing in the database locks Storage. M1 looks at the photos once, in its own transaction. An upload that began before can finish
after it, and nothing would report it.

> **BLOCKED.** Two things are missing, and this step cannot be confirmed without both. **Do not install M1 until they exist.**
> 1. An approved way to stop uploads to `athlete-media`. Signed-in athletes may upload there today, and taking the site
>    down does not stop a sign-in that somebody already has.
> 2. A proven limit on how long an upload that has begun can still finish, including resumable ones (gate H4).

When both exist:

1. Stop uploads the approved way. Write down the time.
2. **Verify that they are stopped**: an upload that was allowed before must now be refused, tried with an account both founders agreed on
   in step 3. An empty bucket is not proof.
3. Wait for the proven limit, counted from the time an upload was seen to be refused. Do not shorten it.
4. **Then repeat all of step 4**, and look for uploads that have begun and not finished:
   `select count(*) from storage.s3_multipart_uploads where bucket_id = 'athlete-media';` must be 0. If that table is not there or cannot
   be read, that is not a zero: stop.
5. Uploads stay stopped.

## 6. Install and verify

1. The migration must be the approved one: independently reviewed, tested by CI, and approved by both founders by its
   exact content.
2. Repeat steps 3 and 4 directly before it. Time has passed. **Both founders confirm in the record** that steps 1 to 5 are done, by
   name and time, and that they agree to install now. One person cannot confirm for both.
3. If it fails, or the connection is lost, it changed nothing or everything. Ask, before anything else:
   `select to_regclass('private.project_state') is not null as installed;`
   **The freeze goes on in both cases.**
4. When it is installed, it is in the cutover `m1-install`, and opening a deletion is refused:

```sql
select state, label, started_at from private.project_state;            -- cutover, m1-install
select enabled from public.publishing_switch;                          -- false
select private.unexpected_writers(), private.unexpected_callers();     -- both empty
select count(*) from public.account_deletions;                         -- 0
select private.guards_off();                                           -- {}
```

5. Repeat step 3. The accounts must be the same ones.
6. **Look at the photos again**, now that M1 is there. A late upload would show only here. Both must be 0:

```sql
select count(*) as profiles from public.athlete_profiles;
select count(*) as old_photos from storage.objects where bucket_id = 'athlete-media';
```

   If there is a photo, do not end the cutover and do not delete it. Go to "If something goes wrong".

## 7. End it

Only after **both** founders have confirmed step 6 in the record, one of them runs:

```sql
select private.clear_cutover('m1-install');
```

It answers with `"state": "normal"`. Nothing ends the cutover by itself: not time, a restart, or a second attempt.
Then the freeze is over, and both write that down. Uploads stay stopped until both founders decide otherwise.

**This does not make account deletion possible.** From now on a deletion can be *opened* (`RUNBOOK-deletion.md`, section 6a). Finishing
one is still not built.

## If something goes wrong

**The rule: when in doubt, everything stays frozen.** A freeze that lasts too long costs patience. One that ends too early can lose
somebody's data.

| When | What it means | Do |
|---|---|---|
| Before the migration starts | Nothing was changed | Either founder may stop. Write down why. End the freeze only when both agree; if uploads were stopped, undo that the approved way. Next time, start again from step 1 |
| The migration was refused | It changed nothing. The message says why (`db/m1/README.md`, the error table) | Keep the freeze. Find out why. Never remove data, or change the migration by hand, to get past it |
| The connection was lost | It happened completely or not at all | Keep the freeze. Ask with `to_regclass`, step 6.3. Not installed: start again from step 3. Installed: go on with step 6.4 |
| Installed, but a check of step 6 fails | The project is in the cutover `m1-install`, no deletion can be opened, and publishing is off. It is safe to wait there | **Do not run `clear_cutover`.** Keep the freeze. Both founders look at what is wrong. A correction is a new reviewed migration; there is no tested way to uninstall M1 |
| A photo or profile appeared | Somebody uploaded or saved meanwhile | As above. It belongs to them. Find out who, and how it got past step 5 |
| Somebody deleted an account during the freeze | The record cannot be complete | As above, also if everything else looks right. Write down the UID and what was removed |
| `clear_cutover` is refused | Something changed since the checks. The refusals are below | Do not work around it. Repeat step 6 |
| One founder cannot be reached | Nobody can confirm for them | Wait. The state lasts |

## Before the first athlete

**On the pilot project, `close_account_deletion` must be available before any athlete's deletion is opened.** While one is open no cutover
starts, so no migration can be installed, not even the one that adds that function. It does not exist, and it needs gate H4. The order:

1. M1, as above. No athlete is invited yet, so nobody can ask for a deletion.
2. Gate H4, on the disposable project.
3. `close_account_deletion`, reviewed and approved, in a migration and a cutover of its own.
4. A complete deletion, from opening to closing, rehearsed on the disposable project with a test account.
5. Only then the first invitation.

If an athlete asks before that, unpublish their page (`RUNBOOK-deletion.md`, section 2), tell them the truth about what is left, and do not
open a deletion. The founders decide together what happens next.

**This is an order, not a release approval.** Nothing here allows installing M1, inviting anyone or deleting anything.

## Later migrations

For every later release that relies on no deletion being open, such as M1b or M3:

1. A founder runs `select private.start_cutover('<label>');` on its own, and it must commit before the migration starts. It is
   refused while any deletion is open, also one whose Auth user is gone.
2. The migration is one transaction: `begin;`, then `select private.require_cutover('<label>');`, then the changes, then `commit;`. CI
   refuses any other form (`scripts/check-migration-cutover.mjs`). **That check is not an approval**, and does not see SQL run by hand.
   The candidate M1b files and the guardian migrations do not have this form yet.
3. A failed migration leaves the cutover in place. Fix it and run it again, or decide together to stop.
4. After verifying, a founder runs `select private.clear_cutover('<label>');`.

| Refusal (`55000`) | Meaning | Do |
|---|---|---|
| `deletion:open` | An account deletion is open | Wait. It cannot be finished until `close_account_deletion` exists (gate H4). Never close or remove its record to get past this |
| `deletion:not-complete` | Someone tried to close a deletion, or `06` found one that was already closed | **Stop.** Nobody can show that it was complete. Do not delete the record to get past this: the founders decide |
| `project-state:cutover` | A cutover is under way | Find out whose. Do not start another |
| `project-state:label` | The cutover under way has another name | The same |
| `project-state:normal` | None is under way | Start it first |
| `project-state:missing` | The row is gone, or damaged | **Stop everything.** Someone changed the database around its rules |
| `project-state:protected` | Someone tried to change the row directly | Use the functions |
| `guards-off:…` | The named triggers are missing or switched off | **Stop.** Follow "Maintenance" in `db/m1/README.md`, all of it, before trying again |
