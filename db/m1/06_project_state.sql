-- M1, forward-only addition to 02 and 05: one durable row says whether this project is in a cutover.
-- No account deletion opens during a cutover, and no cutover starts while a deletion is open.
--
-- NOT A MIGRATION, and not independently reviewed. Nothing reads db/m1/ except the tests. Needs
-- 01 to 05 first.
--
-- IT DOES NOT PROTECT THE FIRST INSTALLATION OF M1. Until this file is committed there is no row
-- to lock, and nothing here can see a deletion that ran before M1 or beside it. That takes the
-- founders' own freeze: docs/ai/RUNBOOK-m1-first-install.md. It leaves the project in the cutover
-- 'm1-install', which a founder ends by hand after checking the installation.
--
-- LOCK ORDER: this row, then publishing_switch, then the owner lock, then what 02 to 05 list.
-- Opening a deletion takes this row FOR SHARE, so deletions do not wait for each other. Starting,
-- checking or ending a cutover takes it FOR UPDATE, which conflicts with that, and then takes no
-- owner lock. So whichever is first is finished, or undone, before the other looks. FOR KEY SHARE
-- would not do: a plain UPDATE of the row, written by hand, does not wait for it.
--
-- Drafts, publishing and unpublishing never read this row.

create table private.project_state (
  id boolean primary key default true check (id),
  state text not null check (state in ('normal', 'cutover')),
  -- Which cutover, for example 'm1b'. Whoever ends it must name it.
  label text check (label ~ '^[a-z0-9][a-z0-9._-]{1,62}$'),
  started_at timestamptz,
  check ((state = 'cutover') = (label is not null) and (state = 'cutover') = (started_at is not null))
);
alter table private.project_state enable row level security;
revoke all on table private.project_state from public, anon, authenticated, service_role;

-- What another transaction did while this one waited is seen only at READ COMMITTED. At REPEATABLE
-- READ a cutover would miss a deletion that was opened while it waited, without any error.
create function private.require_read_committed()
returns void
language plpgsql
set search_path = ''
as $$
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'read committed isolation required' using errcode = '25000';
  end if;
end;
$$;

-- The caller has locked the row first, in a statement of its own. A deletion stays open after its
-- Auth user is gone, so this counts it until it is closed.
create function private.require_no_open_deletion()
returns void
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.account_deletions d where d.closed_at is null) then
    raise exception 'an account deletion is open' using errcode = '55000', detail = 'deletion:open';
  end if;
end;
$$;

-- Before a deletion may open. Holds the row until the transaction ends. Anything but one row that
-- says 'normal' is a refusal.
create function private.require_deletions_allowed()
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_state text;
begin
  perform private.require_read_committed();
  select s.state into v_state from private.project_state s where s.id for share;
  if v_state = 'normal' then
    return;
  end if;
  raise exception 'no account deletion can be opened now'
    using errcode = '55000',
      detail = 'project-state:' || case when v_state = 'cutover' then 'cutover' else 'missing' end;
end;
$$;

-- ── What holds for every write, also one that calls none of these functions ────

-- The row is changed only by start_cutover and clear_cutover, which say so for their own
-- transaction. That guards against mistakes: the owner could say it too. What does not depend on
-- it is the check on entering a cutover.
create function private.guard_project_state()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception 'the project state cannot be removed'
      using errcode = '55000', detail = 'project-state:protected';
  end if;
  if tg_op = 'UPDATE' and (
    coalesce(current_setting('athlesite.project_state', true), '') <> 'change'
    or new.state is not distinct from old.state
  ) then
    raise exception 'the project state changes through start_cutover and clear_cutover'
      using errcode = '55000', detail = 'project-state:protected';
  end if;
  -- A row that was lost comes back only as a cutover, for a founder to end.
  if tg_op = 'INSERT' and new.state is distinct from 'cutover' then
    raise exception 'the project state starts as a cutover'
      using errcode = '55000', detail = 'project-state:protected';
  end if;
  if new.state = 'cutover' then
    perform private.require_read_committed();
    perform private.require_no_open_deletion();
  end if;
  return new;
end;
$$;

create trigger guard_project_state
  before insert or update or delete on private.project_state
  for each row execute function private.guard_project_state();
create trigger guard_project_state_truncate
  before truncate on private.project_state
  for each statement execute function private.guard_project_state();

