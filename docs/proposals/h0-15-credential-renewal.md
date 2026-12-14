# H0-15: how the publisher keeps a valid credential

Status: **comparison only. Nothing is chosen, created or deployed.** A founder decides after the tests below.
Sources were read on 2026-12-13.

**H0-15 is UNRESOLVED.** The disposable-project tests of 2026-12-14 covered none of these options.

## The problem

The publisher needs a credential for one limited database role. Supabase's documented way is a token signed with the
project's signing key. **That key can sign a token for any role, including `service_role`**, so it must not be on the
app server, which the public can reach. Short tokens expire, so something has to renew them.

## Options

| | How it works | If the app server leaks | Signing key on the app server | Open question |
| --- | --- | --- | --- | --- |
| **A. Secret API key for the custom role** | Supabase issues a key tied to `publisher` instead of `service_role` | The publisher's few rights, until the key is deleted | No. Nobody handles it | **Is it supported, and on which plan?** |
| **B. A publisher account in Supabase Auth** | The server signs in as one fixed account. A Supabase hook gives that account, and no other, the publisher role | The same, until the account is removed | No. Supabase signs | Does Supabase accept a custom role from the hook? |
| **C. A separate token service** | A small private service holds the signing key and only ever signs publisher tokens | The same, while it can still ask for tokens | No, but **a second server holds it** | Who runs and secures it |
| **D. A founder makes a token by hand** | For example every week, on a founder's machine | The same, until it expires or is stopped | No. A founder's machine holds it | Is a missed renewal acceptable? Publishing stops until it is done |

In every option the leak can also be stopped at once for all publisher credentials with `03-stop.sql` (test H0-12),
without signing athletes out.

**Ruled out**
- The ordinary secret key, or an Edge Function that receives it: full access to all athlete data.
- Our own login provider (custom OIDC). Supabase [takes the role from the provider's token](https://supabase.com/docs/guides/auth/third-party/custom-oidc)
  and documents no way to limit which role it may name. Our provider's key would then be as powerful as the signing key.
- A signing service such as a cloud KMS called directly by the app server. It signs whatever it is given, so the server
  could still obtain a `service_role` token. It can protect the key *inside* option C.

## What is known about A and B

**A looks best and is the least certain.**
- The Management API accepts a [`secret_jwt_template`](https://supabase.com/docs/reference/api/v1-create-project-api-key) when
  a key is created, but the page does not say which roles are allowed.
- The [API key guide](https://supabase.com/docs/guides/api/api-keys) mentions only `service_role`.
- A maintainer of Supabase's Terraform provider wrote on 2026-12-04 that custom roles on secret keys are
  ["plan-gated and not yet documented as a supported feature"](https://github.com/supabase/terraform-provider-supabase/pull/381).
- Supabase says deleting a secret key [revokes it instantly](https://github.com/orgs/supabase/discussions/29260). Such a key does
  not expire, so it needs a rotation date.

**B uses documented parts in an undocumented combination.**
- The [access token hook](https://supabase.com/docs/guides/auth/auth-hooks/custom-access-token-hook) is available on Free and Pro.
  Its example changes the role, but its schema lists only `anon` and `authenticated`.
- The hook runs at **every** sign-in. A mistake in it could stop athletes signing in, or give one of them the publisher role.
  It must compare one fixed account id and never read anything a user can edit.
- The server holds that account's password, which is long-lived.

## How this gets answered

**Founder decision, 2026-12-13: Supabase support will not be contacted.** A and B are investigated from official
documentation and by trying them in the disposable project, after H0 and H1 have run. Each needs its own founder approval.

**Something working in the test project is not the same as Supabase supporting it.** Unless the documentation says it is
supported, the feature can change or stop without notice, and on another plan it may behave differently.

| Step | What happens | Who | Result if it fails |
| --- | --- | --- | --- |
| A1 | Create a secret key with `secret_jwt_template.role = "h0_publisher"` through the Management API | Founder | A is out for this plan. Record the exact refusal |
| A2 | Run the A rows below with that key | Claude | A is out |
| B1 | Add the hook and one test account in the dashboard, from SQL reviewed first | Founder | B is out |
| B2 | Run the B rows below | Claude | B is out |

**A1 without a full-access token.** The API key guide shows no way to choose a role in the dashboard. Supabase access tokens
can now be [limited to one project and to chosen permissions](https://supabase.com/docs/guides/platform/personal-access-tokens).
The founder creates one **limited to the test project, with only API keys access**, with the shortest expiry offered, uses it
once on their own machine, and revokes it. A full-access token reaches every project, production included, and is never used.
The runner never sees either token. If a limited token cannot be created, stop: A is not tested.

D stays the fallback for a small pilot: it needs no new system, and forgetting it stops publishing but exposes nothing. C only
if publishing must run unattended and A and B both fail.

## Tests, if approved

Run H0 rows 1 to 12 with the real credential in place of the test token, and also:

| Option | Extra test | Expected |
| --- | --- | --- |
| A | Delete the key, then use it | Refused by Storage and the Data API within 60 seconds |
| A | Try to change or create keys using the key itself | Refused |
| B | Sign in as an athlete, including one whose profile data claims the publisher role | `authenticated`, never the publisher |
| B | Make the hook fail | Nobody gets the publisher role. Record whether athletes can still sign in |
| B | Remove the publisher account, then renew and use its token | No new token. The old one is refused after the stop |
| D | Let the token expire during a publish | The publish is refused and the old page stays |


## Decision needed later

Which option, and for A, C and D how often the credential is renewed and by whom. Until then H0 can be at best
**CONDITIONAL**, and no production credential is created.
