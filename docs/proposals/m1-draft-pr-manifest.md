# Proposed scope of a focused draft pull request for M1 publishing

> **The draft pull request exists: #54, opened from this list at `6df1cdc`. It is a draft and UNACCEPTED.** This file was written before it, and
> says what was planned. Whoever changes the pull request must keep it a draft and
> **UNACCEPTED**.

## Source

| | |
| --- | --- |
| Base | `origin/main` at `cf2ad48`. A local `main` may be older: check the commit |
| Source | The local branch `claude/m1-project-state-2`: the commit that added this file, on top of `9baf93a` |
| Why not the branch itself | It also carries the local Studio, the draft editor, and the hosted runners of H0, H1 and H1-D: more than 260 files, most of them in other pull requests or not ready |

## History to keep in the description

Copying files loses it, so the pull request must state it.

| Commit | What | Independent review (Codex, read-only) |
| --- | --- | --- |
| `a067a22` | `studio-lab` reserved, `03` | None of its own |
| `b3c936d`, `f56e069`, `fb27b8d` | The SQL guard and the candidate M1b files | Reviewed as part of the H1-D work. The candidates stay unaccepted |
| `dd0ef73` | `04` | REVISE |
| `55d6f2a` | Answers the first | REVISE |
| `6877826` | `05` added | REVISE, `m1-publishing-review-6877826.md` |
| `bdbce67` | Answers the third | REVISE, `m1-publishing-review-bdbce67.md` |
| `fcf8496`, `45ba253` | The specification, copied and then amended as both founders approved | |
| `f691de3` | Answers the fourth | REVISE, `m1-publishing-review-f691de3.md` |
| `9baf93a` | `06` added | REVISE, `m1-publishing-review-9baf93a.md` |
| The source commit above, in the pull request as `6df1cdc` | Answers the sixth | With the next one |
| `8fe03f6` | Answers the founder review of the pull request | REVISE, `m1-publishing-review-8fe03f6.md` |
| `75353c4` | Answers the seventh | REVISE, `m1-publishing-review-75353c4.md` |
| `5f0304c` | Answers the eighth | REVISE, `m1-publishing-review-5f0304c.md` |

> **Added after the founder review of pull request #54 (at `6df1cdc`):** the corrections, two new files (marked **new**), the review
> records, and `docs/ai/DECISIONS.md`. The seventh review said REVISE; the answers to it are there too. The eighth, of those answers, also said REVISE; its four findings are answered too. The ninth said REVISE for two low points about the read-only role check, which are open. They are on a local branch on top of that commit. The pull request does not have them until both
> founders allow it.

## Files: 56, of which 12 change a file that is on `main`

### Working SQL. Not a migration (4)

- `db/m1/03_reserve_studio_lab_slug.sql`
- `db/m1/04_publishing.sql`
- `db/m1/05_end_unclaimed_invitation.sql`
- `db/m1/06_project_state.sql`

### Release guards, and what they compare with (6)

- `scripts/check-draft-storage-policies.mjs`
- `scripts/check-draft-storage-policies.test.mjs`
- `scripts/check-migration-cutover.mjs`
- `scripts/check-migration-cutover.test.mjs`
- `scripts/hosted-tests/h1-d/reviewed-sql.json`
- `scripts/hosted-tests/h1-d/supabase-baseline.json`

### Candidate Storage SQL. Listed by the guard; **not releasable, and it contradicts the amended specification** (7)

- `docs/proposals/h1-d/bucket.sql`
- `docs/proposals/h1-d/m1b-r.sql`
- `docs/proposals/h1-d/m1b.sql`
- `docs/proposals/h1-d/preflight-bucket.sql`
- `docs/proposals/h1-d/preflight-m1b.sql`
- `docs/proposals/h1-d/verify-closed.sql`
- `docs/proposals/h1-d/verify.sql`

### Deletion tool: refuses more than before (9)

