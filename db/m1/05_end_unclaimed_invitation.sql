-- M1, forward-only addition to 02: opening an account deletion also ends an invitation that the
-- account never claimed.
--
-- NOT A MIGRATION, and not independently reviewed. Nothing reads db/m1/ except the tests. Needs
-- 01 to 04 first. 02_private_drafts.sql stays frozen and unedited: its open_account_deletion is
-- replaced here. NEEDS 06 AFTER IT: both functions that open a deletion ask it first whether they
-- may, so until 06 is there they fail and open nothing.
--
-- Founder decision of 2026-12-13. Otherwise someone could delete their account, sign up again
-- with the same address, and be let back in.
--
-- Only an address the account has VERIFIED counts; any other may be someone else's, mistyped. An
-- invitation claimed by another account is not touched.
--
-- WHILE THE DELETION IS OPEN THE ADDRESS STAYS SHUT OUT. If it had no invitation, an ended one is
-- added in its name, because after the Auth user is gone nothing else would remember the address.
-- An ended invitation cannot be deleted, moved or given back until EVERY deletion that shut the
-- address out is closed, and closing one does not exist yet. Even then a founder must give it
-- back on purpose.

-- Every address each deletion shut out. One account can have several, because it can change its
-- address, and one address can belong to several deletions, because it can be used again. A row
-- counts for as long as its deletion is open. Closing may one day remove the rows of that
-- deletion, and the ended invitation only when no other row names its address.
--
-- No foreign keys: it must outlive the account, and an address may have no invitation. In the
-- schema private, which the Data API does not serve; 04 names anyone else who can write it.
create table private.deletion_addresses (
  owner_user_id uuid not null,
  email text not null check (email = lower(btrim(email) collate "C") and strpos(email, '@') > 1),
  primary key (owner_user_id, email)
);
create index deletion_addresses_email on private.deletion_addresses (email);
alter table private.deletion_addresses enable row level security;
revoke all on table private.deletion_addresses from public, anon, authenticated, service_role;

-- A row whose deletion is open is what keeps its address out, so it cannot be changed or removed.
create function private.guard_deletion_address()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE' or exists (
    select 1 from public.account_deletions d
    where d.owner_user_id = old.owner_user_id and d.closed_at is null
  ) then
    raise exception 'an account deletion is open for this address'
      using errcode = '55000', detail = 'deletion:open';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create trigger guard_deletion_address
  before update or delete on private.deletion_addresses
  for each row execute function private.guard_deletion_address();
create trigger guard_deletion_address_truncate
  before truncate on private.deletion_addresses
  for each statement execute function private.guard_deletion_address();

-- Whether a deletion that is open now shut this address out.
create function private.address_is_shut_out(p_email text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from private.deletion_addresses a
    join public.account_deletions d on d.owner_user_id = a.owner_user_id
    where a.email = p_email and d.closed_at is null
  )
$$;

-- When the last address the account had verified was dealt with, in the deletion that is open now.
-- Empty means nobody can say so. Emptied when a closed deletion is opened again, and when the
-- account verifies an address that cannot be dealt with.
alter table public.account_deletions add column address_settled_at timestamptz;

-- Beside guard_pilot_invite in 02, which is frozen and lets a founder do anything to an unclaimed
-- invitation. Like that one, it guards against mistakes, not against the database owner.
--
-- A founder's change that meets an opening deletion waits for it, on the row or on the address,
-- which is the primary key. PostgreSQL then calls this with the row as the deletion left it.
create function private.guard_ended_invitation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Ending one is always allowed. One that an account has claimed is that account's own, and
  -- guard_pilot_invite looks after it, in every mode.
  if tg_op <> 'INSERT' and old.owner_user_id is null and (
    tg_op = 'DELETE'
    or (new.email, new.owner_user_id) is distinct from (old.email, old.owner_user_id)
    or old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at
  ) and private.address_is_shut_out(old.email) then
    raise exception 'an account deletion is open for this address'
      using errcode = '55000', detail = 'deletion:open';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  -- Only a change that would make it usable, or that claims it, is looked at. The second question
  -- helps if the triggers on auth.users did not run, for as long as that account exists.
  if new.revoked_at is null
     and (new.owner_user_id is null or tg_op = 'UPDATE' and old.owner_user_id is null) and (
    private.address_is_shut_out(new.email)
    or exists (
      select 1 from public.account_deletions d
      where d.closed_at is null and private.confirmed_email(d.owner_user_id) = new.email
    )
  ) then
    raise exception 'an account deletion is open for this address'
      using errcode = '55000', detail = 'deletion:open';
  end if;
  return new;
