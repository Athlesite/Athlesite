# Independent reviews of publishing recovery, `07` and M3

> **UNACCEPTED REVIEW EVIDENCE.** Both verdicts are REVISE. This record approves nothing.

| Code | Reviewed independently? | Result |
| --- | --- | --- |
| `5e0df17` | Yes, 2026-12-24, first review below | REVISE, six findings |
| `075f8d6`, which corrected those six | Yes, 2026-12-25, second review below | REVISE. One of the six closed, five open, one new |
| The commit that adds this section, which corrects those | **No. Verified only by local tests**, written first and seen to fail on `075f8d6` | No second broad review was started: the task that made these corrections excluded one |

# Second review, commit `075f8d6`

Date: 2026-12-25. Codex CLI (gpt-6.2-sol, high effort), one round, read-only and static, limited to the six corrections. The summary, findings, coverage and
limitations are the reviewer's own words. Afterwards each finding was reproduced locally.

**PUBLIC-02 is closed. The others are corrected here, and nobody has reviewed these corrections independently.**

| Finding | Severity | What was done | Local evidence |
| --- | --- | --- | --- |
| RECOVERY-01 | high | Only a revision that has been **passed** is refused, for the draft and for the live page. One still to come is `unknown` | `m1-publication-status-suite.mjs`: ask, save, begin the same five values, publish; for both rows, also two revisions ahead. On a real server also while the save is under way |
| RECOVERY-02 | medium | When a step after begin fails, the caller asks `publication_status`. It reports refused or published only if that says so. Otherwise the answer is `unknown` with what stood in the way, the Studio says the try is still open, and it sends no other. The same is asked when begin itself says that the page moved on | `local-backend.publishing.test.mjs`: the username taken and freed again, one attempt in all. `publishing.test.ts`, `publish.ui.test.tsx` |
| PUBLIC-01 | low | Only sections a visitor sees keep the athlete's order. Hidden **and empty** ones follow in one fixed order, so the answer does not tell which of the two it is | `m3-published-page-suite.mjs`: four orders, one public answer; what is seen keeps its place; the page drawn is the same |
| PREFLIGHT-01 | low | Row 19 also wants no default on any argument | `m1-hosted-role-check.test.mjs`, with M1's own error `42P13` |
| PREFLIGHT-02 | low | Row 20 wants the right to add a schema in every case, and use and create in `public` and in an existing `private` | The same test: each right taken away alone, with M1's own error `42501` |
| PREFLIGHT-03 | low | Tables and functions are found in the catalog, not by name. Row 12 or 20 says which schema may not be used | The same test: all 20 rows are answered, with M1's own error `42501` |

How far RECOVERY-01 reached: only a request that names a revision ahead of the saved one, on the athlete's own page. The Studio sends revisions it has read, so
no ordinary use of it is known. It mattered because the publisher is to rely on `refused` being final.

One limit is stated, not closed: a page row that is being added in a transaction not yet ended cannot be seen, so its random id would be refused. Nobody
outside that transaction can know the id before it ends.

## Summary (second review)

RECOVERY-01 OPEN — db/m1/08_publication_status.sql:90–97 treats a future revision as permanently stale. RECOVERY-02 OPEN — scripts/studio-lab/simulated-publisher.mjs:68–76,122 turns a retryable commit failure into a final refusal. PUBLIC-01 OPEN — db/m3/01_published_page.sql:54 fixes Film’s layout, but lines 59–65 still expose hidden sections’ placement. PUBLIC-02 CLOSED — db/m3/01_published_page.sql:86 uses the publication UUID, generated independently of the photo path in db/m1/04_publishing.sql:272,784. PREFLIGHT-01 OPEN — docs/proposals/m1-hosted-role-check.sql:358–360 misses existing parameter defaults. PREFLIGHT-02 OPEN — docs/proposals/m1-hosted-role-check.sql:363–366 skips required privileges when private already exists. The SQL recovery contract needs a finality correction before it is a sound basis for a real publisher build on local PostgreSQL.

## Findings (second review)

### RECOVERY-01 (high), second review

`db/m1/08_publication_status.sql:90`

Publication integrity or recovery failure. With draft revision 1, send the current IDs, live revision and photo hash but draft revision 2. Status returns final refused/draft. Save a bio change, which raises the draft revision to 2 at db/m1/02_private_drafts.sql:730. A delayed begin with exactly those five values now passes db/m1/04_publishing.sql:734–746 and can commit. The same problem occurs with a future live revision after unpublish. The lab accepts positive caller-supplied revisions, and scripts/m1-publication-status-suite.mjs:189–190 explicitly expects refusal for revision 2.

**Suggested:** For matching IDs, distinguish a revision already passed from one still ahead. Return unknown for a future revision unless another mismatch independently rules out publication. Test status before the increment, then begin and commit with the identical values afterward.

