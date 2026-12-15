# Editor identity: one observer for who is signed in

Status: local, not connected, not pushed. Branch `claude/m1-editor-identity`, on top of
`claude/m1-draft-create` (`088becb`).

## Root cause

Every layer of the private-draft editor checks the sign-in before it acts: the draft session
before a save or a read-back (`draft-client.ts`), a create before it sends
(`draft-create.ts`), the editor before it shows a draft (`draft-editor.ts`). Each check's
answer stayed with the operation that made it. When that operation was no longer current (a
superseded load, a recheck that answered late, an autosave already disposed), its guards
threw the answer away, including an answer that found ANOTHER account. Seven rounds of
review kept finding one more such operation. The flaw was structural: a sign-in check is
evidence about the browser, not about the operation that made it.

## Design

`src/lib/draft-identity.ts` holds, for one editor, the account in force.

1. **Every check is observed.** The editor wraps its backend once. Every sign-in check made
   through it (loads, saves, read-backs, creates, rechecks, `verify`), and every sign-in
   report from the auth library, is an observation. The observation is applied before the
   caller sees the answer.
2. **Ordering.** Checks are numbered when issued. When a check actually looks at the browser
   is not known: only that it is after it was issued and before it answers.
   - An answer naming anyone but the reported account, or nobody, is put in force at once
     (fail closed), even if it is already in force: from then on no check issued before that
     answer came in can restore.
   - An answer naming the reported account restores it only if the check was issued after
     every answer that said otherwise had come in.
   - An "away" answer from a check issued before the reported account was last confirmed may
     be old news: one fresh check settles it. A settling check made too old by a newer away
     answer is replaced, so recovery is never stranded.
   - A change of the reported account is put in force. A REPEATED report of the same account
     is no proof against a check that found another (the library may not have seen the switch
     yet): it asks for one fresh check, which restores the account if it finds it.
   - A check that cannot be made (offline, no answer) is no observation. It neither hides
     nor confirms.
   - A request whose access token the Data API refuses (PGRST301/303) is an answer of
     "nobody" for the check that token came from.
   - A check the Auth server cannot finish, while the browser's own stored session (read
     without the network) names an account other than the reported one, hides. Unverified, it
     never confirms or restores, and starts no settling check. Found by the independent review.
3. **One gate.** Nothing private is shown and no input is taken unless the latest
   observation is the account the browser last reported. The gate is in `view()` (every
   state: ready, no-draft, creating, create-unconfirmed, draft-exists), `open()` (edits,
   flush, retry of a loaded draft) and `formOpen()` (typing and create on the no-draft
   form).
4. **Requests are withdrawn.** Every request made with a checked token carries a withdrawal
   signal from the observer. It fires when anyone but the reported account is observed, or the
   reported account changes. A request still waiting to leave (the library first waits for its
   token) never leaves, from any operation: current, superseded or disposed (saves, creates,
   reads). One already sent is not waited for; its outcome is unknown and is read back, as with
   any lost answer.
5. **Sending stops at once.** A change of the account in force is told to the loaded
   autosave controller (`authChanged`), so nothing more is sent. A newer check that finds
   the owner again, while the browser reports the owner, resumes it. A kept form block is
   lifted only by such a newer check, and the form is then read afresh.
6. **Creates.** The moment anyone but the reported account is observed, a create still on its
   way is withdrawn (its abort signal fires, and its last check before sending also asks the
   observer).
7. **Missed reports.** `editor.verify()` makes one check. The React hook calls it when the
   tab is shown again and on a back-forward-cache restore. No timer, no polling.

8. **Committed at once.** The React hook puts a hiding view on the page synchronously
   (`flushSync`), so the previous account's draft is not left rendered until React's next turn.
9. **No silent loss.** A create withdrawn before it left keeps its typed input on record for
   the same account's next editor in this tab, shown only after that editor's own check.
   Previously the record was dropped.
10. **One hiding mechanism.** The editor's own per-operation form block is gone. A restore with
    no draft open reads afresh; if a load is reading, it reads once more after it if it ends on
    "could not be read" (a thrown check included).

The per-layer checks are unchanged and still decide what is SENT (token pinning, owner
checks, unknown outcomes, revisions, create records). The observer only decides what is
SHOWN, and stops sending sooner.

## Asynchronous paths that can show or restore private data

