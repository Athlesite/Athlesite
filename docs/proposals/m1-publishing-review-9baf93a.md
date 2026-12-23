# Independent review of the M1 publishing work, commit `9baf93a`

> **UNACCEPTED REVIEW EVIDENCE.** The verdict is REVISE. This record approves nothing.

Date: 2026-12-22. Codex CLI (gpt-6.2-sol, high effort), one round, read-only and static. It ran no tests and
contacted nothing. The findings are the reviewer's own words. What was done about them is in
`m1-publishing-amendments.md`, section 5.

## Summary

INV-001B unresolved, INV-001C unresolved, INV-002B unresolved. The original reproduction cases are addressed through the intended functions with ordinary triggers enabled, but privileged maintenance and direct deletion-record writes leave gaps. Deletion/cutover mutual exclusion works with the installed guards enabled, including in replica mode. It fails through certain callable functions when the guards are disabled. New publishing during a later cutover does not violate the approved coordination contract. The proposed focused PR appears to include the application and test dependencies, but omits the required SQL release guard. HOLD for preparing the draft PR until the findings are corrected.

## Findings

### STATE-001 (high)

`db/m1/06_project_state.sql:219-243`

start_cutover delegates its entire open-deletion check to guard_project_state. With that trigger disabled or dropped, a founder can call the normal start_cutover function successfully while an open deletion exists. The project then commits an explicitly forbidden state. Reachable after M1 installation.

**Smallest correction:** Call require_no_open_deletion explicitly after acquiring the project-state row lock. Retain the trigger check for direct writes and cover the disabled-trigger case in PostgreSQL tests.

### STATE-002 (medium)

`db/m1/06_project_state.sql:164-187`

The renamed open_account_deletion_locked and settle_deletion_address_locked functions remain executable by their owner. They do not independently check project state. A founder calling either during a cutover with guard_account_deletion disabled can create an open deletion. With the trigger enabled, these entry points also acquire the owner lock before the project-state lock, contrary to section 4. Reachable after M1 installation.

**Smallest correction:** Put the project-state check directly at the beginning of both deletion implementations and remove the independently callable ungated versions.

### INV-004 (medium)

`db/m1/06_project_state.sql:124-143`

The new guard explicitly allows direct insertion and reopening of deletion records during normal state. Such writes bypass the invitation settlement and unpublishing operations in 05:311-337. For example, directly opening a deletion for an account with an unused invitation creates no deletion_addresses association. After removing its Auth row, another UID can claim that invitation through 02:418-438. Directly reopening a closed record also preserves its previous address_settled_at, allowing a subsequent retry to report already_settled for the reopened deletion. Reachable after M1 installation through founder SQL.

**Smallest correction:** Restrict opening and reopening to the deletion functions, including their address settlement and timestamp-reset operations. Keep direct-write refusal tests for cutover state and add normal-state tests covering these bypasses.

### INV-005 (medium)

`db/m1/05_end_unclaimed_invitation.sql:95-97,214-227`

The invitation guard and both Auth triggers remain ordinary triggers. A privileged maintenance session using session_replication_role = replica skips them. Restore a deleted UID with a different verified address in that session, then remove it. The new invitation remains usable, its address association is missing, and the old settlement timestamp can produce already_settled. The four ALWAYS triggers in 06 do nothing to prevent this sequence. Reachable after M1 installation by a sufficiently privileged maintenance session.

**Smallest correction:** Make the invitation and Auth guards fire in replica mode, subject to hosted privilege verification. Test restored accounts and address changes in that mode. Explicitly prohibit and require reconciliation after maintenance that disables or drops those guards.

### LOCK-001 (medium)

`db/m1/05_end_unclaimed_invitation.sql:119-139,317-332`

