-- M1, forward-only addition to 04: what the publisher may do with published photos, and how the copies
-- that nobody needs any more are found. Sections 2 and 8 of docs/proposals/private-draft-m1-spec.md.
--
-- NOT A MIGRATION, NOT DEPLOYED, and unaccepted: nobody has reviewed it. Nothing reads db/m1/ except the
-- tests and the local lab. See db/m1/README.md. Run it after 08.
--
-- SQL deletes no photo. It says which ones may go; the cleanup worker (services/publisher) asks Storage, and
-- Storage's policy asks publisher_may_delete() again. IT IS OFF, and it cannot be switched on without saying how
-- long each kind of photo is kept: that is the founders' decision, and no value for it is suggested here. See
-- docs/proposals/photo-retention-options.md.
--
-- WHY A PHOTO IN USE CANNOT GO. Only `retired` and `abandoned` records are ever offered. Neither can become
-- `pending` or `live` again (a trigger refuses it), a new attempt gets a new random name, and an expired attempt is
-- given up under the owner lock that a commit holds until it has ended. On top of that, a photo that any published
-- page or draft names is kept, whatever its record says. What is not known is kept.
--
-- It adds no role, bucket, policy or grant. NOBODY MAY RUN ITS FUNCTIONS YET, exactly like commit_publication.

-- ── When a photo stopped being needed ─────────────────────────────────────────

-- From here the time it is kept is counted. Null means not known, so it is kept.
alter table public.published_media add column ended_at timestamptz;

create function private.guard_media_end()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.state in ('retired', 'abandoned', 'purged') and new.state in ('pending', 'live')
     or old.state = 'purged' and new.state <> 'purged' then
    raise exception 'an attempt that has ended stays ended'
      using errcode = '55000', detail = 'media:ended';
  end if;
  new.ended_at := case
    when new.state in ('retired', 'abandoned') and old.state in ('pending', 'live') then clock_timestamp()
    else old.ended_at
  end;
  return new;
end;
$$;

create trigger guard_media_end
  before update on public.published_media
  for each row execute function private.guard_media_end();
alter table public.published_media enable always trigger guard_media_end;

-- ── The founders' choice, and the record of what was done ─────────────────────

create table private.media_cleanup (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  -- How long a photo is kept after it ended, by what the athlete's page is NOW (private.media_kind). NULL MEANS
  -- UNDECIDED: nothing of that kind may be deleted.
  keep_replaced interval check (keep_replaced >= interval '0'),
  keep_unpublished interval check (keep_unpublished >= interval '0'),
  keep_withdrawn interval check (keep_withdrawn >= interval '0'),
  -- How long after expiry a late copy may still arrive (gates H3 and H4). NULL MEANS UNKNOWN: a record is never
  -- `purged`, and every run looks again.
  late_upload_bound interval check (late_upload_bound >= interval '0'),
  check (not enabled or (keep_replaced is not null and keep_unpublished is not null and keep_withdrawn is not null))
);
insert into private.media_cleanup default values;

-- What cleanup did to each record. It names no athlete and no path, and nothing changes or removes a line.
create table private.media_cleanup_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default clock_timestamp(),
  publication_id uuid not null,
  action text not null check (action in ('retired', 'abandoned', 'absent', 'late-upload', 'purged'))
);
create index media_cleanup_log_publication on private.media_cleanup_log (publication_id, id);

alter table private.media_cleanup enable row level security;
alter table private.media_cleanup_log enable row level security;
revoke all on table private.media_cleanup, private.media_cleanup_log
from public, anon, authenticated, service_role;

create function private.guard_cleanup_log()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'the cleanup log is only added to' using errcode = '55000';
end;
$$;

create trigger guard_cleanup_log
  before update or delete on private.media_cleanup_log
  for each row execute function private.guard_cleanup_log();
create trigger guard_cleanup_log_truncate
  before truncate on private.media_cleanup_log
  for each statement execute function private.guard_cleanup_log();
alter table private.media_cleanup_log enable always trigger guard_cleanup_log;
alter table private.media_cleanup_log enable always trigger guard_cleanup_log_truncate;