### RECOVERY-02 (medium), second review

`scripts/studio-lab/simulated-publisher.mjs:76`

Publication integrity or recovery failure. Let A save an available new slug and lose the answer after begin. B then reserves that slug with an unpublished profile. A’s check finds pending and calls finish at line 122. Commit raises 23505 at db/m1/04_publishing.sql:667–671,901. The transaction rolls back, leaving A’s attempt pending. The client maps 23505 to a definitive refusal at src/dev/studio-lab/local/publish-client.ts:30 and tells A nothing was published. If B deletes the unpublished row before expiry, the original delayed commit or another check can publish A’s same attempt. The UI also releases its retry guard on refusal at src/dev/studio-lab/shell/publishing.ts:98–105,129–133.

**Suggested:** After a failed finish during recovery, query publication_status again without recursively finishing. Return a definitive outcome only for committed or refused. Keep pending and unknown uncertain, and test a temporary slug conflict followed by release and successful completion of the same ID.

### PUBLIC-01 (low), second review

`db/m3/01_published_page.sql:59`

Publication integrity or recovery failure. Hide Story and Film and publish with an explicit order. Swap just those two hidden sections and publish again. The renderer filters both out at src/lib/studio-render/ported/profile.ts:272–273, yet the anonymous design.order changes because SQL preserves their original ordinality. scripts/m3-published-page-suite.mjs:102–110 even asserts their exact positions when all three sections are hidden. A visitor can recover a layout choice absent from the reviewed public page.

**Suggested:** Preserve relative order only for sections with publicly visible content. Append the remaining keys in a deterministic order to satisfy the complete-order validator. Compare public designs for two publications differing only in hidden Story and Film placement.

### PREFLIGHT-01 (low), second review

`docs/proposals/m1-hosted-role-check.sql:358`

Supported privileged-operation risk. An installer-owned initialize_adult_participation(text,text,text) with the expected names, result and grants but a default on p_privacy_version passes row 19. PostgreSQL rejects db/m1/02_private_drafts.sql:379–384 because CREATE OR REPLACE cannot remove an existing parameter default. The new fixtures at scripts/m1-hosted-role-check.test.mjs:102–108 cover changed names and results but omit defaults.

**Suggested:** Require p.pronargdefaults = 0 for these replacements and add a fixture with a defaulted last argument that checks both row 19 and the installation error.

### PREFLIGHT-02 (low), second review

`docs/proposals/m1-hosted-role-check.sql:363`

Supported privileged-operation risk. Pre-create an empty private schema owned by the installer, then remove the installer’s database CREATE privilege. Row 20 takes the ownership branch and reports ok. PostgreSQL 17 checks database CREATE before skipping an existing schema for CREATE SCHEMA IF NOT EXISTS, so db/m1/01_draft_field_validation.sql:21 stops with insufficient privilege. The same branch also accepts an owner that revoked its own CREATE privilege on private, which prevents the first helper at line 27.

**Suggested:** Require database CREATE in both branches. For an existing private schema, check ownership and effective CREATE and USAGE. Test an owner-created empty schema with each privilege independently revoked.

### PREFLIGHT-03 (low), second review

`docs/proposals/m1-hosted-role-check.sql:218`

Supported privileged-operation risk. If the installer lacks USAGE on auth, row 18 resolves auth.users through to_regclass and can raise permission denied before returning any rows. Row 12 also resolves the table by name at line 312. With USAGE revoked on public, the new row 19 repeats the same failure through to_regprocedure at line 358. The catalog lookup in row 3 fixes only the inaccessible private schema case. The fixture grants USAGE on both schemas at scripts/m1-hosted-role-check.test.mjs:125–126.

**Suggested:** Resolve the required relations and routines through pg_namespace, pg_class and pg_proc by namespace, name and argument OIDs. Pass relation OIDs to privilege checks, report missing USAGE explicitly, and add restricted-schema fixtures that require all 20 answers.

## Coverage (second review)

- Reviewed the supplied inline plan, prior findings, specification, amendments, trust boundary and committed changes at 075f8d6. The working tree reported clean. NOW.md is stamped against an older base.
- Traced owner locking, isolation rejection, begin, commit, replay, expiry, switch generation, draft creation and saves, direct deletes, unpublish, invitation withdrawal, account deletion and cutover coordination. The owner lock serializes publishers, and the live revision check prevents two successful commits of one review. Pending remains a snapshot that requires commit-time revalidation.
- Inspected publication_status owner filters, SECURITY DEFINER settings, caller audit, revocations and lab grants. The future trusted role supplies the verified owner. The SQL scopes reads to that owner and relies on the publisher to bind the sign-in.
- Traced simulated publish and check, backend request serialization, client refusal mapping, shell retry controls and review binding. Compared M3 with the renderer, original 18-column stable RPC, media writer, version reader and photo-signing retries.
- Reviewed preflight rows 3, 18, 19 and 20 against installation declarations and prerequisite migrations. Inspected changed SQL, concurrency, backend and UI tests. Reverting the corrections would break assertions for late begins, unknown outcomes, Film layout, version shape and the original preflight fixtures. The tests also encode the future-revision refusal and hidden order reported above.