- `scripts/delete-athlete-account.mjs` (changes a file on `main`)
- `scripts/lifecycle/binding.mjs` (changes a file on `main`)
- `scripts/lifecycle/cli.test.mjs` (changes a file on `main`)
- `scripts/lifecycle/deletion-fence.mjs`
- `scripts/lifecycle/deletion-fence.test.mjs`
- `scripts/lifecycle/orchestrator.mjs` (changes a file on `main`)
- `scripts/lifecycle/orchestrator.test.mjs` (changes a file on `main`)
- `scripts/lifecycle/report.mjs`
- `scripts/lifecycle/report.test.mjs`

### Tests and the local PostgreSQL they use (13)

- `scripts/m1-draft-fields-suite.mjs` (changes a file on `main`)
- `scripts/m1-drafts-suite.mjs` (changes a file on `main`)
- `scripts/m1-hosted-role-check.test.mjs` (**new**)
- `scripts/m1-project-state-postgres.test.mjs`
- `scripts/m1-project-state-sql.test.mjs`
- `scripts/m1-project-state-suite.mjs`
- `scripts/m1-publishing-postgres.test.mjs`
- `scripts/m1-publishing-sql.test.mjs`
- `scripts/m1-publishing-suite.mjs`
- `scripts/m1-reserve-studio-lab.test.mjs`
- `scripts/postgres-container.mjs` (changes a file on `main`)
- `scripts/postgres-container.test.mjs`
- `scripts/postgres-local.mjs`

### Application: one reserved username (1)

- `src/lib/athlete-profile.ts` (changes a file on `main`)

### Documents and review records (16)

- `db/m1/README.md` (changes a file on `main`)
- `docs/ai/DECISIONS.md` (changes a file on `main`; **new here**)
- `docs/ai/RUNBOOK-deletion.md` (changes a file on `main`)
- `docs/ai/RUNBOOK-m1-first-install.md`
- `docs/proposals/m1-draft-pr-manifest.md`
- `docs/proposals/m1-hosted-role-check.sql` (**new**. Read-only, and not run on any project)
- `docs/proposals/m1-publishing-amendments.md`
- `docs/proposals/m1-publishing-review-5f0304c.md` (**new**)
- `docs/proposals/m1-publishing-review-6877826.md`
- `docs/proposals/m1-publishing-review-75353c4.md` (**new**)
- `docs/proposals/m1-publishing-review-8fe03f6.md` (**new**)
- `docs/proposals/m1-publishing-review-9baf93a.md`
- `docs/proposals/m1-publishing-review-bdbce67.md`
- `docs/proposals/m1-publishing-review-f691de3.md`
- `docs/proposals/m1-trust-boundary.md`
- `docs/proposals/private-draft-m1-spec.md`

Leave out: the H1-D, H0 and H1 runners, the Studio, the draft editor and client, and `.claude/`. Take `src/lib/draft-fields.ts` as it is on `main`.

## Overlap with open pull requests

Only #40 has one of these files, `private-draft-m1-spec.md`. The version here is that one with the approved amendments. Keep the
amended one, and say so in both.

## References that will be broken

| Missing | Mentioned in | Where it is |
| --- | --- | --- |
| `docs/proposals/account-deletion-invitations.md`, `private-draft-cutover.md`, `private-draft-publish.md` | The specification, and one review record | #40 or its branch. Merge that first, or say so |
| `docs/proposals/h0-h1-results.md` | The specification | #42 |
| `scripts/hosted-tests/h1-d/operations.json` | `h1-d/m1b.sql`, a comment | The H1-D runner, left out |
| `scripts/hosted-tests/h1-d/runner.test.mjs` | One review record | The same. A record of what was reviewed is not edited |
| `scripts/hosted-tests/b2-p4a/sql-freeze.manifest.json` | `03`, a comment. `03` is frozen | Left out |

None is read by a program or a test.

## Before it is opened

1. Put exactly these files on a new branch from `main`, and run every check there: the results of the full branch do not carry over.
2. CI must show the tests in its own `postgres:17.12` container. Locally only 17.11 was used.
3. Both release guards run in CI as part of `npm test`. They are in the change they check, so they approve nothing.
4. Say in the description: publishing is off, there is no publisher, nothing is a migration, and nothing here was tried on a
   hosted project.
