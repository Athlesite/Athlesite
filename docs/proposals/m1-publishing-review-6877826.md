# Independent review of the M1 publishing work, commit `6877826`

Date: 2026-12-22. Verdict: **REVISE**, and REVISE separately for `05`.

Codex CLI (gpt-6.2-sol, high effort), one round, read-only and static. It ran no tests and contacted nothing.
The findings below are the reviewer's own words. What was done about them is in
`m1-publishing-amendments.md`, section 5. **This record approves nothing.**

## Summary

REVISE — PUB-001 partly fixed, PUB-002 partly fixed, PUB-003 partly fixed, PUB-004 fixed, PUB-005 partly fixed, PUB-006 fixed within the local test model, PUB-007 partly fixed. Separate verdict for 05: REVISE. The founder's expiry contract is not enforceable by the current SQL. Hosted permission verification, independent release approval, publisher implementation, Storage controls and deletion completion remain outstanding. The SQL is not ready for integration into a controlled nonproduction release candidate.

## Findings

### PUB-001C (high)

`db/m1/04_publishing.sql:265–315,754–763`

The permission audit checks table and column ACLs but omits function ACLs. An inherited default EXECUTE privilege on commit_publication can survive the explicit revocations without causing unexpected_writers() to reject the installation. The intended publisher-only boundary would consequently be unenforced after publishing is enabled.

**Smallest correction:** Validate effective function execution privileges, including inherited and assumable roles, against the approved executor list before installation and activation.

### PUB-001D (medium)

`db/m1/04_publishing.sql:294–312`

The authenticated DELETE exception is evaluated against the original grant recipient. The audit consequently misses effective DELETE privileges inherited by another role, including a role with BYPASSRLS. The check also limits owner-membership inspection to four named roles. These gaps exist immediately after installation under an affected role configuration, independently of the publishing switch.

**Smallest correction:** Validate effective deletion permissions and owner-role membership across all nonadministrative roles. Explicitly identify trusted administrative exceptions.

### PUB-002E (medium)

`scripts/lifecycle/orchestrator.mjs:425–438,931–932`

The founder's migration attestation is cached for the entire run. A project can change its migration state while a legacy deletion is underway, and stale API metadata can continue returning the original missing-object responses. The later handoff or completion phase can therefore rely on an obsolete project classification. This becomes reachable during M1 cutover, even with publishing disabled.

**Smallest correction:** Require an authoritative legacy-project classification that remains valid throughout deletion and prevent overlap between legacy deletion operations and M1 cutover.

### PUB-002F (medium)

`scripts/delete-athlete-account.mjs:510–516`

The CLI announces that an operation is verified complete and its inventory may be discarded before evaluating the current verification verdict. A resumed operation with a stored verified-complete checkpoint and a failed owner verification produces contradictory completion instructions. This is reachable in the current deletion CLI.

**Smallest correction:** Emit the completion message only after the current verification has established that completion is valid. Cover this reporting branch with a regression test.

### PUB-003B (high)

`db/m1/04_publishing.sql:228–247,726–731`

The expiry constraint trigger validates at its own execution time. PostgreSQL does not guarantee that this is the final validation event before an irreversible commit. Other deferred work may follow it, and constraint timing can be changed within the transaction. The existing test at scripts/m1-publishing-suite.mjs:1012–1019 explicitly accepts publication after an early constraint check and subsequent expiry. The founder's final-validation requirement therefore remains unmet. Reachable after publishing is enabled.

**Smallest correction:** Establish an enforceable transaction boundary for the approved validity check and verify its semantics across deferred work and transaction completion. Obtain a revised founder decision if the selected architecture cannot enforce that boundary.

### PUB-005C (medium)

`scripts/check-draft-storage-policies.mjs:88–110,192–208`

The baseline now detects unexpected files, and the metadata cannot explicitly award approval. However, both the expected baseline and the checking program are supplied by the change undergoing review. The repository contains no independently anchored enforcement of the approved content. The PR-triggered workflow in .github/workflows/ci.yml:6–9,29–50 evaluates the submitted checkout. This affects release approval today.