-- Founder only, in the SQL editor. All five are stated every time, so that nothing old is kept unnoticed.
create function private.set_media_cleanup(
  p_enabled boolean, p_keep_replaced interval, p_keep_unpublished interval, p_keep_withdrawn interval, p_late_upload_bound interval
)
returns jsonb
language plpgsql
set search_path = ''
as $$
begin
  if p_enabled is null
     or (p_enabled and (p_keep_replaced is null or p_keep_unpublished is null or p_keep_withdrawn is null)) then
    raise exception 'cleanup needs to know how long each kind of photo is kept' using errcode = '22004';
  end if;
  update private.media_cleanup c
  set enabled = p_enabled, keep_replaced = p_keep_replaced, keep_unpublished = p_keep_unpublished,
    keep_withdrawn = p_keep_withdrawn, late_upload_bound = p_late_upload_bound
  where c.id;
  if not found then
    raise exception 'the cleanup setting is missing' using errcode = 'P0002';
  end if;
  return jsonb_build_object('enabled', p_enabled, 'keep_replaced', p_keep_replaced, 'keep_unpublished', p_keep_unpublished,
    'keep_withdrawn', p_keep_withdrawn, 'late_upload_bound', p_late_upload_bound);
end;
$$;

-- ── The rules, each in one place ──────────────────────────────────────────────

-- Whether the copy is there. If row-level security could hide it from the owner, "not there" would mean nothing: then
-- this is an error (42501), and whoever asked changes nothing.
create function private.media_present(p_path text)
returns boolean
language sql
volatile
set search_path = ''
set row_security = off
as $$
  select exists (
    select 1 from storage.objects o where o.bucket_id = 'athlete-media-published' and o.name = p_path
  )
$$;

-- When a late copy can no longer arrive, or null when nobody knows.
create function private.media_settled_at(p_record public.published_media)
returns timestamptz
language sql
volatile
set search_path = ''
as $$
  select coalesce(p_record.purge_after, p_record.expires_at + (select c.late_upload_bound from private.media_cleanup c where c.id))
$$;

-- What the athlete's page is now, not when the photo ended: whoever withdraws or deletes the account also ends the
-- waiting time of photos that were replaced before.
create function private.media_kind(p_owner uuid)
returns text
language sql
volatile
set search_path = ''
as $$
  select case
    -- No account, no valid invitation or participation, or a deletion is open.
    when private.owner_eligible(p_owner) is not true then 'withdrawn'
    when exists (select 1 from public.athlete_profiles p where p.owner_user_id = p_owner and p.is_published) then 'replaced'
    else 'unpublished'
  end
$$;

-- How long this athlete's ended photos are kept, or null when that is undecided.
create function private.media_keep(p_owner uuid)
returns interval
language sql
volatile
set search_path = ''
as $$
  select case private.media_kind(p_owner)
    when 'withdrawn' then c.keep_withdrawn when 'replaced' then c.keep_replaced else c.keep_unpublished
  end
  from private.media_cleanup c where c.id
$$;

-- Why this photo stays, or NULL WHEN IT MAY BE DELETED. Every doubt is a reason to keep it.
create function private.media_kept_because(p_record public.published_media)
returns text
language sql
volatile
set search_path = ''
as $$
  select case
    when p_record.id is null or p_record.destination_path is null then 'no-photo'
    when (p_record.state in ('retired', 'abandoned')) is not true then 'in-use'
    when (p_record.destination_path collate "C"
      ~ ('^' || p_record.owner_user_id::text || '/hero/[0-9a-f]{32}\.(jpg|png|webp)$')) is not true then 'unexpected-path'
    when exists (
      select 1 from public.athlete_profiles p
      where p.is_published and p.hero_photo_path = p_record.destination_path
        or p.hero_source_path = p_record.destination_path or p.profile_photo_path = p_record.destination_path
    ) or exists (
      select 1 from public.athlete_profile_drafts d
      where d.hero_photo_path = p_record.destination_path or d.profile_photo_path = p_record.destination_path
    ) then 'referenced'
    when (select c.enabled from private.media_cleanup c where c.id) is not true then 'cleanup-off'
    when p_record.ended_at is null then 'end-unknown'
    when (clock_timestamp() >= p_record.ended_at + private.media_keep(p_record.owner_user_id)) is not true then 'retention'
  end
