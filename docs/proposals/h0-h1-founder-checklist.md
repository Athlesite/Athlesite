# Founder checklist: the H0/H1 test project

Status: **completed once, 2026-12-14.** Kept for reference; a new project needs new founder approval. Results:
[`h0-h1-results.md`](h0-h1-results.md).

About 15 minutes of work, plus a 20-minute wait. Cost: $0 on the Free plan. **Do not start until both founders have approved
the plan.** Menu names are from Supabase's documentation on 2026-12-13 and may differ slightly.

Two rules throughout:

- **Never paste a password, key or database address into chat.** They go into one folder on your computer, which Git ignores.
  Edit its files in Notepad, not in an editor window that Claude is connected to.
- **After step 1, close every tab of production, Ops and Runtime Acceptance, and do not open them again** until you are
  finished.

## Before you start

- [ ] Claude has created the folder `.env.h0h1` in the project.
- [ ] You have a free slot: each person may have **two active free projects**, counted over every organization they own or
      administer. Paused projects do not count. No free slot? Stop and tell Claude. **Do not pause production or Ops for this.**

## 1. Note the projects to protect (2 minutes)

Look only. Change nothing here.

- [ ] Open **production**, **Ops** and **Runtime Acceptance** in turn. In the address bar, copy the 20 letters after
      `/project/`.
- [ ] Open `.env.h0h1/config.json` in Notepad and put the three codes in `protectedProjectRefs`, in quotes.
- [ ] **Close all three projects' tabs.**

## 2. Create the test project (5 minutes)

- [ ] **New project**, in an organization on the **Free** plan. Name it `h0h1-disposable`.
- [ ] Choose a database password with **only letters and numbers**. Copy it now: it is not shown again.
- [ ] Leave every other choice as it is. Create no tables, users or buckets, and do not connect it to GitHub.

## 3. Fill in the settings (5 minutes)

Everything here comes from **h0h1-disposable**.

| Setting | Where to find it |
| --- | --- |
| `projectRef` | The 20 letters in the address bar after `/project/` |
| `databaseUrl` | **Connect**, then **Session pooler**. Replace the password placeholder with the password |
| `publishableKey` | **Settings > API Keys**. Starts with `sb_publishable_`. Create one if there is none |
| `legacyAnonKey` | The same page, older keys, the one named `anon`. **Not `service_role`.** Leave empty if there is none |

Leave the other settings alone.

- [ ] **Database Settings > SSL Configuration > Download Certificate**. Save it as `.env.h0h1/ca.crt`.

## 4. Switch to the test signing key (5 minutes and a wait)

> **STOP and look.** The page must say **h0h1-disposable**, and the 20 letters in the address bar must equal `projectRef` in
> your settings. If not, close the tab. Doing this step in production would put real athletes' data at risk.

- [ ] **Settings > JWT signing keys**. If it offers **Migrate JWT secret**, click that first.
- [ ] Create a **standby key** by importing an existing one. Paste the whole contents of `.env.h0h1/signing-key.json`.
      If a standby key is already there, remove it first.
- [ ] Check that the key ID shown equals `signingKeyId` in the settings. If not, copy the one shown into the settings.
- [ ] **Wait 20 minutes.**
- [ ] **STOP and look again**: the name and the 20 letters. Then click **Rotate key**.

## 5. Say go

- [ ] Tell Claude the project is ready, and give **only the `projectRef`**. Claude checks the settings without connecting, then
      asks for your go before the run.

## Afterwards

- [ ] When Claude asks: **STOP and look** at the name and the 20 letters, then rotate to a new key and **revoke** the old one.
      This is test H0-14.
- [ ] **STOP and look** once more, then **delete the project**: project settings, at the bottom of the general page.

## If something looks wrong

In **h0h1-disposable**: delete the project. It holds nothing real, and deleting it stops everything at once.

**In any other project: change nothing more and tell both founders at once.** If a signing key was imported or rotated
there, treat it as a security incident.
