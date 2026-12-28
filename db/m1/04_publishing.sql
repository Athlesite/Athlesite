-- M1, slice 4: the database half of trusted publishing.
--
-- NOT A MIGRATION, and UNACCEPTED pending an independent security review. Nothing reads
-- db/m1/ except the tests. Needs the 11 base migrations and 01 to 03 first. See
-- db/m1/README.md and docs/proposals/m1-publishing-amendments.md.
--
-- Publishing has two steps, and an athlete can take only the first:
--   1. begin_publication, as the athlete: records exactly which draft, page and photo
--      were reviewed, and names the one place the photo copy may go.
--   2. A trusted publisher checks the photo's bytes and copies them there.
--   3. commit_publication, as the publisher: makes that snapshot public, or changes nothing.
--
-- THIS DOES NOT COMPLETE PUBLISHING. There is no publisher role, so nobody can call
-- commit_publication. There is no bucket, Storage policy, publisher program or cleanup.
-- The switch is off. SQL cannot check that a photo's bytes are the reviewed ones: that
-- rests on the publisher.
--
-- What holds after this file:
--   * Only commit_publication sets published_at, and no client role can call it, service_role
--     included.
--   * Nobody but the owner of these tables (the SQL editor) can write a live page, a record of
--     publishing, an invitation or an eligibility record directly, and nobody but the callers
--     listed in private.unexpected_callers() can run a function that does. If anyone still
--     can, whether by a grant to PUBLIC, to one column or through another role, this file does
--     not apply and publishing cannot be switched on.
--   * A commit that fails for any reason changes nothing.
--   * Turning the switch off waits for commits in progress and ends every earlier attempt.
--   * The public read, and unpublish_own_profile(), are unchanged.
--
-- Lock order: switch, owner lock, invite, participation, draft, live row, published_media.

-- ── Only for a project with nothing to carry over ─────────────────────────────

-- Anything found here stops the whole file. It moves, changes and deletes nothing: what to do
-- with it needs a cutover plan the founders have approved, and then a reviewed change to this
-- check. The details name what was found:
--   athlete_profiles:not-empty   published_at would be empty on a page made before this file,
--     so a username that has already been public could be changed or freed for someone else.
--     An unpublished page may have been public before, so it counts too.
--   legacy-media:not-empty       photos in the old bucket.
--   media-buckets:already-exist  a bucket M1 has yet to create, or another like it.
--   migration-history:unexpected not exactly the 11 migrations these files were tested on, or
--     no history to read.
-- The lock keeps a profile from appearing before the end of the transaction. Nothing here can
-- lock Storage: an upload at this very moment is not seen.
do $$
declare
  v_history text[];
  v_found text;
begin
  lock table public.athlete_profiles in access exclusive mode;
  -- If row-level security would hide a row from this role, fail instead of counting none.
  perform set_config('row_security', 'off', true);
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    select array_agg(m.version::text order by m.version::text collate "C") into v_history
    from supabase_migrations.schema_migrations m;
  end if;
  v_found := case
    when exists (select 1 from public.athlete_profiles) then 'athlete_profiles:not-empty'
    when exists (select 1 from storage.objects o where o.bucket_id = 'athlete-media')
      then 'legacy-media:not-empty'
    when exists (select 1 from storage.buckets b where b.id like 'athlete-media-%')
      then 'media-buckets:already-exist'
    when v_history is distinct from array[
      '20260825000001', '20260825000002', '20260911000001', '20260928000001', '20260928000002',
      '20260928000003', '20260929000001', '20261008000001', '20261008000002', '20261008000003',
      '20261012000001'
    ] then 'migration-history:unexpected'
  end;
  if v_found is not null then
    raise exception 'publishing cannot be added to this project without an approved cutover plan'
      using errcode = '55000', detail = v_found;
  end if;
  perform set_config('row_security', 'on', true);
end;
$$;

-- ── The live page ─────────────────────────────────────────────────────────────

-- Nullable where a page that was never published has nothing to say: create_profile_draft
-- inserts only the owner and username.
alter table public.athlete_profiles
  add column revision integer not null default 1 check (revision >= 1),
  -- When the page last went live through commit_publication. Unpublishing leaves it.
  add column published_at timestamptz,
  add column design_settings jsonb check (octet_length(design_settings::text) < 4096),
  add column design_settings_version integer check (design_settings_version >= 1),
  -- The private photo the public copy was made from. hero_photo_path names the copy.
  add column hero_source_path text check (char_length(hero_source_path) <= 500),
  add column hero_source_sha256 text
    check (hero_source_sha256 collate "C" ~ '^[0-9a-f]{64}$'),
  add constraint athlete_profiles_design_pair
    check ((design_settings is null) = (design_settings_version is null)),
  add constraint athlete_profiles_hero_source_pair
    check ((hero_source_path is null) = (hero_source_sha256 is null));