end;
$$;

create trigger guard_ended_invitation
  before insert or update or delete on public.pilot_invites
  for each row execute function private.guard_ended_invitation();

-- TRUNCATE runs no row trigger, so it would also take the claimed invitations. One of those can be all
-- that remembers an address its account no longer uses, and an older copy of it, put back afterwards, is
-- unclaimed: somebody else could then use it. Always refused, because a claimed invitation may never be
-- deleted. An unclaimed one still can be, by itself.
create function private.guard_invitations_truncate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'the invitations cannot be emptied'
    using errcode = '55000', detail = 'invitation:protected';
end;
$$;

create trigger guard_invitations_truncate
  before truncate on public.pilot_invites
  for each statement execute function private.guard_invitations_truncate();

-- These only refuse, on tables of ours, so they also run where session_replication_role is
-- 'replica', which skips ordinary triggers. The two on auth.users below do not: that table belongs
-- to Supabase, only its owner may change it so, and restoring accounts in that mode is something
-- Supabase does. See "Maintenance" in db/m1/README.md for what to do after such work.
alter table public.pilot_invites enable always trigger guard_ended_invitation;
-- The one of 02 as well, which stays as it is written there. Without it that mode could hand an
-- invitation claimed by an account that is being deleted to another account, and revive it.
alter table public.pilot_invites enable always trigger guard_pilot_invite;
alter table public.pilot_invites enable always trigger guard_invitations_truncate;
alter table private.deletion_addresses enable always trigger guard_deletion_address;
alter table private.deletion_addresses enable always trigger guard_deletion_address_truncate;