-- A deletion is opened, and its address recorded as dealt with, only by the functions of 05, which
-- end the invitations and take the page down with it. A record written by hand would do neither, and
-- look the same afterwards. As above, the owner could pretend; the question to the row is asked anyway.
--
-- NOTHING CAN CLOSE ONE YET. A closed record lets a cutover start, so it must mean that the deletion
-- is complete: no Auth user left, no late upload possible, no file left. Nothing here can show that.
-- It takes close_account_deletion (the specification, section 9), which needs the evidence of gate
-- H4 and does not exist. So every write that closes a record, or changes when it was closed, is
-- refused, whoever claims to make it. No setting lets one through. The function that closes them must
-- change this guard, in a reviewed change of its own, and before the first deletion is opened: with
-- one open, no cutover starts and no later migration goes through.
--
-- Removing the record of an open one would hide it, so that is refused too.
create function private.guard_account_deletion()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_opens boolean;
begin
  if tg_op = 'TRUNCATE'
     or tg_op = 'DELETE' and old.closed_at is null
     or tg_op = 'UPDATE' and old.closed_at is null and new.owner_user_id <> old.owner_user_id then
    raise exception 'the record of an open account deletion cannot be removed'
      using errcode = '55000', detail = 'deletion:open';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if new.closed_at is not null
     and (tg_op = 'INSERT' or new.closed_at is distinct from old.closed_at) then
    raise exception 'nothing can show yet that an account deletion is complete'
      using errcode = '55000', detail = 'deletion:not-complete';
  end if;
  v_opens := new.closed_at is null and (tg_op = 'INSERT' or old.closed_at is not null);
  -- The wait for late uploads is counted from here. No function changes it on its own, so nobody may,
  -- and saying so for a function does not help.
  if tg_op = 'UPDATE' and not v_opens and new.opened_at is distinct from old.opened_at then
    raise exception 'the time a deletion was opened cannot be changed'
      using errcode = '55000', detail = 'deletion:protected';
  end if;
  if (v_opens or new.address_settled_at is not null
      and (tg_op = 'INSERT' or new.address_settled_at is distinct from old.address_settled_at))
     and coalesce(current_setting('athlesite.account_deletion', true), '') <> 'change' then
    raise exception 'a deletion is opened with private.open_account_deletion'
      using errcode = '55000', detail = 'deletion:protected';
  end if;
  if v_opens then
    perform private.require_deletions_allowed();
    -- Whatever time the writer brought along. A later one only makes the wait longer.
    new.opened_at := clock_timestamp();
  end if;
  return new;
end;
$$;

create trigger guard_account_deletion
  before insert or update or delete on public.account_deletions
  for each row execute function private.guard_account_deletion();
create trigger guard_account_deletion_truncate
  before truncate on public.account_deletions
  for each statement execute function private.guard_account_deletion();

-- Also when session_replication_role is 'replica', which skips ordinary triggers.
alter table private.project_state enable always trigger guard_project_state;
alter table private.project_state enable always trigger guard_project_state_truncate;
alter table public.account_deletions enable always trigger guard_account_deletion;
alter table public.account_deletions enable always trigger guard_account_deletion_truncate;

-- ── Whether the guards are there ──────────────────────────────────────────────

-- Every guard of 02, 04, 05 and 06 that is missing or switched off, as
-- 'schema.table.trigger'. Empty is right. The owner can always switch one off; this is so that it
-- does not go unnoticed. It cannot say what was written meanwhile, or in a session that skipped
-- ordinary triggers: see "Maintenance" in db/m1/README.md.
create function private.guards_off()
returns text[]
language sql
stable
set search_path = ''
as $$
  select coalesce(array_agg(g.on_table || '.' || g.name order by g.on_table, g.name), '{}')
  from (values
    ('private.project_state', 'guard_project_state', 'A'),
    ('private.project_state', 'guard_project_state_truncate', 'A'),
    ('public.account_deletions', 'guard_account_deletion', 'A'),
    ('public.account_deletions', 'guard_account_deletion_truncate', 'A'),
    ('private.deletion_addresses', 'guard_deletion_address', 'A'),
    ('private.deletion_addresses', 'guard_deletion_address_truncate', 'A'),
    ('public.pilot_invites', 'guard_ended_invitation', 'A'),
    ('public.pilot_invites', 'guard_pilot_invite', 'A'),
    ('public.pilot_invites', 'guard_invitations_truncate', 'A'),
    ('public.athlete_profiles', 'guard_published_username', 'A'),
    ('private.published_usernames', 'guard_username_reservation', 'A'),
    ('private.published_usernames', 'guard_username_reservation_truncate', 'A'),
    ('auth.users', 'shut_out_changed_address', 'O'),
    ('auth.users', 'shut_out_new_address', 'O')
  ) as g (on_table, name, enabled)
  where not exists (
    select 1 from pg_catalog.pg_trigger t
    where t.tgrelid = g.on_table::regclass and t.tgname = g.name
      and t.tgenabled::text in ('A', g.enabled)
  )
