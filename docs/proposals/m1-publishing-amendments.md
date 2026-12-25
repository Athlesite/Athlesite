# M1 publishing: decisions, differences from the specification, and reviews

Status: **repository only. Nothing here is deployed, and publishing is not complete.**

The specification is [`private-draft-m1-spec.md`](private-draft-m1-spec.md). It was copied unchanged from
`claude/private-draft-architecture` at commit `ee6d98b`, and then amended here with what both founders approved on
2026-12-22 (its section 15). That branch was not changed. Where this file and the specification differ, the
specification governs, except for the rows marked **NOT YET INCORPORATED**.

`db/m1/04_publishing.sql` implements the database half of publishing. It is **unaccepted until an
independent security review has passed**. Codex reviewed it six times on 2026-12-22 and asked for changes each
time; the sixth is kept in `m1-publishing-review-9baf93a.md`. The result is the draft pull request #54, unaccepted, at `6df1cdc`. The other founder's team then reviewed pull request #54 and asked for
two corrections. Section 5 says what was done about each finding. Section 6 is about expiry: the contract is approved, and the
publisher that must keep it does not exist.

## 1. Founder decisions

"Amended" means added to the specification on 2026-12-22.

| Decision | In the specification? | In `04`? |
| --- | --- | --- |
| Begin, then a trusted publisher checks the exact photo bytes, then commit | Yes | Yes, the database half |
| Publishing is off by default | Yes | Yes |
| Verified photos are copied to a separate published bucket | Yes | Commit requires the copy. **The bucket does not exist** |
| Athletes cannot publish directly | Yes | Yes |
| No service-role shortcut | Yes | Yes. `service_role` cannot run commit, or write the live page directly |
| Publisher credential (H0-15) and hosting are unresolved | Yes | No role, credential or grant is created |
| `published_at` on the live page, set only by commit | Amended | Yes |
| The reviewed revisions and the revision a commit produces are kept apart | **NOT YET INCORPORATED** (it is ambiguous) | Yes: `live_revision_at_begin` and `live_revision_committed` |
| Hidden Film and Story must not leak through the public read | Amended | Yes, see section 2 |
| Hiding Details also hides height and weight | Amended | Yes, see section 2. The Studio's own review of what will be public comes later |
| A username stays locked once the page has been published, also while it is unpublished | Amended, for the pilot | Yes, `slug:locked`. The app still offers to change it: a later change |
| A first name is required to publish | Amended | Yes, `first_name:required`. The app does not say so beforehand: a later change |
| An attempt is valid for 15 minutes | Amended, **provisional until H3** | Yes, in one place, `private.publication_lifetime()` |
| Public design (M3) is separate, and required before the first pilot invitation | Amended. What it adds to the public read is undecided, and invariant I8 stands until it is | No. The public read is unchanged |
| The app and SQL design lists must match design v1.10 | Amended, as a known mismatch | No. Still missing: the `sideline` cover, `layout.shade` and `motion` |
| Draft uploads only at exact hero and profile paths | Amended | No, M1b |
| No owner update of draft photos | Amended | No, M1b |
| What an owner's photo delete depends on is established by H1-D | Amended | No, M1b |
| Signing draft photos stays forbidden; owners can delete their draft photos | Yes | No, M1b |

The row still marked was not part of the approval of 2026-12-22. The specification also predates
`03_reserve_studio_lab_slug.sql`.

**The candidate M1b policies do not match the amended specification.** `docs/proposals/h1-d/m1b.sql` still lets an owner
update, and covers the whole `{uid}/` folder. It was left alone on purpose, and must not be used before it is changed and
reviewed.

## 2. What the specification leaves open, and what `04` does

- **Which fields are published.** The specification says "content and design". `04` copies only what the
  public read returns, plus the design. School, recruiting, NIL, social and profile-photo fields are not
  copied, and values already on the live row are left alone.