-- Ends the unclaimed invitation for one address, and keeps the address shut out for this deletion.
-- The address is normalized. The caller holds the owner lock, and the deletion is open. Returns:
--   'revoked'             there was one, and it is ended now
--   'already_revoked'     it had ended before
--   'none'                there was none to end. The address is recorded as ended
--   'claimed_by_another'  another account has claimed it. That invitation is not touched, and
--                         nobody new can be invited to the address
create function private.shut_out_address(p_owner uuid, p_email text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_invite public.pilot_invites;
  v_claimed_by uuid;
begin
  insert into private.deletion_addresses (owner_user_id, email) values (p_owner, p_email)
  on conflict do nothing;
  loop
    -- If another account is claiming it now, this waits, then sees it claimed and finds nothing.
    select * into v_invite
    from public.pilot_invites i
    where i.email = p_email and i.owner_user_id is null
    for update;
    if found then
      update public.pilot_invites i
      set revoked_at = coalesce(i.revoked_at, clock_timestamp())
      where i.email = p_email;
      return case when v_invite.revoked_at is null then 'revoked' else 'already_revoked' end;
    end if;
    -- Claimed ones are never given back, so reading is enough. Trying to add the address instead
    -- would wait for whoever is changing that invitation. Two accounts that have each other's old
    -- address, and are deleted at the same moment, would then wait for each other.
    select i.owner_user_id into v_claimed_by from public.pilot_invites i where i.email = p_email;
    if v_claimed_by is not null then
      return case when v_claimed_by = p_owner then 'none' else 'claimed_by_another' end;
    end if;
    -- If a founder is adding it now, this waits, and then finds it above.
    insert into public.pilot_invites (email, revoked_at)
    values (p_email, clock_timestamp())
    on conflict (email) do nothing;
    if found then
      return 'none';
    end if;
  end loop;
end;
$$;

-- The functions below say for their own statement that they open a deletion or record that its
-- address was dealt with; 06 refuses either from anyone who does not. That guards against mistakes,
-- as in guard_pilot_invite: the database owner could say it too.

-- That, for the address the account has verified now. The caller holds the owner lock and has
-- opened the deletion. Returns the same, or, when the account has no verified address or is gone:
--   'already_settled'  its last verified address was dealt with while this deletion was open
--   'address_unknown'  nothing shows that. An older address that was ended is not an answer: a
--                      founder must find out the last one; see settle_deletion_address
create function private.end_unclaimed_invitation(p_owner uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_email text := private.confirmed_email(p_owner);
  v_result text;
begin
  if v_email is null and exists (
    select 1 from public.account_deletions d
    where d.owner_user_id = p_owner and d.closed_at is null and d.address_settled_at is not null
  ) then
    return 'already_settled';
  end if;
  -- pilot_invites cannot hold an address without a name before the @.
  if (strpos(v_email, '@') > 1) is not true then
    -- It has verified another address since the last one that was dealt with.
    if v_email is not null then
      update public.account_deletions d
      set address_settled_at = null
      where d.owner_user_id = p_owner and d.closed_at is null and d.address_settled_at is not null;
    end if;
    return 'address_unknown';
  end if;
  v_result := private.shut_out_address(p_owner, v_email);
  perform set_config('athlesite.account_deletion', 'change', true);
  update public.account_deletions d
  set address_settled_at = clock_timestamp()
  where d.owner_user_id = p_owner and d.closed_at is null;
  perform set_config('athlesite.account_deletion', '', true);
  return v_result;
end;
$$;

-- An account being deleted can still change its address, to one that has an unused invitation too.
-- Then the new address is shut out in the same transaction as the change, and nobody has to run
-- anything again. An unverified address is left alone until it is verified. The same when an account
-- is made again under a uid whose deletion is open, as an administrator can do.
--
-- Whoever changes the address, here Supabase Auth, has no rights to these tables, so this runs with
-- its owner's. It takes only the row it is called for, and nobody can call it directly.
--
-- It waits for the owner lock, so a deletion opening at the same moment either sees the new address
-- or is seen here. That is the one place where the account's row in auth.users is locked first. The
-- functions that hold the owner lock only read that row, or point a foreign key at its id, which a
-- change of address does not block as long as no unique index PostgreSQL could point a foreign key
-- at covers the address. HOSTED: check that, and that the owner of this file may add a trigger to
-- auth.users. If it is wrong, PostgreSQL ends one of the two with a deadlock error, and neither the
-- change nor the deletion is half done.
create function private.shut_out_changed_address()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.lock_owner(new.id);
  if exists (
    select 1 from public.account_deletions d where d.owner_user_id = new.id and d.closed_at is null
  ) then
    perform private.end_unclaimed_invitation(new.id);
  end if;
  return null;
end;
$$;

create trigger shut_out_changed_address
  after update on auth.users
  for each row
  when (
    (old.email, old.email_confirmed_at, old.deleted_at)
      is distinct from (new.email, new.email_confirmed_at, new.deleted_at)
  )
  execute function private.shut_out_changed_address();

create trigger shut_out_new_address
  after insert on auth.users
  for each row
  when (new.email is not null and new.email_confirmed_at is not null and new.deleted_at is null)
  execute function private.shut_out_changed_address();

-- Founder only, in the SQL editor, after 'address_unknown': names the last address the account had
-- verified, from evidence outside this database, and shuts it out for the recorded deletion. This
-- is the way, and private.revoke_pilot_invite is not: that does not tie the invitation to the
-- deletion, so it could be given back. Returns what shut_out_address does. Safe to run again.
--
-- An account that was removed before any deletion was opened, and never claimed an invitation, is
-- one open_account_deletion cannot know. Only for such a uid this records the deletion itself, so
-- that the address has something to be tied to.
--
-- It can only shut out, never let in. Refused, changing nothing:
--   P0002  no open deletion for this account: open it first
--   55000  'address:known'   the account has a verified address: open the deletion again instead
--   55000  'invite:claimed'  another account has claimed it. It may be the same person, back
--                            already, or somebody else: founders decide
--   22023  not an address an invitation could have
create function private.settle_deletion_address(p_owner uuid, p_email text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_email text := lower(btrim(p_email) collate "C");
  v_result text;
begin
  perform private.require_deletions_allowed();
  perform private.lock_owner(p_owner);
  if not exists (select 1 from auth.users u where u.id = p_owner)
     and not exists (select 1 from public.pilot_invites i where i.owner_user_id = p_owner) then
    perform set_config('athlesite.account_deletion', 'change', true);
    insert into public.account_deletions (owner_user_id) values (p_owner)
    on conflict (owner_user_id) do nothing;
    perform set_config('athlesite.account_deletion', '', true);
  end if;
  if not exists (
    select 1 from public.account_deletions d where d.owner_user_id = p_owner and d.closed_at is null
  ) then
    raise exception 'no open deletion for this account' using errcode = 'P0002';
  end if;
  if private.confirmed_email(p_owner) is not null then
    raise exception 'this account has a verified address; open its deletion again instead'
      using errcode = '55000', detail = 'address:known';
  end if;
  if (strpos(v_email, '@') > 1) is not true then
    raise exception 'an email address is required' using errcode = '22023';
  end if;
  v_result := private.shut_out_address(p_owner, v_email);
  if v_result = 'claimed_by_another' then
    raise exception 'another account has claimed the invitation for this address'
      using errcode = '55000', detail = 'invite:claimed';
  end if;
  perform set_config('athlesite.account_deletion', 'change', true);
  update public.account_deletions d
  set address_settled_at = clock_timestamp()
  where d.owner_user_id = p_owner;
  perform set_config('athlesite.account_deletion', '', true);
  return v_result;
end;
$$;

-- Founder only, as before. It now answers with both results, for example
-- {"deletion": "opened", "unclaimed_invitation": "revoked"}, which needs a new return type, and
-- PostgreSQL cannot change that in place.
--
-- Safe to run again, also after the Auth user is gone: a recorded deletion is enough to know the
-- account. Only a uid with no account, claimed invitation or deletion is refused.
--
-- Lock order: the project state of 06, owner lock, claimed invitation, live row, then unclaimed invitations by address.
-- Nothing that holds an unclaimed invitation waits for this owner's lock.
drop function private.open_account_deletion(uuid);
create function private.open_account_deletion(p_owner uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_opened boolean;
  v_now text;
  v_email text;
  v_result text;
  v_answer text;
begin
  perform private.require_deletions_allowed();
  perform private.lock_owner(p_owner);
  if not exists (select 1 from auth.users u where u.id = p_owner)
     and not exists (select 1 from public.pilot_invites i where i.owner_user_id = p_owner)
     and not exists (select 1 from public.account_deletions d where d.owner_user_id = p_owner) then
    raise exception 'no such account' using errcode = 'P0002';
  end if;
  -- A closed record is opened again; reporting it as open would leave no fence.
  perform set_config('athlesite.account_deletion', 'change', true);
  insert into public.account_deletions as d (owner_user_id) values (p_owner)
  on conflict (owner_user_id) do update
    set opened_at = clock_timestamp(), closed_at = null, address_settled_at = null
    where d.closed_at is not null;
  v_opened := found;
  perform set_config('athlesite.account_deletion', '', true);
  perform private.end_participation(p_owner);
  -- Opened again after it was closed: every address it had before is shut out again, also one that
  -- was given back meanwhile. The one it has now goes with them, in order, or two deletions that
  -- have each other's addresses could wait for each other.
  v_now := private.confirmed_email(p_owner);
  if v_opened then
    for v_email in
      select a.email from private.deletion_addresses a where a.owner_user_id = p_owner
      union select v_now where strpos(v_now, '@') > 1
      order by 1
    loop
      v_result := private.shut_out_address(p_owner, v_email);
      if v_email = v_now then
        v_answer := v_result;
      end if;
    end loop;
  end if;
  v_result := private.end_unclaimed_invitation(p_owner);
  return jsonb_build_object(
    'deletion', case when v_opened then 'opened' else 'already_open' end,
    'unclaimed_invitation', coalesce(v_answer, v_result)
  );
end;
$$;

revoke all on function
  private.guard_deletion_address(),
  private.address_is_shut_out(text),
  private.guard_ended_invitation(),
  private.guard_invitations_truncate(),
  private.shut_out_address(uuid, text),
  private.end_unclaimed_invitation(uuid),
  private.shut_out_changed_address(),
  private.settle_deletion_address(uuid, text),
  private.open_account_deletion(uuid)
from public, anon, authenticated, service_role;

-- As at the end of 04, now for these functions too.
do $$ begin perform private.require_no_unexpected_access(); end; $$;