$$;

create function private.require_guards()
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_off text[] := private.guards_off();
begin
  if cardinality(v_off) > 0 then
    raise exception 'a guard is switched off or missing'
      using errcode = '55000', detail = 'guards-off:' || array_to_string(v_off, ', ');
  end if;
end;
$$;

-- ── Founder only, in the SQL editor ───────────────────────────────────────────

-- Every refusal below is 55000, changes nothing, and says why in its detail:
--   deletion:open            an account deletion is open, also when its Auth user is gone
--   deletion:not-complete    someone tried to close one by hand: see guard_account_deletion
--   project-state:cutover    a cutover is under way
--   project-state:normal     none is
--   project-state:label      it is another one
--   project-state:missing    the row is gone: stop, and find out why
--   guards-off:...           these triggers are missing or switched off: put them back, and first
--                            repair what was written meanwhile ("Maintenance" in db/m1/README.md)

-- Locks the row and returns it. For the functions below.
create function private.lock_project_state()
returns private.project_state
language plpgsql
set search_path = ''
as $$
declare
  v_row private.project_state;
begin
  perform private.require_read_committed();
  select * into v_row from private.project_state s where s.id for update;
  if v_row.state is null or v_row.state not in ('normal', 'cutover') then
    raise exception 'the project state is missing'
      using errcode = '55000', detail = 'project-state:missing';
  end if;
  return v_row;
end;
$$;

-- Commit this on its own, before the migration, so that a migration that fails, or a connection
-- that is lost, leaves the project in the cutover. Nothing ends it but clear_cutover.
create function private.start_cutover(p_label text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_row private.project_state := private.lock_project_state();
begin
  if v_row.state <> 'normal' then
    raise exception 'a cutover is under way: %', v_row.label
      using errcode = '55000', detail = 'project-state:cutover';
  end if;
  if p_label is null then
    raise exception 'a label is required' using errcode = '22004';
  end if;
  -- Now that the row is locked. The trigger asks this too, but may be switched off.
  perform private.require_no_open_deletion();
  perform private.require_guards();
  perform set_config('athlesite.project_state', 'change', true);
  update private.project_state s
  set state = 'cutover', label = p_label, started_at = clock_timestamp()
  where s.id
  returning * into v_row;
  perform set_config('athlesite.project_state', '', true);
  return to_jsonb(v_row) - 'id';
end;
$$;

-- The first statement of every later migration that relies on no deletion being open, inside its
-- own transaction. It asks again, and holds the row until that migration commits.
create function private.require_cutover(p_label text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_row private.project_state := private.lock_project_state();
begin
  if v_row.state <> 'cutover' then
    raise exception 'no cutover is under way'
      using errcode = '55000', detail = 'project-state:normal';
  end if;
  if v_row.label is distinct from p_label then
    raise exception 'another cutover is under way: %', v_row.label
      using errcode = '55000', detail = 'project-state:label';
  end if;
  perform private.require_no_open_deletion();
  perform private.require_guards();
end;
$$;

-- After the founders have checked the result. Waits for a migration that is still running.
create function private.clear_cutover(p_label text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_row private.project_state;
begin
  perform private.require_cutover(p_label);
  perform set_config('athlesite.project_state', 'change', true);
  update private.project_state s
  set state = 'normal', label = null, started_at = null
  where s.id
  returning * into v_row;
  perform set_config('athlesite.project_state', '', true);
  return to_jsonb(v_row) - 'id';
end;
$$;

revoke all on function
  private.require_read_committed(),
  private.require_no_open_deletion(),
  private.require_deletions_allowed(),
  private.guard_project_state(),
  private.guard_account_deletion(),
  private.guards_off(),
  private.require_guards(),
  private.lock_project_state(),
  private.start_cutover(text),
  private.require_cutover(text),
  private.clear_cutover(text)
from public, anon, authenticated, service_role;

-- Creating the triggers locked account_deletions against writes until this commits, so a deletion
-- that 05 already opened is seen here, and stops the whole file.
insert into private.project_state (state, label, started_at)
values ('cutover', 'm1-install', clock_timestamp());

-- Nor one that was closed before the guard was there: nobody can say that it was complete.
do $$
begin
  if exists (select 1 from public.account_deletions d where d.closed_at is not null) then
    raise exception 'an account deletion was closed, and nothing can show that it was complete'
      using errcode = '55000', detail = 'deletion:not-complete';
  end if;
end;
$$;

-- As at the end of 04 and 05, now for this table and these functions too.
do $$ begin perform private.require_no_unexpected_access(); end; $$;