- **Hidden sections.** The public read returns the story, the film links, height and weight whatever the design says, so
  commit stores them **empty** when Story, Film or Details is hidden. City, state and class year are not part of that: the cover shows them. The draft keeps them. A section also counts as hidden when the athlete's
  own section order leaves it out, because the page does not show it then either. Malformed settings count as
  hidden.
- **Links without an address** are not published.
- **Lock order in commit.** Eligibility is refused *before* the draft and live rows are locked. The
  specification lists all locks first. Removing an account deletes the live row and then the participation
  row, the opposite order, and a real server deadlocked until this was changed.
- **`purge_after` is empty**, meaning unknown, so never purge. The specification adds an upload bound that no
  one has established. Cleanup must treat empty as "not yet".
- **New errors:** `PT503` publishing is off, `PT429` too many attempts. A `PT409` names its cause.

## 3. Answered by the founders after the review of pull request #54 (2026-12-22)

| Question | Answer | Here, or later |
| --- | --- | --- |
| May an athlete change a username that has been public? | No, for the pilot, even while unpublished | Already in `04`. **Pending: for how long.** It now lasts as long as the account, also after the page is deleted, until both founders decide. The editor on `main` still lets a username change. Until M1 is installed that is the rule there: an application change, with M1 |
| Is a first name required to publish? | Yes | Already in `04`. A draft may still be saved without one. Saying so in the editor and the Studio is an application change |
| Should hiding Details also hide height and weight? | Yes, publishing leaves them out | **Added to `04` here.** A page that is already public changes when it is next published. Showing the athlete what will be public is Studio work. If M3 adds other Details fields to the public read, it must hide them the same way |
| How long is an attempt valid? | 15 minutes, **provisional** | Already in `04`. Only hosted gate H3 can confirm it. Nothing was inferred from local tests |

## 4. Still needed before anyone can publish

Each needs its own approval:

1. Independent security review of `04`, `05` and `06` as they are now.
2. The publisher role and its grant to run commit, its credential (H0-15), and its hosting.
3. The published bucket and its policies, with `publisher_may_insert` and `publisher_may_delete` (H1).
4. The publisher program, with proof that it keeps the contract in section 6. **SQL cannot check photo bytes. That
   rests entirely on this program.**
5. The cleanup sweeper, its schedule, and the bounds from H3 and H4. Until it exists, replaced and unpublished
   photo copies would stay in the bucket.
6. Draft photo access: M1b with the decisions above, then H1-D and H1-R.
7. Closing an account deletion, **before the first one is opened, so before the first athlete is invited**
   (`RUNBOOK-m1-first-install.md`, "Before the first athlete"), a tool that removes an account completely, quarantine of the old bucket, and the
   single final migration.
8. M3 and the v1.10 design lists.
   Separately, no account can be deleted on any project until the founders approve a way to keep a cutover out
   meanwhile: `RUNBOOK-deletion.md`, section 6b. `06` does that after M1, not before it. The first installation needs the
   founders' own freeze: `RUNBOOK-m1-first-install.md`, which is not approved yet.
9. Hosted concurrency (H5) and migration tests (H6), then a founder turning the switch on.

## 5. The six reviews of 2026-12-22, each REVISE, the founder review, and the seventh to ninth reviews

### The first and second: commits `dd0ef73` and `55d6f2a`

`01` to `03` were not changed. "Hosted" means it can only be settled on a real project, which was not contacted.
The founders decided the open points of the second review the same day; those decisions are included here.