$$;

create function private.log_cleanup(p_publication_id uuid, p_action text)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into private.media_cleanup_log (publication_id, action) values (p_publication_id, p_action)
$$;

create function private.last_cleanup(p_publication_id uuid)
returns text
language sql
volatile
set search_path = ''
as $$
  select l.action from private.media_cleanup_log l where l.publication_id = p_publication_id order by l.id desc limit 1
$$;

-- ── For Storage's policies on the published bucket ────────────────────────────

-- Whether the publisher may put a photo at exactly this name now.
create function public.publisher_may_insert(p_name text)
returns boolean
language sql
volatile
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.published_media m
    join public.publishing_switch s on s.id and s.enabled and s.generation = m.generation
    where m.destination_path = p_name
      and m.state = 'pending'
      and clock_timestamp() < m.expires_at
      and private.owner_eligible(m.owner_user_id)
  )
$$;

-- Whether it may delete, and for that see, exactly this one now.
create function public.publisher_may_delete(p_name text)
returns boolean
language sql
volatile
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.published_media m
    where m.destination_path = p_name and private.media_kept_because(m) is null
  )
$$;

-- ── Cleanup ───────────────────────────────────────────────────────────────────

-- The accounts with something to look at, also ones that are gone, in order and in pages. Locks nothing.
create function public.sweep_owners(p_after uuid, p_limit integer)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(f.owner_user_id order by f.owner_user_id), '[]'::jsonb)
  from (
    select distinct m.owner_user_id
    from public.published_media m
    where m.destination_path is not null
      and (p_after is null or m.owner_user_id > p_after)
      and case m.state
        when 'pending' then (clock_timestamp() < m.expires_at) is not true
        when 'live' then not exists (
          select 1 from public.athlete_profiles p
          where p.owner_user_id = m.owner_user_id and p.is_published and p.hero_photo_path = m.destination_path
        )
        when 'purged' then false
        else private.media_present(m.destination_path)
          or coalesce(private.media_settled_at(m) <= clock_timestamp(), false)
      end
    order by m.owner_user_id
    limit least(greatest(coalesce(p_limit, 100), 1), 500)
  ) f
$$;

-- One account: gives up what expired, retires what no published page shows, and answers with every ended photo that
-- is still there or can be closed. `kept` says why one stays; null is the only answer that lets it go.
-- Alone in its transaction, and at READ COMMITTED (private.lock_owner).
create function public.sweep_list(p_owner uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  -- A commit holds this until it has ended, so one in progress is waited for and then seen.
  perform private.lock_owner(p_owner);
  -- Taking a page down does not take the owner lock. This row does make it wait.
  perform 1 from public.athlete_profiles p where p.owner_user_id = p_owner for update;

  for v_id in
    update public.published_media m set state = 'abandoned'
    where m.owner_user_id = p_owner and m.state = 'pending' and m.destination_path is not null
      and (clock_timestamp() < m.expires_at) is not true
    returning m.id
  loop
    perform private.log_cleanup(v_id, 'abandoned');
  end loop;
  -- Only with a photo: the record of a published page without one must stay `live`.
  for v_id in
    update public.published_media m set state = 'retired'
    where m.owner_user_id = p_owner and m.state = 'live' and m.destination_path is not null
      and not exists (
        select 1 from public.athlete_profiles p
        where p.owner_user_id = p_owner and p.is_published and p.hero_photo_path = m.destination_path
      )
    returning m.id
  loop
    perform private.log_cleanup(v_id, 'retired');
  end loop;
  -- It was gone and is back: a copy that was still on its way when it was deleted.
  for v_id in
    select m.id from public.published_media m
    where m.owner_user_id = p_owner and m.state in ('retired', 'abandoned')
      and private.media_present(m.destination_path) and private.last_cleanup(m.id) = 'absent'
  loop
    perform private.log_cleanup(v_id, 'late-upload');
  end loop;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'publication_id', f.id, 'destination_path', f.destination_path, 'state', f.state,
      'present', f.present, 'kept', f.kept
    ) order by f.kept is not null, f.created_at), '[]'::jsonb)
    from (
      select m.id, m.destination_path, m.state, m.created_at, s.present, s.kept
      from public.published_media m
      cross join lateral (
        select private.media_present(m.destination_path) as present, private.media_kept_because(m) as kept
      ) s
      where m.owner_user_id = p_owner and m.state in ('retired', 'abandoned') and m.destination_path is not null
        and (s.present or coalesce(private.media_settled_at(m) <= clock_timestamp(), false))
      -- What can go first, so that kept ones never crowd it out.
      order by s.kept is not null, m.created_at
      limit 200
    ) f
  );