-- The sizes of the draft table, which these columns are copied from or sit beside.
alter table public.athlete_profiles
  add constraint athlete_profiles_sizes check (
    char_length(slug) <= 30
    and char_length(first_name) <= 500
    and char_length(last_name) <= 500
    and char_length(sport) <= 500
    and char_length("position") <= 500
    and char_length(class_year) <= 500
    and char_length(school_or_team) <= 500
    and char_length(city) <= 500
    and char_length(state) <= 500
    and char_length(bio) <= 5000
    and char_length(hero_photo_path) <= 500
    and char_length(profile_photo_path) <= 500
    and octet_length(highlight_links::text) <= 16384
    and char_length(recruiting_contact) <= 500
    and char_length(recruiting_notes) <= 500
    and char_length(social_instagram) <= 500
    and char_length(social_twitter) <= 500
    and char_length(social_tiktok) <= 500
    and char_length(social_hudl) <= 500
    and char_length(social_youtube) <= 500
    and char_length(social_website) <= 500
    and char_length(nil_contact) <= 500
    and char_length(nil_interests) <= 500
  );

-- Every change to the page counts, whoever makes it, so a snapshot reviewed before an
-- unpublish cannot be committed after it. A page deleted and made again gets a new id.
create function private.count_profile_revision()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.id := gen_random_uuid();
    new.revision := 1;
  else
    new.revision := old.revision + 1;
  end if;
  return new;
end;
$$;

create trigger count_profile_revision
  before insert or update on public.athlete_profiles
  for each row execute function private.count_profile_revision();

-- ── A username that has been public ───────────────────────────────────────────

-- The username each account was first published with. The live row cannot remember it: an athlete
-- may delete that row and make it again, and would then have a free choice of username, while
-- somebody else could take the old one and receive its visitors.
--
-- FOUNDER POLICY (docs/ai/DECISIONS.md): the first publication locks the username for as long as the
-- account exists. Not decided yet: a founder's correction, and what deleting an account does with it.
-- So nothing lets one go: no function corrects one, and none frees it. Each would be a reviewed
-- change of its own. No foreign key, so removing an account leaves the row.
create table private.published_usernames (
  owner_user_id uuid primary key,
  slug text not null unique check (char_length(slug) <= 30),
  first_published_at timestamptz not null default clock_timestamp()
);
alter table private.published_usernames enable row level security;
revoke all on table private.published_usernames from public, anon, authenticated, service_role;

create function private.guard_username_reservation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'a username that has been public stays with its account'
    using errcode = '55000', detail = 'slug:locked';
end;
$$;

create trigger guard_username_reservation
  before update or delete on private.published_usernames
  for each row execute function private.guard_username_reservation();
create trigger guard_username_reservation_truncate
  before truncate on private.published_usernames
  for each statement execute function private.guard_username_reservation();

-- Refuses a username that belongs to another account, or that is not this account's own locked one.
create function private.require_free_username(p_owner uuid, p_slug text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from private.published_usernames u
    where u.owner_user_id = p_owner and u.slug is distinct from p_slug
  ) then
    raise exception 'invalid draft field' using errcode = '23514', detail = 'slug:locked';
  end if;
  if exists (
    select 1 from private.published_usernames u
    where u.slug = p_slug and u.owner_user_id is distinct from p_owner
  ) then
    raise exception 'that username is taken' using errcode = '23505';
  end if;
end;
$$;

-- For every live row, whoever writes it: locks its username when it becomes public, and refuses one
-- that is not free. AFTER the row is written, on purpose. By then the unique index on the live
-- rows has made this wait for anybody publishing the same username, so their lock is seen here even
-- if they have deleted their page again.
--
-- That holds only at READ COMMITTED, as in private.lock_owner. A transaction that keeps an older view
-- of the database could not see such a lock, and by then no live row is left to stop it. So it may
-- not add a live row or change whose it is or its username. All else it may do, unpublishing too: a
-- row it can still change has held its username all along.
create function private.guard_published_username()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (tg_op = 'INSERT' or (new.owner_user_id, new.slug) is distinct from (old.owner_user_id, old.slug))
     and current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'read committed isolation required' using errcode = '25000';
  end if;
  if new.is_published or new.published_at is not null then
    insert into private.published_usernames (owner_user_id, slug)
    values (new.owner_user_id, new.slug)
    on conflict (owner_user_id) do nothing;
  end if;
  perform private.require_free_username(new.owner_user_id, new.slug);
  return null;
end;
$$;

create trigger guard_published_username
  after insert or update of slug, owner_user_id, published_at, is_published on public.athlete_profiles
  for each row execute function private.guard_published_username();

-- Also when session_replication_role is 'replica', which skips ordinary triggers.
alter table private.published_usernames enable always trigger guard_username_reservation;
alter table private.published_usernames enable always trigger guard_username_reservation_truncate;
alter table public.athlete_profiles enable always trigger guard_published_username;

