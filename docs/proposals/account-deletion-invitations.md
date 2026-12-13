# Account deletion also ends an unclaimed invitation

Status: **design, not implemented.** Founder decision of 2026-12-13. It goes into the M1 slice that updates the deletion
tool, not into PR #47.

## The decision

Opening an account deletion also revokes an unclaimed invitation for that account's **verified** email address.
Otherwise someone could delete their account, sign up again with the same address, and be let back in.

## Behavior

| Situation when the deletion is opened | Result |
| --- | --- |
| An unclaimed invitation for the verified address | Revoked |
| The same, already revoked | Stays revoked |
| The invitation is claimed by another account | **Not touched** |
| The account's address was never verified | Not touched. It may be someone else's address, mistyped |
| The account claimed one invitation, then changed to another invited address | Both end |
| The Auth user is already gone | The address cannot be known. The answer says so, and a founder runs `revoke_pilot_invite(email)` |
| Opened again | Same result, nothing new happens |

If the founders want the person back later, they delete the revoked invitation and add a new one. Adding it without deleting
the old one fails, so nobody is let back in by accident.

## Design

A new column records which deletion ended an unclaimed invitation, so that closing the deletion can remove the row and its
email address. `open_account_deletion` calls the function below after it has ended the claimed invitation.

```sql
alter table public.pilot_invites add column revoked_for uuid;

-- The caller holds the owner lock.
create function private.end_unclaimed_invitation(p_owner uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_email text := private.confirmed_email(p_owner);
  v_invite public.pilot_invites;
begin
  if v_email is null then
    return 'address_unknown';
  end if;
  -- If another account is claiming it now, this waits, then sees it claimed and
  -- finds nothing.
  select * into v_invite
  from public.pilot_invites i
  where i.email = v_email and i.owner_user_id is null
  for update;
  if not found then
    return 'none';
  end if;
  update public.pilot_invites i
  set revoked_at = coalesce(i.revoked_at, clock_timestamp()),
      revoked_for = coalesce(i.revoked_for, p_owner)
  where i.email = v_email;
  return case when v_invite.revoked_at is null then 'revoked' else 'already_revoked' end;
end;
$$;
revoke all on function private.end_unclaimed_invitation(uuid)
from public, anon, authenticated, service_role;
```

`open_account_deletion` then returns both results, for example
`{"deletion": "opened", "unclaimed_invitation": "revoked"}`. `close_account_deletion` removes the rows where
`owner_user_id` or `revoked_for` is the deleted account.

## Why it is safe when things happen at once

| At the same time | Outcome |
| --- | --- |
| This account is claiming it | Both take this owner's lock, so one finishes first. Either the claim is refused, or the invitation is claimed and then ended as claimed |
| Another account with the same address is claiming it | The row lock decides. If the claim commits first, the invitation is theirs and stays. If the deletion commits first, the claim is refused |
| A founder revokes or edits it | The row lock decides. The final state is revoked, unless the founder deleted the row |
| The whole deletion fails | Everything rolls back together, the invitation included |

No new deadlock: the order is this owner's lock, their claimed invitation, then one unclaimed one. Nothing else that locks
an unclaimed invitation then waits for this owner's lock.

## For the deletion tool

1. Open the deletion **first**, while the Auth user still exists. Later, the address is no longer known.
2. Show both results. Treat `address_unknown` as unfinished until a founder confirms the address or that it was never
   verified.
3. Running it again is safe, and repeats the check for an invitation.
4. An invitation a founder adds after that is a deliberate decision and is left alone.

## Checked so far, and tests it needs

The new function ran on its own against PR #47's SQL (`657a940`) in an in-memory database and handled every row of the first
table correctly. Calling it from `open_account_deletion` has not been tried. The two-session cases are reasoned, not run. When
implemented, it needs on the PostgreSQL 17 server:

- each row of both tables;
- a new account with the same address is refused after the deletion;
- the claim race in both orders, with a second account;
- a failure after this step leaves the invitation as it was.