end;
$$;

-- The same for one account, only looked at: what a run that deletes would find now. It is STABLE and in SQL, so
-- PostgreSQL lets its query change nothing: no state, no log line, no lock.
create function public.sweep_report(p_owner uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
set row_security = off
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'publication_id', f.id, 'destination_path', f.destination_path, 'state', f.state,
    'present', f.present, 'kept', f.kept
  ) order by f.kept is not null, f.created_at), '[]'::jsonb)
  from (
    select m.id, m.destination_path, e.state, m.created_at, s.present, s.kept
    from public.published_media m
    -- What it would be once the run had ended it.
    cross join lateral (
      select case
        when m.state = 'pending' and (clock_timestamp() < m.expires_at) is not true then 'abandoned'
        when m.state = 'live' and not exists (
          select 1 from public.athlete_profiles p
          where p.owner_user_id = p_owner and p.is_published and p.hero_photo_path = m.destination_path
        ) then 'retired'
        else m.state
      end as state
    ) e
    cross join lateral (
      select private.media_present(m.destination_path) as present,
        private.media_kept_because(case when e.state = m.state then m else jsonb_populate_record(
          m, jsonb_build_object('state', e.state, 'ended_at', clock_timestamp())) end) as kept
    ) s
    where m.owner_user_id = p_owner and e.state in ('retired', 'abandoned') and m.destination_path is not null
      and (s.present or coalesce(private.media_settled_at(m) <= clock_timestamp(), false))
    order by s.kept is not null, m.created_at
    limit 200
  ) f
$$;