| Finding | What was done | What is left |
| --- | --- | --- |
| PUB-001 `service_role`, or a grant to PUBLIC or another role, could write the live page or an eligibility record | Default deny. `04` revokes the known rights on the live page and both eligibility tables, then refuses to apply, and to switch on, while anyone but the owner can write any of the eight tables by any grant | Hosted: which roles and grants a real project has. An unknown one stops `04`, and the founders decide |
| PUB-002 the deletion tool ran without the database's protection, and took the API's word that a project was older | It refuses any project with M1. For an older one it needs a founder's statement naming that project, the API agreeing, and the exact latest migration. Otherwise it changes, hands off and completes nothing | Removing an account completely on a project with M1 is not built. Hosted: the API's "does not exist" codes |
| PUB-003 an attempt could publish after it expired | Checked after the last write, and again at COMMIT | **Section 6.** The 15 minutes are still provisional (H3) |
| PUB-004 what was there before `04` | `04` refuses to apply when there is any profile, old photo, `athlete-media-…` bucket or unexpected migration history, and changes none | A project that has any of these needs an approved cutover plan. None exists |
| PUB-005 a record in the repository looked like an approval | No record can approve. Any file added or changed under `supabase/` fails the check | The real approval lives outside this repository and is not set up: a required review by someone other than the author, CI evidence, and the founders' explicit approval |
| PUB-006 owners of the functions were not checked | Tested, also with an owner that is not a superuser | Hosted: the real owner, its rights and its default grants |
| PUB-007 real-server tests could hang, or lose the reason for a refusal | Limits on the server and on the connection. The code and the exact detail are kept | On Windows, the code of an error that also closes the connection can be missing. It is never wrong |
| Decision of 2026-12-13: a deletion must end an unclaimed invitation | `05`, forward-only | `address_unknown` is settled by hand. Closing a deletion does not exist |

### The third review: REVISE on commit `6877826`, and separately for `05`

| Finding | What was done | What is left |
| --- | --- | --- |
| PUB-001C who can run the publishing functions was not checked | A list of approved callers. `04`, `05` and switching on are refused while anyone else can run one, by any grant or by owning it | Hosted: the real roles. The publisher is not on the list |
| PUB-001D a role that can act as `authenticated`, or become the owner, was missed | Every such role is named, whether it inherits or must SET ROLE. Only `authenticator` is allowed | Hosted: a platform role may be named, and `04` then refuses |
| PUB-002E a founder's answer about the project was reused for the whole run | The latest migration and a cutover are asked again right before the handoff and before completing. Only a clear "no" to a cutover goes on | The answers are a person's. The tool cannot read the history itself |
| PUB-002F "verified complete" could appear with a failed check | One place reports. Only a final public verification that passes in this run may say it. All else is `NOT COMPLETE` | Nothing |
| PUB-003B expiry is not guaranteed at commit | Nothing changed, and nothing more is claimed | **Section 6** |
| PUB-005C the check and its baseline are in the change they check | Nothing: it cannot be solved in this repository | Required review and protected files, as above |
| PUB-007B any lost connection passed the timeout test | The reason is read from the server's own log, for that connection. No reason is a failure | The container's log is read only in CI, so CI must show it |
| INV-001 an address could be invited again while its deletion was open | Every address ended by a deletion stays shut out, also after the account is gone, until the deletion is closed | Closing a deletion does not exist |
| INV-002 opening could not be run again once the account was gone | A recorded deletion is enough | Nothing |

### The fourth review: REVISE on commit `bdbce67`

It found that PUB-001C and PUB-007B were done. PUB-007B still needs to be seen in CI's own container.

