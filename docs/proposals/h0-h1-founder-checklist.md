# Founder checklist: the H0/H1 test project

About 15 minutes of work, plus a 20-minute wait. Cost: $0 on the Free plan. **Do not start until both founders have approved
the plan.** Menu names are from Supabase's documentation on 2026-12-13 and may differ slightly.

**Never paste a password, key or address from this list into chat.** They go into one folder on your computer, which Git
ignores.

## Before you start

- [ ] Claude has created the folder `.env.h0h1` in the project.
- [ ] You have a free slot: each person may have **two active free projects**, counted over every organization they own or
      administer. Paused projects do not count. No free slot? Stop and tell Claude. **Do not pause production or Ops for this.**

## 1. Create the project (5 minutes)

- [ ] **New project**, in an organization on the **Free** plan. Name it `h0h1-disposable`.
- [ ] Let Supabase generate the password, but use one with **only letters and numbers**. Copy it now: it is not shown again.
- [ ] Leave every other choice as it is. Create no tables, users or buckets, and do not connect it to GitHub.

## 2. Fill in the settings (5 minutes)

Open `.env.h0h1/config.json` in your editor.

| Setting | Where to find it |
| --- | --- |
| `projectRef` | The 20 letters in the address bar after `/project/` |
| `protectedProjectRefs` | The same 20 letters of **production, Ops and Runtime Acceptance**. These are the projects the tool must refuse |
| `databaseUrl` | **Connect**, then **Session pooler**. Replace the password placeholder with the password |
| `publishableKey` | **Settings > API Keys**. Starts with `sb_publishable_`. Create one if there is none |
| `legacyAnonKey` | The same page, older keys, the one named `anon`. **Not `service_role`.** Leave empty if there is none |

Leave the other settings alone.

- [ ] **Database Settings > SSL Configuration > Download Certificate**. Save it as `.env.h0h1/ca.crt`.

## 3. Switch to the test signing key (5 minutes and a wait)

- [ ] **Settings > JWT signing keys**. If it offers **Migrate JWT secret**, click that first.
- [ ] Create a **standby key** by importing an existing one. Paste the whole contents of `.env.h0h1/signing-key.json`.
      If a standby key is already there, remove it first.
- [ ] Check that the key ID shown equals `signingKeyId` in the settings. If not, copy the one shown into the settings.
- [ ] **Wait 20 minutes**, then click **Rotate key**.

## 4. Say go

- [ ] Tell Claude the project is ready, and give **only the `projectRef`**. Claude checks the settings without connecting, then
      asks for your go before the run.

## Afterwards

- [ ] When Claude asks, rotate to a new key and **revoke** the old one. This is test H0-14.
- [ ] **Delete the project**: project settings, at the bottom of the general page. Check the name twice.

## If something looks wrong

Delete the project. It holds nothing real, and deleting it stops everything at once.
