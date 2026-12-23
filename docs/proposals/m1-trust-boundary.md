# M1: who can open a deletion or start a cutover, and what holds against whom

> **UNACCEPTED**, like the SQL it describes (`db/m1/04` to `06`). Made on 2026-12-22 from the catalog of a local
> PostgreSQL 17.11 with all M1 files applied, before the corrections to commit `9baf93a`, and updated with them and with those of the founder review of pull request #54.
> No hosted project was looked at.

The rule: **no account deletion opens during a cutover, and no cutover starts while a deletion is open.**

## 1. Who is who

| Who | What they can do | What stops them |
| --- | --- | --- |
| `anon`, `authenticated`, `service_role` | Nothing with the four coordination tables (`account_deletions`, `private.deletion_addresses`, `private.project_state`, and unclaimed `pilot_invites`), and none of the functions below | **Permissions.** Real enforcement |
| The future publisher | One function, once it is approved | Permissions |
| `authenticator` and `supabase_storage_admin`, the platform's logins for the API and for Storage | Become any athlete, or `service_role`, for a request. So whoever holds one of those logins can act as any athlete. Storage's is allowed only through its membership of `authenticator` | What the platform does with them. The audit in `04` refuses if either skips row-level security, or if Storage's has any other way |
| `cli_login_postgres`, or another `cli_login_…`, if the Supabase CLI left it | Everything the owner can | **Never allowed.** `04` to `06` do not apply while it exists, whatever it belongs to: `db/m1/README.md`, "A login of the Supabase CLI" |
| Supabase Auth's own role | Adds, changes and removes accounts. Two triggers on `auth.users` then shut an address out | Ordinary triggers, run as part of its own statement |
| The database owner (a founder in the SQL editor, or a migration) | **Everything**, including switching off or dropping anything here | **Nothing in the database can.** Row-level security does not apply to an owner. The triggers catch mistakes; review and both founders' agreement do the rest |
| A maintenance session with `session_replication_role = 'replica'`, as in a data restore | Writes while ordinary triggers and foreign-key actions are skipped. Needs the owner's or a similar right | Guards marked ALWAYS below still run. The others do not |

So "protected" means two different things here. Against applications it is a permission. Against the owner it is a guard
against mistakes, and no claim beyond that is made.

## 2. Every way in

"Must ask" means it takes part in the rule: it locks `private.project_state` first, before any owner lock.

| Way | Who | Must ask | How it is held |
| --- | --- | --- | --- |
| **Open or reopen a deletion** | | | |
| `private.open_account_deletion(uid)` | Owner | **Yes** | Asks in its first statement |
| `private.settle_deletion_address(uid, email)`, which also records a deletion for an account that is gone | Owner | **Yes** | The same |
| Direct `insert` or `update` of `account_deletions` | Owner | Refused | `deletion:protected`, ALWAYS |
| Changing when a deletion was opened, by hand or by claiming to be a function | Owner | Refused | `deletion:protected`, ALWAYS. Opening one always writes the present time, whatever the writer says |
| Removing or moving the record of an open deletion | Owner | Refused | `deletion:open`, ALWAYS |
| Closing a deletion, by hand or by claiming to be a function | Owner | Refused | `deletion:not-complete`, ALWAYS. Nothing can show that one is complete before gate H4, so nothing closes one, and there is no setting that lets a write through |
| **Invitations and addresses** | | | |
| `initialize_adult_participation`: claims an invitation. The only function an athlete can use on one | Athlete | No | Takes the owner lock. Refused for an address of an open deletion |
| `private.revoke_pilot_invite`, adding or editing an unclaimed invitation | Owner | No | Refused for an address of an open deletion, ALWAYS. Can only shut out |
| `private.end_unclaimed_invitation`, `private.shut_out_address` | Called by the two functions above and the triggers | No | Can only shut out. Each says it may write, for that statement |
| Changing or removing a row of `private.deletion_addresses` while its deletion is open | Owner | Refused | `deletion:open`, ALWAYS |
| A new or changed account | Supabase Auth | No | Two **ordinary** triggers on `auth.users`. See section 4 |
| **Cutover** | | | |
| `private.start_cutover(label)` | Owner | **Yes** | Locks the row, looks for open deletions itself, then for missing guards |
| `private.require_cutover(label)`, `private.clear_cutover(label)` | Owner | **Yes** | The same, and the label must match |
| Direct writes to `private.project_state` | Owner | Refused | `project-state:protected`, ALWAYS. Entering a cutover also looks for open deletions |
| **Migrations** | | | |
| The first installation of M1 | Owner | Cannot | Nothing exists to ask. The founders' freeze: `docs/ai/RUNBOOK-m1-first-install.md` |
| Every later migration | Owner | **Yes** | It must call `require_cutover` itself. `scripts/check-migration-cutover.mjs` looks at the files in CI |
| SQL run by hand in the dashboard | Owner | **Yes, by agreement** | Nothing checks it |
| **Outside the database** | | | |
| `scripts/delete-athlete-account.mjs` | Founder | Cannot | Refuses to change anything, on every project: `docs/ai/RUNBOOK-deletion.md`, section 6b |
| Deleting an Auth user in the dashboard | Founder | Cannot | Nothing prevents it. An open deletion stays open afterwards |

