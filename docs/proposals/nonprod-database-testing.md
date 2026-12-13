# Non-production database testing: inventory and plan

Status: **preparation only.** No test project exists and nothing has been linked or applied. Each step
needs separate founder authorization.

Aligned with `main` @ `846d062` and the private-draft specification in PR #40 (not yet merged).
Gate names such as H0 and H1-D are defined there, section 12. This file is the plan for running
them.

## 1. Project inventory

Migration histories, read live and read-only by a founder on 2026-12-13:

| Project | Role | Applied | Detail |
| --- | --- | --- | --- |
| Athlesite Athlete | **production** | 11 | The base set, through `20261012000001`. No guardian migration |
| Athlesite | **Ops**, the original project | 2 | `20260905191404_harden_ops_permissions`, `20260906145046_mission_control_phase4`. No athlete migration |
| Athlesite Runtime Acceptance | guardian acceptance | 23 | The 11 base, the 4 guardian files in this repository, then 8 more through `20261019000001_guardian_send_reservations` |

**What this does not show.** A history lists versions. It does not prove that the database still matches
the files, nor what the deployed application does.

**Runtime Acceptance is past what this repository records.**
- Eight of its 23 migrations are on no GitHub branch or pull request. They were found on 2026-12-13,
  committed but not pushed, in a founder's local clone. Until they are backed up, that is the only known
  copy. File names match the history; whether their contents match what was applied is not checked.
- It has the arming migration, `20261014000003`, so every API request there may run the guardian hook.
  The history does not show whether the hook is still on.
- `docs/ai/RUNBOOK-phase2-acceptance.md` still expects 14 migrations there and says nothing has run. Do
  not follow its steps on that project until its owner updates it.

## 2. Resuming and inspecting

The history check is done. This applies if a paused project ever has to be resumed. First, the
founder checks in the dashboard:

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

Resume **one project at a time**, read only, and pause it again if it is not needed. A connection that
times out proves nothing about the history. Do not link, push or repair to find out.

Before M1 is released, read every history again. The expected versions are in the specification,
section 14. A version that is not expected means stop and investigate.

## 3. The isolated test environment

**Recommended: a new, empty hosted project.** Do not repurpose one of the three. Runtime
Acceptance in particular has 12 migrations production lacks, so a pass there says nothing about
production, and it belongs to the guardian work. A local Supabase stack could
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

1. Build a **release folder** as the specification describes (section 14): exactly the 11 base files and
   M1, outside every checkout.
2. Link only that folder. Test values for the app go in their own `.env.local`, never in a checkout used
   for production.
3. Before every push, confirm the project reference, the exact remote history and the dry-run list. A CLI
   login reaches every project in the account, so the folder protects the default target, not the others.
4. Pin the CLI version. In version 3, `supabase db push` targets the local database unless given
   `--remote`.

Rehearse the refusals here first: a wrong project, an unexpected remote version and an extra file must
each stop the release.

This repository's Claude settings do not pre-approve the Supabase CLI and deny edits under
`supabase/`, so a founder runs these steps.

## 4. Guardian migrations: decided

**The four guardian files stay exactly where and as they are.** They are kept out of a draft release by
building the release folder without them, not by moving them.

An earlier version of this plan recommended moving them aside, provided no database being kept had
them applied. Runtime Acceptance has all four, and the founders have ruled out moving or renaming them.

The test database gets the 11 base files and then M1, the same as production will. Testing M1 together
with guardian is later work, on another empty project, once the eight unpushed files are in GitHub.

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

**Before any hosted project,** PR #46 runs the M1 SQL on a real PostgreSQL 17 server in GitHub Actions, at no
cost. Races and row-level security with stand-in roles can be tested there first. Supabase's own roles,
sign-in, Storage and the publisher credential cannot.

## 6. Founder actions, in order

1. ~~Confirm each project's role and read its history.~~ **Done 2026-12-13.**
2. Back up the eight guardian migration files. They are found, but exist only in one local clone.
3. ~~Decide on the guardian files.~~ **Decided 2026-12-13:** unchanged, with a separate release folder.
4. Check plan and free project slots.
5. Approve creating the test project and its cost, and name who runs CLI and SQL steps.
6. Approve the stage 1 throwaway SQL and a **test-only** publisher token.