## Limitations (second review)

- Static review only. No tests, builds, database execution, edits, delegation, network access or hosted inspection. PostgreSQL 17 behavior and concurrency were assessed from source.
- The external plan file was outside the permitted repository boundary. I used the supplied inline plan and could not independently verify the external file’s SHA-256.
- The real publisher, hosted permissions, Storage behavior and deployment gates remain unverified. The caller finding concerns the development simulation.

# First review, commit `5e0df17`

Date: 2026-12-24. Codex CLI (gpt-6.2-sol, high effort), one round, read-only and static. It ran no tests and contacted nothing. It covered `04` to `06` as
far as the rest depends on them, `07`, `08`, M3 and the hosted role check. The summary, findings, coverage and limitations below are the reviewer's own words.

**All six were corrected in `075f8d6`. The second review, above, found five of those corrections incomplete.**

Found nothing against: `07`; the 18-column read; the snapshot of M3; hiding Details; who may call `publication_status`. **FR1-PREFLIGHT-002-A and -B: closed.**

| Finding | Severity | Class | What was done |
| --- | --- | --- | --- |
| RECOVERY-01 | high | Publication integrity or recovery failure | `refused` is now said only when the reviewed draft or page is no more, so that no late begin or commit can succeed either. An attempt that expired, was switched off or replaced is `unknown`. Any saved change settles it. **Not taken:** a caller-generated key on `begin_publication`. That changes the approved function in `04`; it is a founders' choice for later |
| RECOVERY-02 | medium | Publication integrity or recovery failure | The local caller treats `unknown`, and an attempt that merely ended, as uncertain. "The request never arrived" is gone |
| PUBLIC-01 | medium | Publication integrity or recovery failure | The public Film layout is always `list`, as the page draws it |
| PUBLIC-02 | low | Publication integrity or recovery failure | The answer holds `version`, the random id of that publish, and no revision |
| PREFLIGHT-01 | low | Supported privileged-operation risk | Row 19 compares the five functions M1 replaces: result, argument names and owner |
| PREFLIGHT-02 | low | Supported privileged-operation risk | Row 20: may this role create where M1 does, and is `private` its own |

No finding is an athlete-exploitable security issue, a database-owner override or a hosted acceptance dependency.

## Summary

1. Recovery needs revision. A delayed begin can turn a final refusal into a publication. The owner lock, replay checks and caller restrictions otherwise hold for the paths inspected. 2. Design validation and section hiding match the amended rules, including blanking height and weight. Legacy short orders require a design save before publishing. 3. M3 reads one snapshot and preserves the 18-column RPC, but exposes a hidden Film setting and a revision counter that reveals private activity. 4. The supporting writers in 04 explain both the recovery ambiguity and the revision disclosure. 5. FR1-PREFLIGHT-002-A and FR1-PREFLIGHT-002-B are closed for the reported examples. The preflight has one read-only query inside BEGIN and ROLLBACK and appears valid on PostgreSQL 17, but misses other installation blockers. 6. The new tests contain assertions that depend on the new code, but miss the delayed retry and encode the public disclosures.

## Findings

### RECOVERY-01 (high)

`db/m1/08_publication_status.sql:61-71`

Publication integrity or recovery failure. The five reviewed values identify multiple attempts. Let A expire without a draft or live change. A second publisher sends begin B for the same values and loses the answer before B acquires the owner lock. A status query wins the lock, finds A and returns final refused/expired at lines 92–102. B can then pass the unchanged revision checks, abandon A, and commit. The same query now returns committed. The lock serializes work that has reached it, but cannot identify a delayed request. The repeated-begin test at scripts/m1-publication-status-suite.mjs:135 asks only after the second begin has completed.

**Suggested:** Give each publish request a durable, caller-generated idempotency key bound to its owner and reviewed values. Use it for begin and recovery, and retain the existing live revision check. Until attempts can be distinguished, keep recoveries with a possible matching late begin unresolved. Add a race where status runs after an old attempt expires and before the new begin acquires the lock.

### RECOVERY-02 (medium)

`scripts/studio-lab/simulated-publisher.mjs:121`