Drafts, publishing and unpublishing do not ask, on purpose. An athlete can always take their page down.

## 3. When a guard is switched off

- `start_cutover`, `require_cutover`, `clear_cutover`, `open_account_deletion` and `settle_deletion_address` do not depend
  on triggers for the rule. They lock the row and look for themselves.
- `private.guards_off()` names every guard that is missing or switched off. A cutover does not start, go on or end while there is
  one (`guards-off:…`).
- It looks at names and state only. An owner who replaces a guard's function with an empty one is not noticed.
- Nothing shows what was written while a guard was off. That is what "Maintenance" in `db/m1/README.md` is for.

## 4. Replica mode

It skips ordinary triggers **and foreign-key actions**. Tested locally:

| Guard | Runs? | Why |
| --- | --- | --- |
| On `project_state`, `account_deletions`, `deletion_addresses`, and `guard_ended_invitation` | Yes, ALWAYS | Our tables, and these guards only refuse |
| `guard_pilot_invite` | Yes, ALWAYS | From `02`, which is frozen; `05` makes it run always. Before, that mode could hand an invitation claimed by an account being deleted to another account, and revive it |
| `guard_invitations_truncate` | Yes, ALWAYS | `TRUNCATE` runs no row trigger. Emptying the table and loading an older copy could let a deleted address back in |
| `guard_published_username`, and the two on `private.published_usernames` | Yes, ALWAYS | A published username stays with its account |
| The two on `auth.users` | **No** | Only the table's owner may make a trigger ALWAYS. On hosted Supabase that is Supabase, not us. It would also run during a restore of accounts, where the other tables may not be there yet |

What can go wrong: an account being deleted gets a new verified address in that mode. Its unused invitation is not
ended. While the account exists nobody else can claim it. Once the account is removed, somebody could. Running
`open_account_deletion` again before that repairs it.

**The hosted gate for this stays blocked.** Not known: whether our role may add the triggers at all, how Supabase Auth behaves
with them, and what a hosted restore runs as.

**What is supported.** Work in that mode is not a supported way to change these tables. The guards above are there so that a restore or a
mistake cannot quietly undo a deletion's protection. They do not resist an owner who means to: the owner can switch any of them off,
replace its function, or drop it. What a restore may and may not do is in `db/m1/README.md`, "Maintenance".

**A published username, written by hand.** Only the tables' owner can write a live row directly. At `READ COMMITTED` such a write sees every
username that was ever published. Above it, it could miss one published a moment ago, so adding a live row, or changing its username or owner, is
refused there (`25000`). Unpublishing is not.

## 5. What this does not cover

- An owner who intends to get around it.
- Superusers, and Supabase's platform roles on a real project, which were not looked at. The question to ask one is written:
  [`m1-hosted-role-check.sql`](m1-hosted-role-check.sql).
- An owner who switches the guard on `account_deletions` off, closes a record, and switches it on again. `guards_off()` then sees nothing.
- The first installation, and every project from before M1.
- A migration's text can pass the check and still call something harmful. The check approves nothing.
