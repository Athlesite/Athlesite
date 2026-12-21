# Studio wording: save, conflict and signed-out states

For CFul's connected Studio (his review of design-v1.8, build 588fe4b). Paste-ready. `{braces}` are filled in by
the build. Anything not listed here stays as it is.

**Rules behind it**

- Athletes don't know the words *session, server, database, memory, sent, accepted, refused*. Say what happened
  to **their page** and what to **do** next.
- Every problem message says one thing that's true and one thing to do.
- Monospace is for the short status in the top bar only ("Draft saved"). Sentences and errors use the normal font.
- When nothing is open (signed out), hide Publish, Edit / View as visitor, Desktop / Phone and Play opening. Leave
  only "Athlesite Studio".

---

## 1. Status in the top bar

| State | Now | New | Short (phone, ≤375px) |
|---|---|---|---|
| Saving | — | Saving… | Saving… |
| Saved | Draft saved | **Draft saved** (keep) | Saved |
| A save failed | Some changes weren't accepted / Some changes refused | **Some changes didn't save** | Not saved |
| Changed in another tab | Changed elsewhere | **Changed in another tab** | Paused |
| Signed out | Your session ended / Signed out | **Signed out** | Signed out |

"(mock: not on a server)" is developer text: leave it out of anything athletes see.

"Paused" only ever appears together with the conflict card in §3, which says why and what to do. Every status
change is also announced to screen readers as text (not just the dot's colour).

## 2. Next to the field that didn't save

Show this under the field itself, not only in the top bar. The text they typed stays in the field.

> **This didn't save.** Your text is still here. {Try again}

If the build can't retry, give them something they can do instead:

> **This didn't save.** Your text is still here. Copy it before you leave this page.

## 3. Conflict (changed in another tab)

Over the page, where it is now.

> **Your page changed in another tab**
> Saving is paused here so nothing gets overwritten. Pick the version to keep.
>
> **Keep what I typed here**
> Your changes go on top. Anything you didn't touch keeps the other tab's edits.
>
> **Use the other version**
> What you typed in this tab is dropped.

Only promise "anything you didn't touch keeps the other tab's edits" if the merge really works that way for film
rows, removed items and section order. If it doesn't, use: "What you typed here replaces the other version."

## 4. Signed out while editing (with unsaved changes)

The page stays hidden while signed out (CFul: private drafts are hidden when sign-in ends; that protection
stays), so the wording has to say the work is kept even though they can't see it.

> **You've been signed out**
> Keep this tab open and sign back in with the same account to continue. Your page is hidden until then.
> Closing or reloading this tab will lose your unsaved changes.
>
> [ Sign in again ]

Check that signing back in really returns to this tab without reloading it; if it can't, the last line has to say
the changes will be lost.

Same, with nothing unsaved:

> **You've been signed out**
> Sign in again to keep editing your page.
>
> [ Sign in again ]

## 5. Signed out, first visit

> **Sign in to edit your page**
> Your Studio opens after you sign in.
>
> [ Sign in ]

## 6. Signing out with unsaved changes

**Keep editing** is the blue button. **Discard and sign out** is a plain button with red text.

> **Sign out without saving?**
> {Your film link "Video 1"} hasn't saved yet. Signing out discards it.
>
> [ Keep editing ]  [ Discard and sign out ]

`{…}` names the thing in plain words: "Your film link", "Your bio", "Your stats". With more than one:

> Some changes haven't saved. Signing out discards them.

## 7. After signing out and discarding

> **You're signed out**
> Your unsaved changes were discarded.
>
> [ Sign in ]

## 8. Keep as they are

- "What visitors can see" + "Your bio appears as written. Leave out team names and contact details."
- "Use the secure version of this link: change http:// to https://"
- "Suggested next step · Add a film link →"

## 9. Replace everywhere

| Instead of | Use |
|---|---|
| Check who is signed in | Sign in again |
| Your session ended | You've been signed out |
| Nothing is open in this tab | *(leave out)* |
| Nothing more is sent from here | Saving is paused here |
| held in memory only | as long as you don't close or reload this page |
| refused / weren't accepted | didn't save |
| Changed elsewhere | Changed in another tab |