The sorted-address loop does not resolve every cross-account invitation lock cycle. Two eligible accounts can retain their original claimed invitations while changing their verified addresses to each other's original addresses. Concurrent deletion openings first update their respective claimed invitations through end_participation in 02:274-283. Each then attempts INSERT ON CONFLICT against the other's claimed invitation before checking its owner. PostgreSQL's unique-conflict check can wait for the concurrent update, forming a cycle. PostgreSQL rolls back one deletion with 40P01. The swap test at scripts/m1-project-state-postgres.test.mjs:414-429 covers unclaimed invitations only. Reachable after M1 installation.

**Smallest correction:** Recognize an existing claimed invitation before attempting insertion against its key. Add a two-session regression case involving swapped verified addresses and two claimed invitations.

### PUB-002G-2 (low)

`scripts/lifecycle/orchestrator.mjs:522-529`

The resumed-plan fix logs a message beginning with PLAN: nothing was changed. The report renderer at scripts/lifecycle/report.mjs:45-48 recognizes only messages beginning with execute would be refused. Consequently, its final output still instructs the founder to rerun execute despite CUTOVER_NOT_EXCLUDED. The new orchestrator test checks message inclusion and misses the rendered instruction. Reachable now. Destructive execution remains blocked.

**Smallest correction:** Use the same refusal-message format in initial and resumed plans, or pass structured refusal information to the renderer. Test the final report for a resumed blocked operation.

### MIG-001 (high)

`docs/ai/RUNBOOK-m1-first-install.md:113-120`

Later migration enforcement consists of a procedural instruction to call require_cutover. Nothing prevents a migration author from omitting it and applying changes while a deletion is open. The candidate m1b.sql and m1b-r.sql demonstrate SQL transactions without this check. Their existing policy mismatch is separately acknowledged. The coordination enforcement gap remains reachable once M1 is installed.

**Smallest correction:** Require a protected release check that identifies migrations requiring exclusion and verifies the matching require_cutover call inside the migration transaction. Incorporate that check into the release procedure. The founders must approve the release mechanism.

### INSTALL-001 (medium)

`docs/ai/RUNBOOK-m1-first-install.md:62-95`

The first-install procedure requires that uploads stop but supplies no drain verification or post-install legacy-object check. An outstanding upload can complete after the empty-bucket query in 04:60-61. The profile-table lock does not protect Storage, as 04:44-45 acknowledges. Section 10 of the specification requires rechecking the legacy bucket after the proven upload drain. Reachable during the first installation.

**Smallest correction:** Make stopping and draining legacy uploads an explicit verified prerequisite. Require both founders to confirm the drain and repeat the legacy-object check before ending m1-install.

### RELEASE-001 (medium)

`scripts/check-draft-storage-policies.mjs:136-150,194-211`

The focused copy omits the SQL policy/hash guard, its baseline and reviewed-SQL manifest, and its regression tests. upstream-main has none of these files. Consequently the proposed PR imports a specification whose section 2 requires a static CI policy check while omitting the implementation of that check. The six-file assembly verification is also lost. A successful npm test on the focused copy would provide no evidence of those protections. Reachable in the proposed PR.

**Smallest correction:** Include the guard, a focused manifest and baseline, and its independent regression tests, without importing the unrelated hosted-test runner. Wire the check into required CI. Preserve the distinction between hash consistency and independent release approval.

### RELEASE-002 (low)

`docs/proposals/private-draft-m1-spec.md:401,424,606-607`

The focused copy contains references to account-deletion-invitations.md, private-draft-cutover.md and docs/proposals/h1-d/m1b.sql that will be absent from the target branch. The amendments document also references the excluded H1-D candidate. The copied review history ends at f691de3 and describes the latest changes as unreviewed at m1-publishing-amendments.md:10-14. After this review, that would be an incomplete account of the reviewed implementation.

**Smallest correction:** Preserve source-commit provenance and this review, update the review status, and identify the location of intentionally excluded documents. Repair or explicitly acknowledge the missing references.

## What it covered