| Finding | What was done | What is left |
| --- | --- | --- |
| INV-001B changing to an address with an unused invitation got around an open deletion | Every address the account verifies while its deletion is open is shut out in the same transaction, by a trigger on `auth.users` that waits for the same lock as opening a deletion | Hosted: whether that trigger may be added, and how Supabase Auth behaves with it |
| INV-001C the runbook's answer to `address_unknown` did not last | `private.settle_deletion_address`: founder only, ties the address to the deletion and ends the invitation in one step. It can only shut out | The address itself is a founder's evidence |
| INV-002B an older address was taken as proof | The deletion records when the **last** verified address was dealt with. Without that, the answer is `address_unknown`, however many older ones were ended | Nothing |
| PUB-001E athletes, or the API's login, were trusted without checking that row-level security holds for them | `anon`, `authenticated` and `authenticator` are named if they skip it, a table athletes delete from if it is off there, and any role `anon` or `authenticated` belongs to | Hosted: the real attributes and memberships. Read-only queries for that are in `db/m1/README.md` |
| PUB-002G nothing keeps a cutover from starting before the Auth user is removed | **Not solved.** The tool now refuses to change, hand off or complete anything, on every project, until something real excludes a cutover | **A founder decision: `RUNBOOK-deletion.md`, section 6b** |
| PUB-002H the public page was last looked at before the last questions | It is looked at after them, also when a completed operation is run again, and completion rests on that look | Nothing |
| PUB-002I `execute` could end as a completed deletion | It refuses once the Auth user is recorded as deleted. Only `verify-public` can complete | Nothing |

### The fifth review: REVISE on commit `f691de3`

It found that PUB-002H and PUB-002I were done. PUB-001E and PUB-002G wait for evidence from outside the repository.

| Finding | What was done | What is left |
| --- | --- | --- |
| INV-001B-1 an account made again under a uid being deleted, with an address that has an unused invitation, got around the deletion | The same protection when an account is added to `auth.users`, not only when it is changed | Hosted: how Supabase Auth behaves with both triggers |
| INV-001C-1 an address could belong to one deletion only | `private.deletion_addresses` records every pair. An address stays shut out until all its deletions are closed. Opening a closed deletion again shuts out all of its addresses | Closing a deletion does not exist |
| INV-002B-1 the mark "dealt with" survived a newly verified address that could not be dealt with | The mark is taken back, and the answer is `address_unknown` | Nothing |
| INV-001C-2 the runbook's `none` also meant "another account keeps its access" | That is an answer of its own now, `claimed_by_another` | Nothing |
| PUB-002G-1 a resumed `plan` told the founder to go on | It gives the same refusal as a new one | Nothing |
| Found while fixing these: two closed deletions with each other's address, opened again at once, could deadlock | All addresses of a deletion are taken in one order | Nothing |

PUB-002G itself: `06` is the row the founders agreed on in principle. It works only once M1 is installed.

### The sixth review: REVISE on commit `9baf93a`

The first to look at `06`. Its record is [`m1-publishing-review-9baf93a.md`](m1-publishing-review-9baf93a.md). What holds against whom:
[`m1-trust-boundary.md`](m1-trust-boundary.md).

| Finding | What was done | What is left |
| --- | --- | --- |
| STATE-001 a cutover started with a deletion open, if one trigger was off | `start_cutover` looks for itself after locking the row. It also refuses while any guard is missing or off | Nothing |
| STATE-002 the functions under the wrappers could be called without asking, and locked in the wrong order | There are no wrappers. Both functions that open a deletion ask first, then take the owner lock | Nothing |
| INV-004 a deletion written by hand ended no invitation and looked complete | Refused, also reopening one and marking its address as dealt with | An owner who means to can still do it |
| INV-005 replica mode skipped the invitation guards | The guards of our own tables always run. The two on `auth.users` cannot: they belong to Supabase | **Blocked: hosted.** Until then a repair by hand, "Maintenance" in `db/m1/README.md` |
| LOCK-001 two accounts with each other's old address, deleted at once, deadlocked | A claimed invitation is read, not waited for. Tested in both orders and at the same moment | Nothing |
| PUB-002G-2 a resumed `plan` printed `NOTHING CHANGED` and no reason | It prints the refusal, and the tests read what is printed | Nothing |
| MIG-001 nothing noticed a migration without the check | `scripts/check-migration-cutover.mjs`, in CI | It is in the change it checks, so it approves nothing. A real approval lives outside this repository |
| INSTALL-001 the freeze had no upload drain, second look or way back | All three are in `RUNBOOK-m1-first-install.md` | **Blocked: how to stop uploads, and H4.** The runbook itself needs both founders' approval |
| RELEASE-001, RELEASE-002 the proposed pull request left out the SQL guard and had broken links | [`m1-draft-pr-manifest.md`](m1-draft-pr-manifest.md) | Done: draft pull request #54 was opened from it, at `6df1cdc`. It is unaccepted |