-- ── Direct writes ─────────────────────────────────────────────────────────────

-- service_role skips row-level security, so with these it could publish without the switch,
-- eligibility or a record, or make someone eligible. Nothing uses them. The writers that are
-- needed are not affected, because all of them act as the tables' owner: the functions here and
-- in the participation migrations, a founder in the SQL editor, and the foreign keys that
-- remove an account's rows with its Auth user.
revoke insert, update, delete, truncate, references, trigger
on table public.athlete_profiles, public.athlete_participation, public.participation_events
from public, anon, service_role;
revoke insert, update, truncate, references, trigger
on table public.athlete_profiles from authenticated;
revoke insert, update, delete, truncate, references, trigger
on table public.athlete_participation, public.participation_events from authenticated;


-- ── The switch and the record of each attempt ─────────────────────────────────

create table public.publishing_switch (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  -- Goes up at every switch-off. An attempt begun under an older number cannot commit.
  generation bigint not null default 1
);
insert into public.publishing_switch default values;

-- One row per begin. No foreign keys: cleanup must still find photo copies after the page
-- or the account is gone.
create table public.published_media (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null,

  -- The photo, or all three null for a page without one.
  source_path text check (char_length(source_path) <= 500),
  sha256 text check (sha256 collate "C" ~ '^[0-9a-f]{64}$'),
  destination_path text unique,

  -- What the athlete reviewed: the SOURCE revisions, as they were at begin.
  draft_id uuid not null,
  draft_revision integer not null,
  live_id uuid not null,
  live_revision_at_begin integer not null,
  -- What the commit PRODUCED: the live row's own revision afterwards. Null until then.
  live_revision_committed integer,

  generation bigint not null,
  state text not null default 'pending'
    check (state in ('pending', 'live', 'retired', 'abandoned', 'purged')),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  -- When a late upload can no longer arrive. NULL MEANS UNKNOWN, so never purge: the bound
  -- must come from hosted gates H3 and H4 and nothing here may guess it.
  purge_after timestamptz,

  check (num_nulls(source_path, sha256, destination_path) in (0, 3)),
  check (
    case state
      when 'pending' then live_revision_committed is null
      when 'abandoned' then live_revision_committed is null
      when 'purged' then true
      else live_revision_committed is not null
    end
  )
);

create unique index published_media_one_pending
  on public.published_media (owner_user_id) where state = 'pending';
create unique index published_media_one_live
  on public.published_media (owner_user_id) where state = 'live';
create index published_media_owner_created
  on public.published_media (owner_user_id, created_at);

-- An attempt must still be valid when its transaction commits. commit_publication checks before
-- it returns; this runs at COMMIT itself, so a caller that kept the transaction open publishes
-- nothing. It reads only the row it was fired for, because at COMMIT it runs as the caller.
--
-- WHAT IT CANNOT DO. PostgreSQL has no hook after this one that can still refuse. The moments
-- between this check and the page being visible (writing the commit to disk, and any wait for a
-- standby) are not covered. And a caller can ask for the check early, with SET CONSTRAINTS ...
-- IMMEDIATE, then wait. So this is NOT a guarantee that an attempt is valid at commit. It is the
-- latest check the database can make, and the rest depends on how the publisher behaves. Both
-- founders accepted this on 2026-12-22: "The attempt must be unexpired at the final check, made with
-- clock_timestamp() after every lock is held. The commit may land slightly later." The publisher's
-- half is in the specification, section 7. The publisher that must keep it does not exist.
create function private.require_unexpired_publication()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (clock_timestamp() < new.expires_at) is not true then
    raise exception 'this attempt can no longer be published'
      using errcode = 'PT409', detail = 'expired';
  end if;
  return null;
end;
$$;

create constraint trigger require_unexpired_publication
  after update on public.published_media
  deferrable initially deferred
  for each row
  when (old.state = 'pending' and new.state = 'live')
  execute function private.require_unexpired_publication();

alter table public.publishing_switch enable row level security;
alter table public.published_media enable row level security;
revoke all on table public.publishing_switch, public.published_media
from public, anon, authenticated, service_role;

-- ── Who can write around it ───────────────────────────────────────────────────