-- After a deletion, whatever its answer was: looks for itself. 'present' is still there, 'absent' is gone but a late
-- copy may yet arrive, 'purged' is gone for good, 'in-use' has not ended. Asking again changes nothing.
-- 'off': cleanup is switched off, so nothing is written down and nothing is closed.
create function public.sweep_mark(p_publication_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_record public.published_media;
  v_settled timestamptz;
begin
  select m.owner_user_id into v_owner from public.published_media m where m.id = p_publication_id;
  if not found then
    raise exception 'no such record' using errcode = 'P0002';
  end if;
  perform private.lock_owner(v_owner);
  select * into v_record from public.published_media m where m.id = p_publication_id;
  if v_record.state = 'purged' then
    return 'purged';
  end if;
  if (v_record.state in ('retired', 'abandoned') and v_record.destination_path is not null) is not true then
    return 'in-use';
  end if;
  if (select c.enabled from private.media_cleanup c where c.id) is not true then
    return 'off';
  end if;
  -- The time first, then the look: it must be absent AFTER nothing can arrive any more.
  v_settled := private.media_settled_at(v_record);
  if (v_settled <= clock_timestamp()) is not true then
    v_settled := null;
  end if;
  if private.media_present(v_record.destination_path) then
    return 'present';
  end if;
  if v_settled is null then
    if private.last_cleanup(v_record.id) is distinct from 'absent' then
      perform private.log_cleanup(v_record.id, 'absent');
    end if;
    return 'absent';
  end if;
  update public.published_media m set state = 'purged', purge_after = v_settled where m.id = v_record.id;
  perform private.log_cleanup(v_record.id, 'purged');
  return 'purged';
end;
$$;

-- ── What the publisher's role may do ──────────────────────────────────────────

-- In what the role that asks differs from what the publisher needs, in words, or an empty list. The program
-- asks at every start and does not run unless it is empty. SECURITY INVOKER on purpose: it is about the caller, reads
-- the catalog only, and can show nobody more than they could read there.
--
-- THE BOUNDARY. Whoever holds the publisher's key must not publish on their own, change a page, read an athlete's data, reach
-- a photo outside the three operations below, or pass any of that to another role. So: whatever names this role in a grant, on
-- any kind of object, must be in the list; so must what everyone may do in the schemas it can use. It may be a member of nothing,
-- own nothing and hand nothing on. And no policy may be in the way of what it needs.
--
-- LEFT OUT, because it does not cross that boundary or is somebody else's to keep: what PostgreSQL itself lets everyone do
-- (pg_catalog, information_schema) and rights on settings given to everyone; functions of triggers, which the Data API cannot call; Storage's own functions in its schema; what the
-- expected functions do inside; superusers. services/publisher/README.md says what that assumes.
create function public.publisher_access_problems()
returns text[]
language sql
volatile
set search_path = ''
as $$
  with me as (select r.* from pg_catalog.pg_roles r where r.rolname = current_user),
  -- Exactly this, no more and no less.
  needed (what) as (
    values
      ('EXECUTE:public.commit_publication(uuid,uuid)'),
      ('EXECUTE:public.publication_status(uuid,uuid,integer,uuid,integer,text)'),
      ('EXECUTE:public.publisher_access_problems()'),
      ('EXECUTE:public.publisher_may_delete(text)'),
      ('EXECUTE:public.publisher_may_insert(text)'),
      ('EXECUTE:public.sweep_list(uuid)'),
      ('EXECUTE:public.sweep_mark(uuid)'),
      ('EXECUTE:public.sweep_owners(uuid,integer)'),
      ('EXECUTE:public.sweep_report(uuid)'),
      ('USAGE:schema public'),
      ('USAGE:schema storage'),
      ('SELECT:storage.objects'),
      ('INSERT:storage.objects'),
      ('DELETE:storage.objects'),
      ('row-level security on storage.objects'),
      -- Word for word, as PostgreSQL gives them back: another condition could let everything through.
      ($p$policy INSERT with check ((bucket_id = 'athlete-media-published'::text) AND ( SELECT public.publisher_may_insert(objects.name) AS publisher_may_insert))$p$),
      ($p$policy SELECT using ((bucket_id = 'athlete-media-published'::text) AND ( SELECT public.publisher_may_delete(objects.name) AS publisher_may_delete))$p$),
      ($p$policy DELETE using ((bucket_id = 'athlete-media-published'::text) AND ( SELECT public.publisher_may_delete(objects.name) AS publisher_may_delete))$p$)
  ),
  schemas as (
    select n.oid, n.nspname::text as name, pg_catalog.has_schema_privilege(n.oid, 'usage') as usable, n.nspacl, n.nspowner
    from pg_catalog.pg_namespace n
    where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
  ),
  relations as (
    select c.oid, n.name || '.' || c.relname::text as name, n.usable,
      coalesce(c.relacl, pg_catalog.acldefault(case c.relkind when 'S' then 's' else 'r' end::"char", c.relowner)) as acl
    from pg_catalog.pg_class c join schemas n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
  ),
  -- `hand_on`: it may grant this to others. `by everyone` is never expected: nobody but this role may do these things.
  has (what, hand_on) as (
    select g.privilege_type || ':' || n.name || '.' || p.proname::text || '('
      || replace(pg_catalog.oidvectortypes(p.proargtypes), ', ', ',') || ')' || case g.grantee when 0 then ' by everyone' else '' end, g.is_grantable
    from pg_catalog.pg_proc p
    join schemas n on n.oid = p.pronamespace
    cross join me
    cross join lateral pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) g
    where g.grantee = me.oid
      or g.grantee = 0 and n.usable
        -- In that schema only one that runs with the rights of somebody else than Storage.
        and (n.name <> 'storage' or p.prosecdef and pg_catalog.pg_get_userbyid(p.proowner) <> 'supabase_storage_admin')
        and p.prorettype not in ('trigger'::pg_catalog.regtype, 'event_trigger'::pg_catalog.regtype)
    union all
    select g.privilege_type || ':' || r.name || case g.grantee when 0 then ' by everyone' else '' end, g.is_grantable
    from relations r cross join me cross join lateral pg_catalog.aclexplode(r.acl) g
    where g.grantee = me.oid or g.grantee = 0 and r.usable
    union all
    select g.privilege_type || ':' || r.name || '.' || a.attname::text || case g.grantee when 0 then ' by everyone' else '' end, g.is_grantable
    from relations r cross join me
    join pg_catalog.pg_attribute a on a.attrelid = r.oid and not a.attisdropped
    cross join lateral pg_catalog.aclexplode(a.attacl) g
    where g.grantee = me.oid or g.grantee = 0 and r.usable
    union all
    select g.privilege_type || ':schema ' || n.name, g.is_grantable
    from schemas n cross join me
    cross join lateral pg_catalog.aclexplode(coalesce(n.nspacl, pg_catalog.acldefault('n', n.nspowner))) g
    where g.grantee = me.oid or g.grantee = 0
    union all
    -- Every other kind of object, and the system's own: PostgreSQL keeps a list of all that names a role in a grant.
    select 'a right on ' || coalesce(pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid), 'an unknown object'), false
    from pg_catalog.pg_shdepend d join me on me.oid = d.refobjid
    where d.refclassid = 'pg_catalog.pg_authid'::pg_catalog.regclass and d.deptype = 'a'
      -- Those above say more about these.
      and not (d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass and d.objid in (select r.oid from relations r))
      and not (d.classid = 'pg_catalog.pg_namespace'::pg_catalog.regclass and d.objid in (select n.oid from schemas n))
      and not (d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass and d.objid in (
        select p.oid from pg_catalog.pg_proc p join schemas n on n.oid = p.pronamespace))
    union all
    select 'CREATE:this database', false where pg_catalog.has_database_privilege(pg_catalog.current_database(), 'create')
    union all
    select 'the role is ' || x.what, false
    from me cross join lateral (values
      ('a superuser', me.rolsuper), ('exempt from row-level security', me.rolbypassrls), ('allowed to make roles', me.rolcreaterole),
      ('allowed to make databases', me.rolcreatedb), ('allowed to replicate', me.rolreplication), ('a login', me.rolcanlogin)
    ) as x (what, so)
    where x.so
    union all
    select 'the role belongs to ' || pg_catalog.pg_get_userbyid(m.roleid)::text, false
    from pg_catalog.pg_auth_members m join me on me.oid = m.member
    union all
    -- The API's own login may become it. The owner of the tables may hand it out: PostgreSQL gives that to whoever made it.
    select pg_catalog.pg_get_userbyid(m.member)::text || ' can become the role' || case when m.admin_option then ' and hand it out' else '' end, false
    from pg_catalog.pg_auth_members m join me on me.oid = m.roleid
    where not (pg_catalog.pg_get_userbyid(m.member) = 'authenticator' and not m.admin_option)
      and m.member <> (select c.relowner from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'athlete_profiles')
    union all
    select distinct 'the role owns ' || d.classid::pg_catalog.regclass::text, false
    from pg_catalog.pg_shdepend d join me on me.oid = d.refobjid
    where d.refclassid = 'pg_catalog.pg_authid'::pg_catalog.regclass and d.deptype = 'o'
    union all
    select 'later grants: ' || g.privilege_type, false
    from pg_catalog.pg_default_acl d cross join me cross join lateral pg_catalog.aclexplode(d.defaclacl) g
    where g.grantee = me.oid
    union all
    select 'row-level security on ' || r.name, false
    from relations r join pg_catalog.pg_class c on c.oid = r.oid
    where r.name = 'storage.objects' and c.relrowsecurity
    union all
    -- One that opens could open too much. A restrictive one that applies to it can take away what it needs.
    select case when p.polpermissive then 'policy ' else 'restrictive policy ' end || case p.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT' when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end
      || coalesce(' using ' || pg_catalog.pg_get_expr(p.polqual, p.polrelid), '')
      || coalesce(' with check ' || pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), ''), false
    from pg_catalog.pg_policy p join relations r on r.oid = p.polrelid cross join me
    where r.name = 'storage.objects' and p.polroles && array[0::oid, me.oid]
  )
  select coalesce(array_agg(f.what order by f.what collate "C"), '{}')
  from (
    select 'not expected: ' || h.what as what from has h
    where h.what not in (select n.what from needed n)
      -- A restrictive policy that only closes one other bucket takes nothing away here (docs/proposals/h1-d/m1b-r.sql is one).
      and (h.what ~ $p$^restrictive policy [A-Z]+( using \(bucket_id <> '[a-z-]+'::text\))?( with check \(bucket_id <> '[a-z-]+'::text\))?\Z$p$
        and h.what !~ 'athlete-media-published') is not true
    union
    select 'not expected: it may hand on ' || h.what from has h where h.hand_on
    union
    select 'missing: ' || n.what from needed n where n.what not in (select h.what from has h)
  ) f