### The founder review of pull request #54, at `6df1cdc`

It confirmed the expiry contract, the M1b wording, `published_at`, hidden Film and Story, and how deletions and cutovers are kept apart.

| Finding | What was done | What is left |
| --- | --- | --- |
| FR-1 `04` refused a hosted project because `supabase_storage_admin` belongs to `authenticator` | That one role is allowed, by its exact name, for that one membership. Named as before: any other way it could act as an athlete, the right to pass the membership on, a grant of its own, becoming the owner, and every other role in the same place. New: it is named if it skips row-level security | **Hosted.** The membership is known from the founder's report and Supabase's public source. [`m1-hosted-role-check.sql`](m1-hosted-role-check.sql) is written and was not run. `cli_login_postgres` is refused, and could stop the release itself: `db/m1/README.md` |
| FR-2 `closed_at` could be written by hand with the Auth user still there, and a cutover then started | Every write that closes a deletion is refused, and `06` does not install where one was already closed | `close_account_deletion` and gate H4. **Until that function is installed, an open deletion stops every later migration, also its own** |

### The seventh review: REVISE on commit `8fe03f6`

It covered those corrections and the answers to the sixth review. Its record is
[`m1-publishing-review-8fe03f6.md`](m1-publishing-review-8fe03f6.md). All seven findings were reproduced first.

| Finding | What was done | What is left |
| --- | --- | --- |
| INV-004 `opened_at` of an open deletion could be changed by hand, which falsifies the wait for late uploads | Refused, for everyone and in every mode. Opening always writes the present time | An owner who switches the guard off |
| INV-005 replica mode could hand a claimed invitation of an account being deleted to another account | `05` makes `guard_pilot_invite` of `02` run always. What is supported is written down: `m1-trust-boundary.md`, section 4 | The two triggers on `auth.users`: hosted, as before |
| FR1-CLI-001 a `cli_login_postgres` that belongs to nothing passed | Every role whose name starts with `cli_login_` is named because it exists | Hosted: how a release connects without one |
| D-SLUG-001 deleting the page and making it again let a published username go | `private.published_usernames` keeps it, and every write of a live row is held to it | **Both founders:** a correction, and what a complete deletion does. No correction exists, and nothing frees one after a complete deletion |
| FR1-PREFLIGHT-002 the hosted check passed where `04` refuses, because of a grant or row-level security on a table that is there today | Four more rows: owner and rights on the three tables, row-level security, the two functions M1 replaces, and default grants | It was not run on a hosted project |
| D-NAME-002 a first name of one non-breaking space could be published | At least one character that can be seen: Unicode spaces and zero-width characters do not count | The app does not say so beforehand |
| RELEASE-002 documents said that no pull request exists | Corrected here and in the manifest | Nothing |

### The eighth review: REVISE on commit `75353c4`

It covered only those seven corrections. INV-004, FR1-CLI-001 and RELEASE-002 are closed, and so is D-NAME-002 as it was found. Four findings were left,
all reproduced: [`m1-publishing-review-75353c4.md`](m1-publishing-review-75353c4.md).

| Finding | Severity | What was done | What is left |
| --- | --- | --- | --- |
| INV-005 `TRUNCATE public.pilot_invites` ran no guard | Medium | Always refused, in every mode, and `guards_off()` names the guard | An owner who switches it off or drops the table |
| D-SLUG-001 an owner's own insert above `READ COMMITTED` could miss a username published meanwhile | Medium | Refused there for a new live row, and for a change of its username or owner. Unpublishing is not | The same |
| FR1-PREFLIGHT-002 the hosted check did not look at what is already in `private`, or at other functions with a name M1 uses | Low | It does, by exact signature. In `private` every right counts, also to read | It was not run on a hosted project |
| NEW-NAME-001 a first name of only U+200E or U+200F could be published | Low | Nothing that Unicode draws as nothing counts, tested against every character | The app does not say so beforehand |