Publication integrity or recovery failure. The development caller converts unknown into not-started. If a check overtakes the first begin, 08 explicitly permits unknown while that begin can still arrive. src/dev/studio-lab/shell/PublishParts.tsx:31 tells the athlete the request never arrived and invites another publish. The original request can still publish. The lab test at scripts/studio-lab/local-backend.publishing.test.mjs:239 expects this premature conclusion.

**Suggested:** Map unknown to the existing uncertain response and keep checking. Reserve not-started for a request known never to have been sent. Update the lab test to delay begin until after the first check.

### PUBLIC-01 (medium)

`db/m3/01_published_page.sql:50`

Publication integrity or recovery failure. An athlete can choose a reel layout and hide Film. Commit clears the links, but the anonymous JSON still returns the stored film layout. The public renderer forces Film to list even when visible in src/lib/studio-render/ported/public-view.ts:51–53. A visitor can therefore distinguish choices that never reach the reviewed public rendering. The expected projection in scripts/m3-published-page-suite.mjs:28 preserves that value too.

**Suggested:** Return the public renderer’s fixed Film layout. Add a test comparing two hidden-Film designs with different Film layouts and require identical public answers.

### PUBLIC-02 (low)

`db/m3/01_published_page.sql:82`

Publication integrity or recovery failure. The anonymous response exposes the live row’s write counter. db/m1/04_publishing.sql:133–144 increments it on every update, and unpublish_own_profile updates even an already unpublished row at supabase/migrations/20261008000003_create_participation_functions.sql:454–456. Repeated take-down calls before first publication are visible in the first public revision. Deleting and recreating the live row also resets the counter, so distinct publications of the same slug can share a revision. src/lib/published-page.ts:79 uses equality to identify the same version after photo signing fails.

**Suggested:** Expose an opaque identifier unique to the committed publication, such as the matching live media record’s UUID, and use it for equality in the reader. Keep the internal revision for the SQL join. Cover repeated unpublished writes and deletion followed by recreation.

### PREFLIGHT-01 (low)

`docs/proposals/m1-hosted-role-check.sql:160-174,212-219`

Supported privileged-operation risk. The check exempts existing replacement signatures based on argument types and checks ownership and grants. An owner-created initialize_adult_participation(text,text,text) with a renamed first input parameter can pass all rows. db/m1/02_private_drafts.sql:379–384 then uses CREATE OR REPLACE with the specified parameter names, which PostgreSQL refuses when an existing named input would change. Row 18 deliberately excludes replacements.

**Suggested:** Check the replacement routines’ kind, return shape and existing named input parameters against 02. Add a fixture with the right owner and grants but a different input name, and verify preflight flags it before installation.

### PREFLIGHT-02 (low)

`docs/proposals/m1-hosted-role-check.sql:326-336`

Supported privileged-operation risk. An empty private schema belonging to another role with no CREATE privilege for the installer contributes no tables or functions to row 17 and no collision to row 18. The check can report all clear. db/m1/01_draft_field_validation.sql:21–27 skips creation of the existing schema and fails when it tries to create the first helper there. The existing empty-schema fixture only covers a schema owned by the installer.

**Suggested:** Check ownership and effective USAGE and CREATE on an existing private schema. When absent, check the installer’s database CREATE privilege. Include a foreign-owned empty schema in the hosted-check fixtures.

## Coverage

- Reviewed committed HEAD 5e0df17644ec0b617b3136aaaeb76af5047bfcd8 and the supplied plan. The working tree reported clean. NOW.md is stamped against an older base, so committed sources governed the review.
- Read the private-draft specification, publishing amendments, trust boundary, prior review and hosted runbook. Traced owner locking, begin, commit, switch generation, expiry, draft saves and deletion, live revision triggers, unpublishing, participation revocation and replay.
- Compared the 08 caller audit with 04. The added publication_status entry was the only contract change identified. Inspected revocations and the final access audit.
- Traced 01 validation, 02 draft writes, 04 publish-time revalidation and redaction, 07 replacements, application normalization, the public renderer, M3 projection, the original slug RPC and photo-reader retries.
- Inspected hosted catalog checks, grant handling, collision fixtures, overload documentation and installation declarations. The two previously reported exact-signature examples and the authenticated-only overload are covered.
- Inspected PGlite and PostgreSQL test entry points, shared suites, file loading, concurrency assertions and catalog comparisons. Removing 08 or M3 would break function calls and catalog assertions. Reverting the preflight would break row-count, collision and overload assertions.

## Limitations

- Static review only. No tests, builds, database execution, network access, hosted inspection, edits or delegation. PostgreSQL 17 validity was assessed from source.
- The supplied plan was read inline. Its external file and SHA-256 were outside the permitted repository boundary and could not be independently verified.
- The publisher and sweeper are prospective. The caller finding applies to the development simulation. Hosted permissions, Storage behavior and production concurrency remain unverified.