**Smallest correction:** Require independent approval of exact release content and protect changes to the baseline, guard, workflow and release manifest through controls outside the author's unilateral authority.

### PUB-007B (medium)

`scripts/m1-publishing-postgres.test.mjs:187–193`

The idle-in-transaction timeout test accepts an unspecified SQLSTATE whenever psql ends. An unrelated connection termination also releases its locks and can satisfy the subsequent assertion. The test can therefore pass without demonstrating that PostgreSQL enforced the intended timeout. This affects test evidence now.

**Smallest correction:** Require authoritative evidence of SQLSTATE 25P03 or independently corroborate the server's termination reason. Treat missing evidence as inconclusive.

### INV-001 (high)

`db/m1/05_end_unclaimed_invitation.sql:34–44; db/m1/02_private_drafts.sql:234–245`

The new revocation locks an existing unclaimed invitation only. It does not coordinate with creation of an invitation for an address where no row currently exists. The frozen invitation guard also permits modification and deletion of unclaimed rows without protecting deletion-associated revocations. Consequently, an open deletion does not establish a durable address-level invitation boundary. Reachable with publishing disabled after installation.

**Smallest correction:** Add a reviewed invitation lifecycle that coordinates invitation creation and deletion-associated revocation, and requires an explicit authorized restoration decision while the deletion remains open.

### INV-002 (medium)

`db/m1/05_end_unclaimed_invitation.sql:67–81`

A retry after Auth removal fails for an account that never claimed an invitation, even if its account_deletions record and revoked_for association already exist. The existence check recognizes neither. This conflicts with the recovery procedure in docs/ai/RUNBOOK-deletion.md:225. Reachable after installation with publishing disabled following premature Auth removal.

**Smallest correction:** Recognize existing deletion records when retrying an operation. Preserve the distinction between a known deletion with an unavailable verified address and an entirely unknown UID.

## What it covered