| Path | Where | Now |
| --- | --- | --- |
| Load: draft found, form with typed input, draft-exists, create-unconfirmed | `read()` | gated in `view()`; its checks are observations |
| Take-over of a create record on remount | `read()` | input taken only after a check made after the wait; gated |
| Create answer brings the form back | `create()` | check observed; gated |
| Autosave save and read-back sign-in checks, including after `dispose` | `draft-client.ts` via the observed backend | observed; a mismatch hides the CURRENT draft |
| Recheck | `recheck()` | acts only if its answer is still the account in force |
| Sign-in reports | `subscribe` | observations; newest |
| Tab shown, page restored | `use-draft-editor.ts` | `verify()` |

## What can and cannot be guaranteed

- A request is sent only with the token of the account that was checked (unchanged).
- Once any check made for the editor, current or not, finds a different account or nobody,
  nothing of the previous account is shown or accepted until a NEWER check or report finds
  the reported account again.
- A stale check never restores.
- Not guaranteed: noticing a switch before anything looks. Between a session switch in the
  browser and the next check or report there is a window as long as one check round trip
  (`getSession` + `getUser`). The editor checks on every load, save, create and recheck, and
  when the tab is shown again; the auth library reports switches made in other tabs.
- A check that cannot be made is not treated as a switch (offline editing keeps working),
  and never lifts a hide.

## Cost

No polling. Extra checks: one when the tab is shown again, one on a back-forward restore, and
one to settle an older answer that hid (rare). Sign-in checks the layers already make are
observed, not repeated.

## Private editing status (privacy correction)

An earlier version answered "does anyone have unsaved work?" tab-wide. A hidden view's
`keepingChanges` and the hook's tab-close warning therefore told account B (or a signed-out
viewer) that account A had unsaved edits. That is now scoped:

- `editor.hasUnsavedWork()` is true only while an account is VERIFIED (the latest observation
  agrees with the reported account) and that account has its own unsaved work: typed create input,
  or edits of its own loaded draft. For any other account, after a sign-out, and while an observation
  disagrees, it is false. The hook's `beforeunload` warning uses it.
- A hidden view's `keepingChanges` uses it. A hidden view appears when the sign-in no longer
  checks out, and every finding of a save, read or check reaches the identity observer first, so in
  practice it is always false (kept for compatibility; do not rely on it being true).
- The edits are not dropped: they stay in memory for their owner and come back when the owner is
  verified again (tests: sign-out, reported and silent switches, stale checks, remount, tab shown).

**Tradeoff, unavoidable.** A browser tab-close prompt cannot be both silent about A's work for B
and warn A: the prompt is the same text for everyone. Chosen: no prompt unless the verified account
has the work. So if A's session ends (or B signs in) with A's edits still unsaved, closing the tab
loses them without a warning. The edits cannot be flushed as B, and a prompt would tell B they exist.
The "your changes are kept" message after a sign-out is also gone for the same reason.

**One channel remains, deliberately, and only while nobody is verified.** `flush()`, the app's
guard before it leaves the editor, answers for the VERIFIED account only (so another account's kept
input can neither block it nor be learned from it). While nobody is verified (hidden, signed out, an
observation disagreeing) it stays tab-wide: it is false while any kept work is unsaved, because
answering true would let the app navigate away and lose work kept for its owner. Its answer goes to
the app's code, not to the screen. Whoever connects the editor must not turn it into a message that
says whose work it is, and must not block navigation on it without a way out.

Three more consequences, all part of the same tradeoff:
- If A has unsaved edits and B is then verified, `flush()` answers for B only, so the app may leave
  the editor; the editor is then stopped and A's kept edits are dropped (they cannot return when A
  signs in again). Nothing can both protect A's edits and stay silent about them to B.
- A transient "nobody" (for instance a token-refresh blip, or a refused token) also removes the
  tab-close warning for as long as it lasts; closing the tab in that window loses unsaved edits
  without a warning.
- Until a check or report observes a switch made in another tab (the window described above), the
  observation still names A: A's status, the warning and the draft are still shown to whoever is now
  at the browser. The tab-shown and back-forward checks bound that window; they do not remove it.

## Tests

`src/lib/draft-identity.test.ts`: observer ordering; silent switches through a superseded
load, a late recheck and a disposed autosave (the three round-7 findings, which fail on
`088becb`); hidden typed input; missed reports; refused edits while hidden; silent sign-out;
uncertain identity; stale checks; recovery with kept edits and resumed saving; no polling.
`src/lib/use-draft-editor.interaction.test.tsx`: tab shown and back-forward restore.
