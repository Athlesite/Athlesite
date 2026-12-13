# Non-production database testing: inventory and plan

Status: **preparation only.** Nothing has been resumed, created, connected, linked, applied or
provisioned. Each of those needs separate founder authorization.

Aligned with `main` @ `f90e99e` and the private-draft specification in PR #40 (not yet merged).
Gate names such as H0 and H1-D are defined there, section 12. This file is the plan for running
them.

## 1. Project inventory

Founder-reported on 2026-12-13: three projects, **all inactive, all PostgreSQL 17**. Attempts to
read their migration histories timed out, so **no history has been verified**.

**Nothing in the repository maps a dashboard project name to an environment.** It records only an
"Athlete" project (production, the one this repository links to) and an "Ops" project. The link
itself is in a gitignored folder, and this checkout has none.

| Dashboard name | Environment | Evidence | Migration history |
| --- | --- | --- | --- |
| Athlesite | **unknown** | Could be the original shared project, which the records say was kept for Ops. Unconfirmed | unverified |
| Athlesite Athlete | **unknown** | The name resembles the recorded production project. Unconfirmed | unverified; the record for production says 11 applied |
| Athlesite Runtime Acceptance | **unknown** | The name matches the guardian acceptance work, but the repository has no record of this project | unverified; may hold guardian migrations |

Also open:

- No project on the list is named Ops. It is one of the three or somewhere else.
- `NOW.md` describes production as live, dated October 2026. If production is one of these
  projects, it is not running today.

What the records do establish: production had migrations through `20261012000001`, no athlete data
and no accounts; no staging project is documented; `supabase/config.toml` sets PostgreSQL 17.

**To settle the mapping without resuming anything**, a founder compares each project's reference in
the dashboard with the one in their linked checkout (`supabase/.temp/project-ref`) and, for Ops,
with the Ops app's configuration. Record only the label and role here, never the reference: this
repository is public.

## 2. Resuming and inspecting

Before resuming any project, the founder checks in the dashboard:

1. **Restore deadline.** Supabase's
   [pausing guide](https://supabase.com/docs/guides/platform/free-project-pausing) currently gives
   paused Free projects one year; an
   [older notice](https://supabase.com/changelog/27497-paused-free-plan-projects-are-restorable-for-90-days)
   said 90 days. Trust the date the dashboard shows.
2. **Plan and slots.** Free accounts get
   [two active Free projects](https://supabase.com/docs/guides/platform/billing-on-supabase), and
   paused ones do not count. So all three cannot run at once on Free, and a new test project takes
   one of the two slots. On a paid plan each running project adds compute cost.
3. **What resumes with it.** The project's API becomes reachable again, and any scheduled jobs or
   functions may run. Check nothing unexpected is configured.

Resume **one project at a time**, the likely production project first. Then read only:

- Dashboard → Database → Migrations: note the applied versions. Edit nothing.
- Record the label, role, date, person and versions, and whether accounts, profile rows and Storage
  objects are zero.
- Pause it again if it is not needed.

A connection that times out proves nothing about the history. Do not link, push or repair to find
out.

Compare with `supabase/migrations/` (15 files):

| Versions | What it is | Expected in production |
| --- | --- | --- |
| `20260825000001` to `20261012000001` | 11 files | applied |
| `20261013000001`, `20261014000001` to `...0003` | 4 guardian files | **not** applied |

A version that is not in the repository means stop and investigate. Ops should show none of these as
new work, though the original shared project may still hold the first three. Also check for migration
files that were never pushed to GitHub.

## 3. The isolated test environment

**Recommended: a new, empty hosted project.** Do not repurpose one of the three: their contents are
unknown, and the Runtime Acceptance project may be needed as evidence. A local Supabase stack could
run the SQL and race tests, but not the hosted Storage, signing-key or caching gates.

| Requirement | Detail |
| --- | --- |
| Data | none copied; never production or Ops |
| PostgreSQL | 17, the same as all three projects |
| Plan | match production's. Caching can differ by plan, so otherwise the photo link results do not transfer |
| Settings | email OTP sign-in, access token lifetime 1800 s |
| Test accounts | four: invited, second invited, uninvited, revoked. Addresses the founders control; no real athletes |
| Secrets | stay with the founder or in an ignored local file. Never in chat, the repository or CI |
| Teardown | delete the project when testing ends |

**Protecting existing links.** The Supabase CLI remembers one project per checkout. Linking the test
project in a checkout linked to production replaces that link, and a later `db push` goes to the
wrong database.

1. Make a **separate clone**, used only for testing, and label the folder clearly.
2. Link only that clone, and give it its own `.env.local` holding only test values.
3. Before every push, run `supabase migration list` and confirm the target. A CLI login reaches
   every project in the account, so the clone protects the default target, not the others.

This repository's Claude settings do not pre-approve the Supabase CLI and deny edits under
`supabase/`, so a founder runs these steps.

## 4. Guardian migrations: the open decision

`db push` applies every file a database lacks, so the four guardian files would go to production
together with the draft migration, including the one that arms a hook on every API request.

| Option | Consequence |
| --- | --- |
| A. Finish guardian first | Draft work waits for every gate in `RUNBOOK-phase2-acceptance.md` |
| **B. Move the four files aside (recommended if clean)** | A reviewed PR moves them out unchanged, with the contracts that name their paths. They return later with newer timestamps, arming last |

**B is allowed only if no database the founders intend to keep has any of the four applied.** If
Runtime Acceptance has them, the founders first decide whether to keep it or retire it. The decision
waits for section 2.

It also sets the test database: with B, it gets the 11 base files and then the draft migration. With
all 15 files in place, a push to an empty project also arms the hook, which the production sequence
must not do in one step, and runs guardian SQL with no recorded execution anywhere.

## 5. What to test, in order

The current design publishes **protected copies**: private drafts in one bucket, published photos in a
second bucket no athlete can write, and a separate publisher process. An earlier design used a
trigger on `storage.objects`; that question is dropped.

| Stage | Gates | What it needs |
| --- | --- | --- |
| 1. Feasibility, before choosing publisher hosting | **H0**: can a token be limited to the publisher's few rights? **H1**: is the published bucket closed to athlete writes and to listing? | Test project, throwaway roles and policies |
| 2. Timing | **H2**: when do old download links stop working? **H4**: how late can an upload still finish? | Test project on production's plan |
| 3. M1, draft photos closed | **H5** races and failures, **H6** migration order and rollback | Approved M1 SQL |
| 4. M1b, draft photos opened to their owner | **H1-D** privacy proof, **H1-R** rollback rehearsal | Stage 3 passed, approved M1b SQL |
| 5. Publisher | **H3**: maximum run time and upload completion | Publisher built, credential approved |

If H1-D or H1-R fails, or cannot be completed, athletes get no draft photo access and publishing
stays off.

Stage 1 uses throwaway SQL on the test project. It is not a migration, but it still needs approval.

**Running them.** Access tests can run as Node scripts against the REST and Storage APIs. Races and
setup need direct SQL: `psql` is recorded as blocked on the authoring machine (`NOW.md`), so use
another machine, or the test project's SQL editor where one session is enough.

## 6. Founder actions, in order

1. Confirm which project is production, Ops and Runtime Acceptance (no resume needed).
2. Check restore deadlines, plan and slots.
3. Approve resuming named projects, one at a time, for a read-only history check, and record it.
4. Decide on the guardian files: A or B.
5. Approve creating the test project and its cost, and name who runs CLI and SQL steps.
6. Approve the stage 1 throwaway SQL and a **test-only** publisher token.