- Verified HEAD at 6877826740a4543819218c9eb63a50060757996e and the supplied plan SHA-256. Examined changes against 55d6f2a and the approved specification at ee6d98b. The frozen 01–03 files and Supabase migrations have no changes in this diff.
- PUB-001. The explicit revocations at db/m1/04_publishing.sql:154–160 address direct service_role and authenticated writes. The ACL inspection at lines 281–315 covers unrelated direct table and column grants and pg_write_all_data membership. Remaining effective-role and function-grant gaps are recorded above. Traced frozen eligibility, claim, acceptance, draft creation and save functions in db/m1/02_private_drafts.sql:153–212,379–533,647–733. The unchanged unpublish function remains a privileged, owner-scoped withdrawal path at supabase/migrations/20261008000003_create_participation_functions.sql:435–463. Auth deletion cascades remain privileged writers. Public read functions do not publish.
- PUB-002. scripts/lifecycle/deletion-fence.mjs:24–34 and scripts/lifecycle/orchestrator.mjs:399–438 now require positive founder authorization in addition to API evidence. Normal M1 responses refuse destructive execution and Auth handoff. Traced phase selection, fresh identity checks, owner verification, public verification, persisted completion and CLI reporting at orchestrator.mjs:478–510,805–1055 and scripts/delete-athlete-account.mjs:452–518. Residual classification and reporting defects remain.
- PUB-003. Expiry is checked after locks, after publication writes, and when the deferred trigger executes at db/m1/04_publishing.sql:643–662,726–731,228–247. Long transactions, blocked locks and delayed publication are covered by those checks when they execute. The trigger firing is the exact additional validation point, but is not enforceably final. Deferred work can follow it. Savepoint rollback follows PostgreSQL constraint-event semantics and does not guarantee final trigger ordering. Two-phase prepare, where enabled, separates deferred validation from eventual commit. The trigger only covers pending-to-live updates, so privileged direct DML is outside that validation boundary. Commit durability and replication waits remain after trigger execution. The tests cover ordinary delayed commits and explicitly demonstrate the early-check limitation at scripts/m1-publishing-suite.mjs:975–1021.
- PUB-004. db/m1/04_publishing.sql:45–75 rejects existing profiles, legacy media rows, conflicting bucket names and unexpected or missing migration history. Tests at scripts/m1-publishing-sql.test.mjs:25–109 inspect refusal reasons and unchanged state. The final assembled migration must remain atomic. Storage uploads must be stopped and drained during cutover because the profile-table lock does not protect Storage.
- PUB-005. scripts/check-draft-storage-policies.mjs:88–148 replaces pattern-only migration detection with a broader baseline comparison and rejects repository approval claims. Tests at scripts/hosted-tests/h1-d/runner.test.mjs:936–1030 cover those properties. Independent review, protected branch rules, required review for approval-control changes and exact-content CI evidence remain necessary. A green static check is not release approval.
- PUB-006. scripts/m1-publishing-postgres.test.mjs:65–137 tests a non-superuser migration owner and a restricted publisher. scripts/m1-publishing-suite.mjs:67–89 checks object ownership and client schema permissions. The fixture deliberately grants BYPASSRLS and transfers ownership of the Storage stand-ins. Actual hosted ownership, role membership, default grants, schema access and Storage permissions require separate verification.
- PUB-007. scripts/postgres-container.mjs:38–48,84–95,123–175,191–198 establishes server and client deadlines and parses refusal evidence. The ordinary error tests distinguish SQLSTATE and DETAIL. Verbose psql output has documented parsing limitations, and the idle-disconnection assertion does not establish the specific refusal required.
- 05. db/m1/05_end_unclaimed_invitation.sql:21–89 uses the frozen confirmed_email helper at db/m1/02_private_drafts.sql:201–212. Matching follows ASCII lowercasing and PostgreSQL btrim's default space trimming, with exact normalized-address comparison. Existing claimed invitations belonging to another account are preserved. Same-owner claims serialize through the owner lock, and claims of an existing unclaimed invitation serialize through its row lock. The function returns separate deletion and invitation outcomes, preserves the original revocation timestamp on retries, and explicitly revokes EXECUTE from the named client roles. Tests at scripts/m1-publishing-suite.mjs:881–972 and scripts/m1-publishing-postgres.test.mjs:552–605 cover ordinary claims, revocation, rollback and address changes. The reinvitation and retry defects prevent approval.
- The return-type change in 05 is implemented by dropping and recreating the private function. The shared test adapter at scripts/m1-drafts-suite.mjs:127–132 accommodates both signatures, and the updated runbook consumes the new result. No dependent function requiring the old text signature was identified in the inspected frozen SQL.
- The legacy application still writes athlete_profiles through src/lib/profile-save.ts:348,440,725. Those writes require the separately planned application cutover. The unchanged legacy Storage policies, absent published bucket, absent publisher and absent sweeper remain explicit integration dependencies in docs/proposals/m1-publishing-amendments.md:64–78.

## Limits

- Static, read-only review only. No tests, migrations, application execution, file modifications or network requests were performed. No test result is asserted.
- The supplied PostgreSQL 17.11 executable and PGlite 0.3.16 support-file combination is not established as equivalent to the image pinned at scripts/postgres-container.mjs:20–22. Installation support files, catalog defaults, error formatting and concurrency behavior could differ. Require the pinned CI rerun of the publishing, draft and draft-field PostgreSQL suites, non-superuser ownership tests, expiry and invitation races, and adapter tests. Repeat cutover refusals on the pinned real server as well.
- Hosted Supabase roles, ownership, permissions, Auth email behavior, Storage state and API refusal responses were not inspected. The exact hosted controls and the branch-protection configuration remain unverified.
- Remaining founder and hosted dependencies include approval of an enforceable expiry design, publisher credential and hosting, H0–H6 as applicable, Storage quarantine, upload-drain bounds, deletion completion, public-design decisions and approval of the final migration and release manifest.