$$;

-- ── Who may call what ─────────────────────────────────────────────────────────

-- As in 08, with seven more names that nobody may run. The rest is unchanged.
create or replace function private.unexpected_callers()
returns text[]
language sql
stable
set search_path = ''
as $$
  with contract (name, caller) as (
    values
      ('commit_publication', null),
      ('publication_status', null),
      ('publisher_may_insert', null),
      ('publisher_may_delete', null),
      ('sweep_owners', null),
      ('sweep_list', null),
      ('sweep_mark', null),
      ('sweep_report', null),
      ('publisher_access_problems', null),
      ('begin_publication', 'authenticated'),
      ('own_deletion_is_open', 'authenticated'),
      ('create_profile_draft', 'authenticated'),
      ('save_profile_draft', 'authenticated'),
      ('initialize_adult_participation', 'authenticated'),
      ('record_acceptance_bundle', 'authenticated')
  ),
  functions as (
    select n.nspname::text || '.' || p.proname::text || '('
        || replace(pg_catalog.oidvectortypes(p.proargtypes), ', ', ',') || ')' as name,
      p.proowner, p.proacl, c.caller
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    left join contract c on n.nspname = 'public' and c.name = p.proname
    where n.nspname = 'private' or c.name is not null
  ),
  found as (
    select coalesce(r.rolname::text, 'PUBLIC') || ':EXECUTE:' || f.name as caller
    from functions f
    -- No list of grants means PostgreSQL's default, which lets everyone run it.
    cross join lateral pg_catalog.aclexplode(
      coalesce(f.proacl, pg_catalog.acldefault('f', f.proowner))
    ) g
    left join pg_catalog.pg_roles r on r.oid = g.grantee
    where g.grantee <> f.proowner
      and (r.rolname = f.caller) is not true
    union
    select pg_catalog.pg_get_userbyid(f.proowner)::text || ':owner:' || f.name
    from functions f
    where f.proowner <> (
      select c.relowner from pg_catalog.pg_class c where c.oid = 'public.athlete_profiles'::regclass
    )
  )
  select coalesce(array_agg(f.caller order by f.caller collate "C"), '{}') from found f
$$;

revoke all on function
  private.guard_media_end(),
  private.guard_cleanup_log(),
  private.set_media_cleanup(boolean, interval, interval, interval, interval),
  private.media_present(text),
  private.media_settled_at(public.published_media),
  private.media_kind(uuid),
  private.media_keep(uuid),
  private.media_kept_because(public.published_media),
  private.log_cleanup(uuid, text),
  private.last_cleanup(uuid),
  private.unexpected_callers(),
  public.publisher_may_insert(text),
  public.publisher_may_delete(text),
  public.sweep_owners(uuid, integer),
  public.sweep_list(uuid),
  public.sweep_mark(uuid),
  public.sweep_report(uuid),
  public.publisher_access_problems()
from public, anon, authenticated, service_role;

comment on function public.publisher_may_insert(text) is
  'For Storage''s policy on the published bucket. For the trusted publisher only, whose role does not exist yet.';
comment on function public.publisher_may_delete(text) is
  'For Storage''s policy on the published bucket. False for everything until founders have decided how long photos are kept.';

do $$ begin perform private.require_no_unexpected_access(); end; $$;
-- Stops here if row-level security could hide a published photo from the owner of these functions.
do $$ begin perform private.media_present(''); end; $$;
