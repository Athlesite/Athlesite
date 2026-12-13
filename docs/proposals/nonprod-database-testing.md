# Non-production database testing: requirements

Status: **preparation only.** No project has been created and nothing has been connected, applied
or provisioned. Each of those needs separate founder authorization.

## 1. Check migration histories first (read-only)

Do this for every persistent Supabase project, before choosing a migration order.

**Simplest, no tooling or secrets:** in each project's dashboard, open Database → Migrations and
note the applied versions. Do not edit anything there.

Record, for each project: a label (never the project ref, since this repository is public), the
date, the person, and the applied versions. Compare with `supabase/migrations/`:

| Versions | What it is | Expected in production, per the October 2026 record |
| --- | --- | --- |
| `20260825000001` to `20261012000001` | 11 files | applied |
| `20261013000001`, `20261014000001` to `...0003` | 4 guardian files | **not** applied |

- Any guardian version applied anywhere rules out moving those files.
- A version in a database that is not in the repository means stop and investigate.
- Check the Ops project too: it should show none of these.
- Also check work not pushed to GitHub for migration files.

`supabase migration list` gives the same answer from the CLI, but needs a linked project and its
database password. See the linking hazard below.

## 2. The disposable project

| Requirement | Detail |
| --- | --- |
| Separate project | never production or Ops; no copied data |
| Cost | the founder confirms in the dashboard whether another project is billed, before creating it |
| Postgres major version | same as production (the founder reads it from the dashboard) |
| Plan and CDN | signed URL caching can differ by plan. Match production's plan, or treat photo URL results as not transferable |
| Project settings | match what the tests depend on: email OTP sign-in, access token lifetime 1800 s, private `athlete-media` bucket (created by migration) |
| Test identities | at least four: invited adult, second invited adult, uninvited, and revoked or minor |
| Sign-in | built-in email is heavily rate limited. Use dashboard-created test users or addresses the founders control; no real athletes |
| Secrets | project URL, publishable key and database password stay with the founder or in an ignored local file. No service-role key is needed by the app tests |
| Teardown | delete the project when testing ends |

## 3. Linking hazard

The CLI remembers one linked project per checkout (`supabase/.temp/`). Linking the test project in
a checkout that is linked to production replaces that link, and a later `db push` goes to whichever
is current.

Use a **separate clone** for the test project. Run `supabase migration list` and confirm the
target before every push. This repository's Claude settings block the Supabase CLI, so a founder
runs these commands.

## 4. Applying the files

A push to an empty project applies all 15, including the guardian arming file. Two limits:

- The guardian SQL has no recorded execution on any database, so the push may fail on it.
- It does not rehearse the production sequence, which must stop before arming.

## 5. What the project must be able to answer

Before the draft SQL is written, if the design depends on it:

1. May a trigger be created on `storage.objects`, and does it run when a signed upload completes?
2. How long does a signed upload URL live, and can an upload accepted before expiry finish after?
3. Does an overwrite keep the object `id` and change `version`?

Before the cutover migration is applied to production:

4. When does a signed download URL stop working after the object is deleted, cold and cached?
5. The acceptance tests in the private-draft proposal, including races, with rollback rehearsed.

Question 1 decides the photo design, so it should be answered first. It needs a small throwaway
SQL probe on the test project, which is not a migration but still needs approval.

## 6. Running tests

`psql` is blocked by an Application Control policy on the authoring machine (`NOW.md`), and there
is no local Postgres. Tests of the app's access paths can run as Node scripts against the REST and
Storage APIs. Concurrency and fixture setup that need SQL require a machine with `psql`, or the
test project's SQL editor with founder approval.

## Founder actions, in order

1. Read and record the migration histories.
2. Authorize creating the test project, after checking cost.
3. Authorize the Storage probe (question 1).
4. Decide who runs CLI and SQL steps.