### The ninth review: REVISE on commit `5f0304c`

It covered only those four corrections. INV-005, D-SLUG-001 and NEW-NAME-001 are closed. Of FR1-PREFLIGHT-002 two low points are **open**, both about
the read-only check and neither about access: [`m1-publishing-review-5f0304c.md`](m1-publishing-review-5f0304c.md).

**Corrected on the local branch `claude/publish-rehearsal` only, not in pull request #54:**

| Finding | What was done |
| --- | --- |
| FR1-PREFLIGHT-002-A an object under a name that M1 creates was not seen | Row 18 names it: functions by exact arguments, tables, indexes, types, columns, constraints and triggers. A test compares its list with what M1 really creates |
| FR1-PREFLIGHT-002-B the check is stricter than `04` about a second function that only athletes may run, and did not say so | Said in the check and the README. A test shows the difference |

### Proposed addition: asking what became of an attempt

Section 7 of the specification tells the publisher to "look at the recorded state" after an uncertain answer, and gives it no table to
look at. `db/m1/08_publication_status.sql` adds a function for it: `publication_status(p_owner, the five begin arguments)`, for the publisher role
only, which does not exist. **It is one more thing that role may do, so both founders decide on it**, together with the role.

An independent review of 2026-12-24 (REVISE) covered it, `07`, M3 and the check: [`publishing-recovery-review.md`](publishing-recovery-review.md). Its six findings
were corrected on the same local branch. A second one of 2026-12-25 (REVISE) closed one and found the others incomplete. They are corrected again, and that is not reviewed. One question is left for the founders: a key that the browser
makes for each try, given to `begin_publication`, would let the publisher tell two tries of one review apart. It changes `04`. Without it an athlete whose
try left no trace has to change something on the page before trying again.

## 6. Expiry: when must an attempt still be valid?

**Approved by both founders on 2026-12-22:**

> The attempt must be unexpired at the final check, made with clock_timestamp() after every lock is held. The commit may
> land slightly later.

This replaces the earlier decision that it must be valid **at commit**, which PostgreSQL cannot promise:

| Moment | Is an expired attempt stopped? |
| --- | --- |
| While `commit_publication` runs, however long it waits | Yes |
| After it returned, while the transaction is held open | Yes, by a check that runs at COMMIT |
| Inside COMMIT, after that check: writing to disk, and waiting for a standby if there is one | **No.** PostgreSQL runs nothing after it that could still refuse. Usually milliseconds; there is no upper limit |
| The publisher runs `SET CONSTRAINTS ... IMMEDIATE`, then waits | **No.** Only the trusted publisher could do this |
| Other work that PostgreSQL also leaves until COMMIT runs after the check, or the publisher uses `PREPARE TRANSACTION` | **No.** Nothing here does either |

Local tests show the first, second and fourth rows. Nothing here claims more than the approved sentence.

The publisher's half of the contract, and the tests it needs, are in the specification, sections 7 and 11. What exists:

| Needed | State |
| --- | --- |
| The database's check after the last write, and again when COMMIT starts | Built |
| A wait for a lock beyond expiry is refused | Built and tested on a real server, for the database half |
| The publisher keeps its half | **Not built.** There is no publisher |
| A concurrent sweep cannot remove a commit in progress | **Not testable yet.** There is no sweeper |
| A lost answer and a retry give exactly one publication | The database half is tested: committing the same attempt again changes nothing, and `08` (proposed) answers after a lost begin or commit. The publisher's half is not built |
| The statement timeout, and how long COMMIT takes | Hosted (H3), not done |

Publishing stays impossible: there is no publisher role and the switch is off.