-- Everyone who can write these tables, or any table in the schema private, directly and should not,
-- as 'role:privilege:table'.
-- Empty is right. It reads what is granted, to anyone, on a table or one column. A right that a
-- role has through PUBLIC or another role is found at its source. An athlete deleting their own
-- draft and live page is the only grant allowed.
--
-- It also names every role, of whatever kind, that no grant on a table shows:
--   role:member:pg_write_all_data   it may write everything;
--   role:owner:table                it is, or can become, the owner;
--   role:member:authenticated       it can act as an athlete, and so use the grants athletes
--     have, here and on the functions below. If it skips row-level security, on any athlete's
--     rows. Two platform logins may:
--       authenticator, which the API uses to act for whoever signed in;
--       supabase_storage_admin, which Storage uses for the same, and only by being a member of
--         authenticator itself. Any second way, or the right to hand that membership on, names it.
-- A role counts as a member even if it would first have to SET ROLE.
--
-- Athletes may delete, and those two may act as one, only because row-level security keeps each to
-- their own rows. So whatever would undo that is named as well:
--   role:attribute:bypassrls        anon, authenticated or one of those two skips it. It is a role's
--     own and never inherited, so authenticator being a member of service_role is no reason;
--   cli_login_...:role:present      a login the Supabase CLI has made for itself, normally
--     cli_login_postgres. Never allowed, whatever it belongs to or may do at this moment: its
--     purpose is to become the owner;
--   PUBLIC:row-security-off:table   it is off on a table athletes delete from;
--   role:member:other               anon or authenticated can act as any other role at all, and
--     then every athlete or visitor can.
-- supabase_storage_admin is here by its exact name because a founder saw that membership on Supabase
-- (review of PR #54). Which others a hosted project has is NOT known here and nothing assumes it. If
-- this names another of the platform's own, installing is refused, and founders decide with the name.
-- docs/proposals/m1-hosted-role-check.sql asks a project beforehand, without changing it.
--
-- Not covered: superusers, and a function or view added later that writes with its owner's
-- rights. This file adds no such view.
create function private.unexpected_writers()
returns text[]
language sql
stable
set search_path = ''
as $$
  with tables as (
    select c.oid, c.relowner, c.relacl,
      case when n.nspname = 'private' then 'private.' else '' end || c.relname::text as name
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    -- Every table in the schema private, also one that a later file adds.
    where n.nspname = 'private' and c.relkind in ('r', 'p') or c.oid in (
      'public.athlete_profiles'::regclass, 'public.athlete_profile_drafts'::regclass,
      'public.athlete_participation'::regclass, 'public.participation_events'::regclass,
      'public.pilot_invites'::regclass, 'public.account_deletions'::regclass,
      'public.publishing_switch'::regclass, 'public.published_media'::regclass
    )
  ),
  granted as (
    select t.name, t.relowner, g.grantee, g.privilege_type
    from tables t cross join lateral pg_catalog.aclexplode(t.relacl) g
    union
    select t.name, t.relowner, g.grantee, g.privilege_type
    from tables t
    join pg_catalog.pg_attribute a on a.attrelid = t.oid and not a.attisdropped
    cross join lateral pg_catalog.aclexplode(a.attacl) g
  ),
  found as (
    select coalesce(r.rolname::text, 'PUBLIC') || ':' || g.privilege_type || ':' || g.name as writer
    from granted g
    left join pg_catalog.pg_roles r on r.oid = g.grantee
    where g.grantee <> g.relowner
      and g.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')
      and (
        r.rolname = 'authenticated' and g.privilege_type = 'DELETE'
        and g.name in ('athlete_profiles', 'athlete_profile_drafts')
      ) is not true
    union
    select r.rolname::text || ':member:pg_write_all_data'
    from pg_catalog.pg_roles r
    where not r.rolsuper
      and r.rolname <> 'pg_write_all_data'
      and r.oid not in (select t.relowner from tables t)
      and pg_catalog.pg_has_role(r.oid, 'pg_write_all_data', 'member')
    union
    select r.rolname::text || ':owner:' || t.name
    from pg_catalog.pg_roles r cross join tables t
    where pg_catalog.pg_has_role(r.oid, t.relowner, 'member')
      -- True for a superuser as well, which only a client role must never be.
      and (r.rolname in ('anon', 'authenticated', 'service_role', 'authenticator')
        or not r.rolsuper and r.oid <> t.relowner)
    union
    select r.rolname::text || ':member:authenticated'
    from pg_catalog.pg_roles r
    where not r.rolsuper
      and r.rolname not in ('authenticated', 'authenticator')
      and r.oid not in (select t.relowner from tables t)
      and pg_catalog.pg_has_role(r.oid, 'authenticated', 'member')
      -- Storage's login, unless one of its own memberships leads there in any but the allowed way.
      and (r.rolname <> 'supabase_storage_admin' or exists (
        select 1
        from pg_catalog.pg_auth_members m
        join pg_catalog.pg_roles o on o.oid = m.roleid
        where m.member = r.oid
          and pg_catalog.pg_has_role(o.oid, 'authenticated', 'member')
          and (o.rolname <> 'authenticator' or m.admin_option)
      ))
    union
    select r.rolname::text || ':attribute:bypassrls'
    from pg_catalog.pg_roles r
    where r.rolbypassrls
      and r.rolname in ('anon', 'authenticated', 'authenticator', 'supabase_storage_admin')
    union
    select r.rolname::text || ':role:present'
    from pg_catalog.pg_roles r
    where r.rolname ~ '^cli_login_'
    union
    select 'PUBLIC:row-security-off:' || c.relname::text
    from pg_catalog.pg_class c
    where c.oid in ('public.athlete_profiles'::regclass, 'public.athlete_profile_drafts'::regclass)
      and not c.relrowsecurity
    union
    select r.rolname::text || ':member:' || o.rolname::text
    from pg_catalog.pg_auth_members m
    join pg_catalog.pg_roles r on r.oid = m.member
    join pg_catalog.pg_roles o on o.oid = m.roleid
    where r.rolname in ('anon', 'authenticated')
  )
  select coalesce(array_agg(f.writer order by f.writer collate "C"), '{}') from found f
$$;

-- Everyone who can run a function that publishes, or decides who may, and should not, as
-- 'role:EXECUTE:function'. Empty is right. THE LIST BELOW IS THE APPROVED CONTRACT:
--   * commit_publication: nobody. The publisher's role does not exist. Adding it here is part
--     of approving it.
--   * the others named: a signed-in athlete, for themself.
--   * everything in the schema private: nobody.
-- By name, so that a second function with the same name counts too. A function that belongs to
-- anyone but the owner of the live page is named as 'role:owner:function': it runs with that
-- role's powers. Who can act as `authenticated` or as the owner is found above.
--
-- Not listed: functions that only read, and unpublish_own_profile, which can only take down the
-- caller's own page.
create function private.unexpected_callers()
returns text[]
language sql
stable
set search_path = ''
as $$
  with contract (name, caller) as (
    values
      ('commit_publication', null),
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

create function private.require_no_unexpected_access()
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_found text[] := private.unexpected_writers() || private.unexpected_callers();
begin
  if cardinality(v_found) > 0 then
    raise exception 'someone can publish, or write around publishing, who should not'
      using errcode = '55000', detail = array_to_string(v_found, ', ');
  end if;
end;
$$;

-- ── Founder only ──────────────────────────────────────────────────────────────

-- In the SQL editor. Turning it off waits for commits that already hold the switch, then
-- ends every pending attempt by raising the generation. Off twice is harmless. Turning it on is
-- refused (55000, the detail names them) while anyone unexpected can write around it or run its
-- functions. A grant made afterwards is not noticed until it is next turned on.
create function private.set_publishing(p_enabled boolean)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_switch public.publishing_switch;
begin
  if p_enabled is null then
    raise exception 'true or false required' using errcode = '22004';
  end if;
  if p_enabled then
    perform private.require_no_unexpected_access();
  end if;
  update public.publishing_switch s
  set enabled = p_enabled,
      generation = s.generation + case when p_enabled then 0 else 1 end
  where s.id
  returning * into v_switch;
  if not found then
    raise exception 'the publishing switch is missing' using errcode = 'P0002';
  end if;
  return jsonb_build_object('enabled', v_switch.enabled, 'generation', v_switch.generation);
end;
$$;

-- ── Removing an account ───────────────────────────────────────────────────────

-- Whether private.open_account_deletion has been run for the caller, and is still in force.
-- scripts/delete-athlete-account.mjs signs in as the athlete and deletes nothing until this is
-- true: from then on no draft can be saved and nothing published. It takes no argument, so it
-- answers only about the caller. participation_status() cannot serve: it says the same
-- ('revoked') for a revoked invitation. Takes no lock.
create function public.own_deletion_is_open()
returns boolean
language sql
security definer
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.account_deletions d
    where d.owner_user_id = (select auth.uid()) and d.closed_at is null
  )
$$;

-- ── Shared by begin and commit ────────────────────────────────────────────────

-- PROVISIONAL. How long an attempt stays valid. The real value needs the publisher's
-- maximum run time from hosted gate H3; no local test can establish it.
create function private.publication_lifetime()
returns interval
language sql
immutable
set search_path = ''
as $$ select interval '15 minutes' $$;

-- Whether a text has at least one character that can be seen. Listed is what does not count: control
-- characters; spaces of every kind, so all that JavaScript's trim() removes, as the app does; and what
-- Unicode says to draw as nothing (Default_Ignorable_Code_Point and format characters), such as joiners,
-- marks of direction, fillers and tags; and U+2800 and U+1D159, which are blank. Such a character beside
-- one that is seen is fine: many names need them. Written out, because the classes of the collation
-- "C" know only ASCII. A character that a font does not have is not noticed.
create function private.has_visible_character(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_text collate "C" ~ ('[^'
    '\u0001-\u0020\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180f'
    '\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb'
    '\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d159\U0001d173-\U0001d17a\U000e0000-\U000e0fff'
    ']'), false)
$$;

-- Refuses a draft that may not become this live page. Both rows are locked by the caller.
create function private.require_publishable(
  p_draft public.athlete_profile_drafts,
  p_live public.athlete_profiles
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_problem text;
begin
  -- The whole draft again: fields saved earlier were not rechecked, and the rules may have
  -- grown. A draft column added later is an unknown field here, so it refuses.
  v_problem := private.draft_fields_violation(
    p_draft.owner_user_id,
    to_jsonb(p_draft) - array[
      'owner_user_id', 'draft_id', 'revision', 'design_settings_version', 'created_at', 'updated_at'
    ],
    true
  );
  if v_problem is null and not private.has_visible_character(p_draft.first_name) then
    v_problem := 'first_name:required';
  end if;
  if v_problem is not null then
    raise exception 'invalid draft field' using errcode = '23514', detail = v_problem;
  end if;
  -- A link that has been public must not change or be freed for someone else.
  perform private.require_free_username(p_draft.owner_user_id, p_draft.slug);

  -- The unique index decides. Asking first keeps two athletes who want each other's
  -- username from each waiting for the other.
  if exists (
    select 1 from public.athlete_profiles p
    where p.slug = p_draft.slug and p.id <> p_live.id
  ) then
    raise exception 'that username is taken' using errcode = '23505';
  end if;
end;
$$;

-- True when the public page leaves this section out: hidden, or missing from the athlete's
-- own order, which the page does not add back for film, story and details. Anything
-- unexpected counts as hidden.
create function private.section_is_hidden(p_design jsonb, p_section text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (
    jsonb_typeof(p_design -> 'hidden') = 'array'
    and not (p_design -> 'hidden') ? p_section
    and (
      jsonb_typeof(p_design -> 'order') = 'null'
      or (jsonb_typeof(p_design -> 'order') = 'array' and (p_design -> 'order') ? p_section)
    )
  ) is not true
$$;

-- ── Step 1: the athlete asks ──────────────────────────────────────────────────

-- Records what the caller reviewed. Publishes nothing. An earlier attempt is given up.
--
-- p_hero_sha256 is the SHA-256 of the photo bytes the athlete saw: 64 lower-case hex
-- digits, present exactly when the draft has a cover photo.
--
-- Errors: PT503 publishing is off, 42501 not eligible, PT409 the draft or page changed,
-- 23514 invalid field (the detail names it), 23505 username taken, PT429 too many attempts.
create function public.begin_publication(
  p_draft_id uuid,
  p_draft_revision integer,
  p_live_id uuid,
  p_live_revision integer,
  p_hero_sha256 text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_switch public.publishing_switch;
  v_draft public.athlete_profile_drafts;
  v_live public.athlete_profiles;
  v_record public.published_media;
  v_problem text;
  v_extension text;
  v_now timestamptz;
begin
  -- The switch comes before the owner lock everywhere, so this is not in DECLARE.
  select * into v_switch from public.publishing_switch s where s.id for share;
  if v_switch.enabled is not true then
    raise exception 'publishing is off' using errcode = 'PT503';
  end if;
  v_owner := private.require_eligible_owner();

  -- Found by owner, never by the ids the caller sent.
  select * into v_draft
  from public.athlete_profile_drafts d where d.owner_user_id = v_owner for update;
  if not found
     or v_draft.draft_id is distinct from p_draft_id
     or v_draft.revision is distinct from p_draft_revision then
    raise exception 'the draft has changed' using errcode = 'PT409', detail = 'draft';
  end if;
  select * into v_live
  from public.athlete_profiles p where p.owner_user_id = v_owner for update;
  if not found
     or v_live.id is distinct from p_live_id
     or v_live.revision is distinct from p_live_revision then
    raise exception 'the page has changed' using errcode = 'PT409', detail = 'live';
  end if;

  perform private.require_publishable(v_draft, v_live);

  if v_draft.hero_photo_path is null then
    v_problem := case when p_hero_sha256 is not null then 'hero_sha256:unexpected' end;
  else
    v_extension := substring(v_draft.hero_photo_path collate "C" from '\.(jpg|png|webp)$');
    v_problem := case
      when p_hero_sha256 is null then 'hero_sha256:missing'
      when (p_hero_sha256 collate "C" ~ '^[0-9a-f]{64}$') is not true then 'hero_sha256:malformed'
      when v_extension is null then 'hero_photo_path:unsupported-type'
    end;
  end if;
  if v_problem is not null then
    raise exception 'invalid draft field' using errcode = '23514', detail = v_problem;
  end if;

  v_now := clock_timestamp();
  if (
    select count(*) from public.published_media m
    where m.owner_user_id = v_owner and m.created_at > v_now - interval '1 hour'
  ) >= 20 then
    raise exception 'too many attempts' using errcode = 'PT429';
  end if;

  update public.published_media m set state = 'abandoned'
  where m.owner_user_id = v_owner and m.state = 'pending';

  insert into public.published_media (
    owner_user_id, source_path, sha256, destination_path,
    draft_id, draft_revision, live_id, live_revision_at_begin,
    generation, created_at, expires_at
  )
  values (
    v_owner, v_draft.hero_photo_path, p_hero_sha256,
    -- Random, so it is never reused. Null without a photo.
    v_owner::text || '/hero/' || replace(gen_random_uuid()::text, '-', '') || '.' || v_extension,
    v_draft.draft_id, v_draft.revision, v_live.id, v_live.revision,
    v_switch.generation, v_now, v_now + private.publication_lifetime()
  )
  returning * into v_record;

  return jsonb_build_object(
    'publication_id', v_record.id,
    'source_path', v_record.source_path,
    'sha256', v_record.sha256,
    'destination_path', v_record.destination_path,
    'expires_at', v_record.expires_at
  );
end;
$$;

-- ── Step 3: the publisher finishes ────────────────────────────────────────────

-- Publishes exactly the snapshot recorded at begin, or changes nothing.
--
-- NOBODY MAY CALL THIS YET. Its one executor will be the publisher role, whose credential
-- (gate H0-15) is unresolved. That role and its grant are a later, separately approved
-- step. Never grant it to authenticated, anon or service_role.
--
-- p_owner is the athlete whose sign-in the publisher verified. A mismatch is refused.
--
-- Calling it again after success changes nothing, and says whether that snapshot is still
-- the public one.
--
-- An attempt must still be valid when its last write is done, not only when they start, and
-- again at COMMIT (private.require_unexpired_publication, which says what that cannot cover).
-- So what this returns is not yet true: the publisher must commit at once, and may report a
-- page as public only after COMMIT has succeeded.
--
-- Errors: PT503 publishing is off, 42501 not eligible or not this owner's attempt, PT409
-- something changed, expired or is missing (the detail says which), 23514, 23505.
create function public.commit_publication(p_publication_id uuid, p_owner uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_switch public.publishing_switch;
  v_draft public.athlete_profile_drafts;
  v_live public.athlete_profiles;
  v_record public.published_media;
  v_now timestamptz;
  v_stale text;
  v_count integer;
begin
  select * into v_switch from public.publishing_switch s where s.id for share;
  perform private.lock_owner(p_owner);
  perform 1 from public.pilot_invites i where i.owner_user_id = p_owner for share;
  perform 1 from public.athlete_participation a where a.owner_user_id = p_owner for share;

  -- Everything that changes a record takes the owner lock, so a plain read is steady here
  -- and the record's own row lock can still come last.
  select * into v_record
  from public.published_media m
  where m.id = p_publication_id and m.owner_user_id = p_owner;
  if not found then
    raise exception 'not eligible' using errcode = '42501';
  end if;

  -- Already committed. An answer about the past, so it needs neither the switch nor
  -- eligibility, and it writes nothing.
  if v_record.live_revision_committed is not null then
    select * into v_live from public.athlete_profiles p where p.owner_user_id = p_owner;
    return jsonb_build_object(
      'publication_id', v_record.id,
      'replayed', true,
      'still_published', coalesce(
        v_live.is_published
        and v_live.id = v_record.live_id
        and v_live.revision = v_record.live_revision_committed, false)
    );
  end if;

  if v_switch.enabled is not true then
    raise exception 'publishing is off' using errcode = 'PT503';
  end if;
  -- Before the draft and live rows are locked. Removing an account deletes its live row and
  -- then its participation, the opposite order to this one; once a deletion is open, this
  -- refusal is what keeps the two from waiting for each other.
  if private.owner_eligible(p_owner) is not true then
    raise exception 'not eligible' using errcode = '42501';
  end if;

  -- Unpublishing and an owner's own deletes take no owner lock, so these rows are locked
  -- before anything about them is decided.
  select * into v_draft
  from public.athlete_profile_drafts d where d.owner_user_id = p_owner for update;
  select * into v_live
  from public.athlete_profiles p where p.owner_user_id = p_owner for update;

  -- Read after the locks: waiting for one may have outlasted the attempt.
  v_now := clock_timestamp();
  v_stale := case
    when v_record.state <> 'pending' then 'abandoned'
    when v_record.generation <> v_switch.generation then 'switched-off'
    when (v_now < v_record.expires_at) is not true then 'expired'
    when v_draft.draft_id is distinct from v_record.draft_id
      or v_draft.revision is distinct from v_record.draft_revision
      or v_draft.hero_photo_path is distinct from v_record.source_path then 'draft'
    when v_live.id is distinct from v_record.live_id
      or v_live.revision is distinct from v_record.live_revision_at_begin then 'live'
    when v_record.destination_path is not null and not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'athlete-media-published' and o.name = v_record.destination_path
    ) then 'photo-missing'
  end;
  if v_stale is not null then
    raise exception 'this attempt can no longer be published'
      using errcode = 'PT409', detail = v_stale;
  end if;

  perform private.require_publishable(v_draft, v_live);

  -- One statement. A second update of this row in one transaction makes PostgreSQL check
  -- its foreign key again, which locks the Auth user and could deadlock with the account
  -- being removed.
  --
  -- Copies only what the public read returns, plus the design. School, recruiting, NIL,
  -- social and profile-photo fields stay in the draft and are deliberately not named here.
  update public.athlete_profiles p
  set
    slug = v_draft.slug,
    first_name = v_draft.first_name,
    last_name = v_draft.last_name,
    sport = v_draft.sport,
    "position" = v_draft."position",
    class_year = v_draft.class_year,
    city = v_draft.city,
    state = v_draft.state,
    -- The public read returns these four whatever the design says, so what the athlete hid
    -- must not be stored here at all. The draft keeps it. Height and weight are part of the
    -- section Details.
    height_in = case
      when private.section_is_hidden(v_draft.design_settings, 'details') then null
      else v_draft.height_in
    end,
    weight_lb = case
      when private.section_is_hidden(v_draft.design_settings, 'details') then null
      else v_draft.weight_lb
    end,
    bio = case
      when private.section_is_hidden(v_draft.design_settings, 'story') then ''
      else v_draft.bio
    end,
    highlight_links = case
      when private.section_is_hidden(v_draft.design_settings, 'film') then '[]'::jsonb
      else coalesce((
        select jsonb_agg(
          jsonb_build_object('label', e.item ->> 'label', 'url', e.item ->> 'url')
          order by e.place
        )
        from jsonb_array_elements(v_draft.highlight_links) with ordinality as e(item, place)
        where e.item ->> 'url' <> ''
      ), '[]'::jsonb)
    end,
    hero_photo_position_x = v_draft.hero_photo_position_x,
    hero_photo_position_y = v_draft.hero_photo_position_y,
    hero_photo_zoom = v_draft.hero_photo_zoom,
    -- Never the draft's path: the public page names only the verified copy.
    hero_photo_path = v_record.destination_path,
    hero_source_path = v_record.source_path,
    hero_source_sha256 = v_record.sha256,
    design_settings = v_draft.design_settings,
    design_settings_version = v_draft.design_settings_version,
    published_at = v_now,
    is_published = true
  where p.id = v_record.live_id and p.revision = v_record.live_revision_at_begin
  returning p.* into v_live;
  get diagnostics v_count = row_count;
  if v_count <> 1 then
    raise exception 'this attempt can no longer be published'
      using errcode = 'PT409', detail = 'live';
  end if;

  update public.published_media m set state = 'retired'
  where m.owner_user_id = p_owner and m.state = 'live';
  update public.published_media m
  set state = 'live', live_revision_committed = v_live.revision
  where m.id = v_record.id;

  -- Again, after every write: the first can wait for another athlete's claim on the username
  -- for any length of time. The error undoes all of them.
  if (clock_timestamp() < v_record.expires_at) is not true then
    raise exception 'this attempt can no longer be published'
      using errcode = 'PT409', detail = 'expired';
  end if;

  return jsonb_build_object(
    'publication_id', v_record.id,
    'replayed', false,
    'still_published', true
  );
end;
$$;

-- ── Who may call what ─────────────────────────────────────────────────────────

revoke all on function
  private.count_profile_revision(),
  private.guard_username_reservation(),
  private.require_free_username(uuid, text),
  private.guard_published_username(),
  private.unexpected_writers(),
  private.unexpected_callers(),
  private.require_no_unexpected_access(),
  private.require_unexpired_publication(),
  private.set_publishing(boolean),
  private.publication_lifetime(),
  private.has_visible_character(text),
  private.require_publishable(public.athlete_profile_drafts, public.athlete_profiles),
  private.section_is_hidden(jsonb, text)
from public, anon, authenticated, service_role;

revoke all on function
  public.begin_publication(uuid, integer, uuid, integer, text),
  public.commit_publication(uuid, uuid),
  public.own_deletion_is_open()
from public, anon, authenticated, service_role;

grant execute on function public.begin_publication(uuid, integer, uuid, integer, text)
to authenticated;
grant execute on function public.own_deletion_is_open()
to authenticated;

comment on function public.begin_publication(uuid, integer, uuid, integer, text) is
  'Records the exact draft, page and photo the caller reviewed. Publishes nothing.';
comment on function public.commit_publication(uuid, uuid) is
  'Publishes a recorded snapshot. For the trusted publisher only, whose role does not '
  'exist yet. Never grant it to authenticated, anon or service_role.';
comment on function public.own_deletion_is_open() is
  'True when an account deletion is open for the caller. Takes no argument, so it cannot be '
  'used to ask about another athlete.';
comment on column public.athlete_profiles.published_at is
  'When the page last went live. Set only by commit_publication; unpublishing leaves it.';

-- Last: a grant this file did not know about undoes all of it, rather than staying unnoticed.
do $$ begin perform private.require_no_unexpected_access(); end; $$;