- Confirmed the clean checkout of 9baf93a97e2208abacef82b9fa905aa13aee8f2c. Inspected the changes from f691de3 and compared the proposed file list against upstream-main at cf2ad48.
- Traced invitation claims, revocation, deletion opening, manual settlement, address associations, account recreation, email confirmation/change, eligibility checks and reopening through 02, 05 and 06. The original ordinary-trigger reproduction cases are covered by the new implementation and test assertions.
- Examined project-state locking, direct DML, wrapper and renamed functions, transaction isolation checks, installation races, rollback and lost-connection tests. FOR SHARE and FOR UPDATE provide the intended conflict under READ COMMITTED when all relevant guards operate.
- The four project-state and account-deletion guards are ENABLE ALWAYS, so replica mode alone does not defeat mutual exclusion. If the project-state guard is disabled, start_cutover loses its deletion check. If the deletion guard is disabled, direct DML and the renamed functions bypass exclusion. The wrappers retain their explicit state check. require_cutover and clear_cutover retain their explicit open-deletion check, but cannot synchronize an unguarded concurrent insertion.
- Reviewed grants, private-schema access and SECURITY DEFINER entry points. No current client-callable function exposes the cutover controls. The Auth trigger has an empty search_path and narrowly scoped operations. The installation audit checks unexpected writers and callers, including future direct grants present when it runs.
- Unpublishing does not acquire the project-state, publishing-switch or owner advisory lock. It can proceed while require_cutover holds only the project-state row. It can still wait for conflicting live-profile row locks or migration DDL locks, including the ACCESS EXCLUSIVE lock in 04:51. Absolute uninterrupted availability during arbitrary DDL is therefore unverified.
- Section 4 explicitly leaves publishing independent of project state. New publishing during a later cutover with the publishing switch enabled is consistent with that contract. First installation must retain publishing off. Any expansion of the coordination contract requires founder approval.
- Inspected the deletion CLI, actual port construction, orchestrator, resumed-plan reporting and both runbooks. The CLI supplies no cutoverExclusion port and remains safely blocked from destructive execution and completion.
- The manual deletion freeze is coherent as a two-founder procedure contingent on complete records and compliance. It acknowledges the absence of database enforcement before M1, older deletion tools and independent dashboard actions.
- Checked the focused copy's imports, SQL inputs, base migrations, shared test fixtures, package scripts, CI configuration and lint/typecheck dependencies. No missing executable import was identified. Package and dependency manifests are unchanged. Excluded Studio lint configuration and draft-editor changes are unnecessary for the included callers. The omitted athlete-profile and draft-fields test additions would reduce coverage of the newly reserved slug, although the included SQL and parity tests provide related coverage.

## Limits

- Read-only static review. No files edited, tests executed, builds run, network accessed, credentials inspected or work delegated. The claimed 3,223 passing tests remain unverified.
- Hosted Supabase Auth compatibility is blocked by external evidence. Test both triggers using real signup, confirmation, email change, account recreation, soft deletion and administrator actions. Verify the installing role's trigger privileges, actual Auth transaction isolation, relevant unique indexes, foreign-key locks, and the API behavior when the trigger waits or raises an error. The local Auth fixture lacks the real service and schema.
- Blocked by external evidence — hosted roles, grants and memberships, pinned PostgreSQL 17.12 CI results, protected independent SQL release approval, the publisher and sweeper and their credentials/hosting, deletion closure and complete account removal after M1. The acknowledged M1b candidate policy mismatch remains unresolved externally.
- A database owner or superuser can deliberately remove or disable protections. Current ACL checks and triggers are operational safeguards against unauthorized roles and mistakes. They cannot constrain arbitrary privileged DDL. Future privileged functions and grants require review.
- The embedded plan was used as supplied. Its external file was not opened or its SHA256 independently verified because the review boundary excludes files outside the repository. NOW.md is stamped at an earlier repository base, so current code and Git evidence governed this review.
