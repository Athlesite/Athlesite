-- M1, slice 2: private drafts, who may have one, and how one is saved.
--
-- NOT A MIGRATION. Nothing reads db/m1/ except the tests. Needs the 11 base
-- migrations and 01_draft_field_validation.sql first. See db/m1/README.md.
--
-- What holds after this file:
--   * A draft is readable and deletable by its owner, and by no other client role.
--   * Clients write neither profile table directly. Drafts are written by
--     create_profile_draft and save_profile_draft. Nothing here can publish.
--   * Creating or saving a draft never changes an existing live row.
--   * Every write first takes the owner's lock, then checks eligibility, so nothing
--     is written once a revocation or account deletion has committed.
--   * Unpublishing and deleting one's own data need no eligibility and no lock.
--
-- Lock order: owner lock, invite, participation, draft, live row.

-- ── Tables ────────────────────────────────────────────────────────────────────

-- Who the founders admitted. An invitation says nothing about age.
create table public.pilot_invites (
  email text primary key
    check (email = lower(btrim(email) collate "C") and strpos(email, '@') > 1),
  -- Set once, by the athlete's claim. No foreign key: the record of a claimed
  -- invitation must outlive the account, or a new account could claim it again.
  owner_user_id uuid unique,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

-- An open row stops every write for that owner. No foreign key, for the same reason.
create table public.account_deletions (
  owner_user_id uuid primary key,
  opened_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz
);

-- The checks below are only sizes and ranges. The full rules are in
-- private.draft_fields_violation and run on the fields being written: a table check
-- would run on every update, so one old value could block all other edits.
create table public.athlete_profile_drafts (
  owner_user_id uuid primary key references auth.users (id) on delete cascade,
  -- A draft that is deleted and created again gets a new id, so a save meant for the
  -- old one cannot match it.
  draft_id uuid not null unique default gen_random_uuid(),
  revision integer not null default 1 check (revision >= 1),

  -- The wanted username. Only the live row's slug is reserved.
  slug text not null check (char_length(slug) <= 30),
  first_name text not null default '' check (char_length(first_name) <= 500),
  last_name text not null default '' check (char_length(last_name) <= 500),
  sport text not null default '' check (char_length(sport) <= 500),
  "position" text not null default '' check (char_length("position") <= 500),
  class_year text not null default '' check (char_length(class_year) <= 500),
  school_or_team text not null default '' check (char_length(school_or_team) <= 500),
  city text not null default '' check (char_length(city) <= 500),
  state text not null default '' check (char_length(state) <= 500),
  height_in integer,
  weight_lb integer,
  bio text not null default '' check (char_length(bio) <= 5000),

  hero_photo_position_x numeric not null default 0.5
    check (hero_photo_position_x between 0 and 1),
  hero_photo_position_y numeric not null default 0
    check (hero_photo_position_y between 0 and 1),
  hero_photo_zoom numeric not null default 1 check (hero_photo_zoom between 1 and 1.8),
  hero_photo_path text check (char_length(hero_photo_path) <= 500),
  profile_photo_path text check (char_length(profile_photo_path) <= 500),

  highlight_links jsonb not null default '[]'::jsonb
    check (octet_length(highlight_links::text) <= 16384),

  recruiting_status text not null default 'undecided'
    check (recruiting_status in ('open', 'not_open', 'undecided')),
  recruiting_contact text not null default '' check (char_length(recruiting_contact) <= 500),
  recruiting_notes text not null default '' check (char_length(recruiting_notes) <= 500),

  social_instagram text not null default '' check (char_length(social_instagram) <= 500),
  social_twitter text not null default '' check (char_length(social_twitter) <= 500),
  social_tiktok text not null default '' check (char_length(social_tiktok) <= 500),
  social_hudl text not null default '' check (char_length(social_hudl) <= 500),
  social_youtube text not null default '' check (char_length(social_youtube) <= 500),
  social_website text not null default '' check (char_length(social_website) <= 500),

  nil_open boolean not null default false,
  nil_contact text not null default '' check (char_length(nil_contact) <= 500),
  nil_interests text not null default '' check (char_length(nil_interests) <= 500),

  design_settings jsonb not null check (octet_length(design_settings::text) < 4096),
  -- DESIGN_SETTINGS_VERSION in src/lib/design-settings.ts. Never set by a caller.
  design_settings_version integer not null default 1,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ── Access ────────────────────────────────────────────────────────────────────

alter table public.pilot_invites enable row level security;
alter table public.account_deletions enable row level security;
alter table public.athlete_profile_drafts enable row level security;

-- Supabase grants new public tables to these roles by default. service_role skips
-- row-level security and nothing uses it, so it gets nothing either.
revoke all on table
  public.pilot_invites, public.account_deletions, public.athlete_profile_drafts
from public, anon, authenticated, service_role;

-- Reading and deleting do not depend on eligibility: losing it must not lock an
-- athlete out of their own data. There is no insert or update grant or policy.
grant select, delete on table public.athlete_profile_drafts to authenticated;

create policy "Owner can view own draft"
on public.athlete_profile_drafts
for select
to authenticated
using ((select auth.uid()) = owner_user_id);

create policy "Owner can delete own draft"
on public.athlete_profile_drafts
for delete
to authenticated
using ((select auth.uid()) = owner_user_id);

-- The live table stops being client-writable. Otherwise an owner could publish
-- directly and skip every rule here. Owner select and delete, and
-- unpublish_own_profile(), are unchanged. Publishing returns in a later slice.
revoke insert, update on table public.athlete_profiles from authenticated;

-- ── Shared helpers ────────────────────────────────────────────────────────────

-- One owner's operations run one at a time, whether or not their rows exist yet.
-- What another transaction did while this one waited is seen only at READ COMMITTED,
-- so any other isolation level is refused.
create function private.lock_owner(p_owner uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_owner is null then
    raise exception 'owner required' using errcode = '22004';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'read committed isolation required' using errcode = '25000';
  end if;
  -- 1096042572 is "ATHL" in ASCII: Athlesite's own lock namespace.
  perform pg_advisory_xact_lock(1096042572, hashtext(p_owner::text));
end;
$$;

-- The 18+ pilot rule, in one place. Guardian support will need to split this into
-- "may store" and "may publish"; see README.md.
create function private.owner_eligible(p_owner uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from auth.users u
    join public.pilot_invites i on i.owner_user_id = u.id
    join public.athlete_participation p on p.owner_user_id = u.id
    where u.id = p_owner
      and u.deleted_at is null
      and i.revoked_at is null
      and p.bracket = 'adult'
      and p.status = 'approved'
      and not exists (
        select 1 from public.account_deletions d
        where d.owner_user_id = u.id and d.closed_at is null
      )
  )
$$;

-- The caller, locked and eligible, or an error. Every draft write starts here.
create function private.require_eligible_owner()
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_owner uuid := (select auth.uid());
begin
  if v_owner is null then
    raise exception 'not eligible' using errcode = '42501';
  end if;
  perform private.lock_owner(v_owner);
  -- Also hold off a founder editing these rows by hand, which takes no owner lock.
  perform 1 from public.pilot_invites i where i.owner_user_id = v_owner for share;
  perform 1 from public.athlete_participation p where p.owner_user_id = v_owner for share;
  if private.owner_eligible(v_owner) is not true then
    raise exception 'not eligible' using errcode = '42501';
  end if;
  return v_owner;
end;
$$;

-- The address the account has proven it controls, written as pilot_invites stores it.
-- "C" folds only ASCII letters, so no look-alike letter folds into an invited address.
create function private.confirmed_email(p_owner uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select lower(btrim(u.email::text) collate "C")
  from auth.users u
  where u.id = p_owner
    and u.deleted_at is null
    and u.email_confirmed_at is not null
$$;

-- ── Invitations ───────────────────────────────────────────────────────────────

-- Founders add and edit unclaimed invitations in the dashboard. Once claimed, an
-- invitation changes only through the functions below, which take the locks. This
-- guards against mistakes, not against the database owner.
create function private.guard_pilot_invite()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_change text := coalesce(current_setting('athlesite.invite_change', true), '');
begin
  if tg_op = 'INSERT' then
    if new.owner_user_id is not null then
      raise exception 'an invitation is claimed by its athlete' using errcode = '42501';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.owner_user_id is not null then
      raise exception 'a claimed invitation cannot be deleted' using errcode = '42501';
    end if;
    return old;
  end if;

  if old.owner_user_id is null then
    if new.owner_user_id is not null and v_change <> 'claim' then
      raise exception 'an invitation is claimed by its athlete' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.owner_user_id is distinct from old.owner_user_id or new.email <> old.email then
    raise exception 'a claimed invitation cannot change hands' using errcode = '42501';
  end if;
  if new.revoked_at is distinct from old.revoked_at
     and not (v_change = 'revoke' and old.revoked_at is null) then
    raise exception 'use private.revoke_pilot_invite' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger guard_pilot_invite
  before insert or update or delete on public.pilot_invites
  for each row
  execute function private.guard_pilot_invite();

-- Ends an owner's eligibility and takes their page down. The caller holds the owner
-- lock. True if the invitation was still in force.
create function private.end_participation(p_owner uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_revoked boolean;
begin
  perform set_config('athlesite.invite_change', 'revoke', true);
  update public.pilot_invites i
  set revoked_at = clock_timestamp()
  where i.owner_user_id = p_owner and i.revoked_at is null;
  v_revoked := found;
  perform set_config('athlesite.invite_change', '', true);

  update public.athlete_profiles p
  set is_published = false
  where p.owner_user_id = p_owner and p.is_published;
  return v_revoked;
end;
$$;

-- Founder only, in the SQL editor. Returns 'revoked' or 'already_revoked'.
create function private.revoke_pilot_invite(p_email text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_email text := lower(btrim(p_email) collate "C");
  v_owner uuid;
  v_invite public.pilot_invites;
begin
  select i.owner_user_id into v_owner from public.pilot_invites i where i.email = v_email;
  if not found then
    raise exception 'no such invitation' using errcode = 'P0002';
  end if;
  if v_owner is not null then
    perform private.lock_owner(v_owner);
  end if;

  select * into v_invite from public.pilot_invites i where i.email = v_email for update;
  if not found or v_invite.owner_user_id is distinct from v_owner then
    -- Claimed, or edited, since the first read: the owner lock was not taken for it.
    raise exception 'the invitation changed; run this again' using errcode = '40001';
  end if;

  if v_owner is not null then
    return case when private.end_participation(v_owner) then 'revoked' else 'already_revoked' end;
  end if;
  if v_invite.revoked_at is not null then
    return 'already_revoked';
  end if;
  update public.pilot_invites i set revoked_at = clock_timestamp() where i.email = v_email;
  return 'revoked';
end;
$$;

-- Founder only. The first step of an account deletion: from its commit on, nothing
-- more is written for this owner. It deletes nothing itself.
--
-- There is deliberately no function to close a deletion. Closing needs a proven limit
-- on late uploads (gate H4); until one exists the record must stay open.
create function private.open_account_deletion(p_owner uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_opened boolean;
begin
  perform private.lock_owner(p_owner);
  if not exists (select 1 from auth.users u where u.id = p_owner)
     and not exists (select 1 from public.pilot_invites i where i.owner_user_id = p_owner) then
    raise exception 'no such account' using errcode = 'P0002';
  end if;
  -- A closed record is opened again; reporting it as open would leave no fence.
  insert into public.account_deletions as d (owner_user_id) values (p_owner)
  on conflict (owner_user_id) do update
    set opened_at = clock_timestamp(), closed_at = null
    where d.closed_at is not null;
  v_opened := found;
  perform private.end_participation(p_owner);
  return case when v_opened then 'opened' else 'already_open' end;
end;
$$;

-- ── Existing participation functions, now bound to the invitation ─────────────

-- The Phase 1b policies call both predicates, so they follow these rules too. In the
-- pilot the two are the same. Before, an approved minor passed the first.
create or replace function public.participation_allows_retention()
returns boolean
language sql
security definer
stable
set search_path = ''
as $$
  select private.owner_eligible((select auth.uid()))
$$;

create or replace function public.participation_allows_publication()
returns boolean
language sql
security definer
stable
set search_path = ''
as $$
  select private.owner_eligible((select auth.uid()))
$$;

-- Claim the invitation and attest to being an adult, in one step. A refusal claims
-- nothing. Result codes are unchanged.
create or replace function public.initialize_adult_participation(
  p_attestation_version text,
  p_terms_version text,
  p_privacy_version text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_invite public.pilot_invites;
  v_current public.athlete_participation;
begin
  if v_uid is null then
    return 'refused';
  end if;
  if p_attestation_version is null or btrim(p_attestation_version) = ''
     or p_terms_version is null or btrim(p_terms_version) = ''
     or p_privacy_version is null or btrim(p_privacy_version) = '' then
    return 'refused';
  end if;

  perform private.lock_owner(v_uid);

  if not exists (select 1 from auth.users u where u.id = v_uid and u.deleted_at is null)
     or exists (
       select 1 from public.account_deletions d
       where d.owner_user_id = v_uid and d.closed_at is null
     ) then
    return 'refused';
  end if;

  -- An invitation already claimed decides, even if revoked: a revoked athlete cannot
  -- start again by changing to another invited address.
  select * into v_invite
  from public.pilot_invites i where i.owner_user_id = v_uid for update;
  if not found then
    select * into v_invite
    from public.pilot_invites i
    where i.email = private.confirmed_email(v_uid) and i.owner_user_id is null
    for update;
    if not found then
      return 'refused';
    end if;
  end if;
  if v_invite.revoked_at is not null then
    return 'refused';
  end if;

  select * into v_current
  from public.athlete_participation p where p.owner_user_id = v_uid for update;
  if found and (v_current.bracket = 'adult' and v_current.status = 'approved') is not true then
    return 'refused';
  end if;

  if v_invite.owner_user_id is null then
    perform set_config('athlesite.invite_change', 'claim', true);
    update public.pilot_invites i set owner_user_id = v_uid where i.email = v_invite.email;
    perform set_config('athlesite.invite_change', '', true);
  end if;

  if v_current.owner_user_id is not null then
    -- The accepted versions are kept. Accepting newer ones is record_acceptance_bundle.
    return case
      when v_current.attestation_version = p_attestation_version
        and v_current.terms_version = p_terms_version
        and v_current.privacy_version = p_privacy_version
      then 'already_initialized'
      else 'already_initialized_acceptance_outdated'
    end;
  end if;

  insert into public.athlete_participation (
    owner_user_id, bracket, status, attestation_version, terms_version, privacy_version
  ) values (
    v_uid, 'adult', 'approved', p_attestation_version, p_terms_version, p_privacy_version
  );
  insert into public.participation_events (
    owner_user_id, event_type, actor, actor_basis,
    attestation_version, terms_version, privacy_version
  ) values (
    v_uid, 'adult_attested', 'athlete', 'athlete_session',
    p_attestation_version, p_terms_version, p_privacy_version
  );
  return 'initialized';
end;
$$;

-- As before, plus the owner lock and current eligibility.
create or replace function public.record_acceptance_bundle(
  p_attestation_version text,
  p_terms_version text,
  p_privacy_version text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    return 'refused';
  end if;
  if p_attestation_version is null or btrim(p_attestation_version) = ''
     or p_terms_version is null or btrim(p_terms_version) = ''
     or p_privacy_version is null or btrim(p_privacy_version) = '' then
    return 'refused';
  end if;

  perform private.lock_owner(v_uid);
  perform 1 from public.pilot_invites i where i.owner_user_id = v_uid for share;
  perform 1 from public.athlete_participation p where p.owner_user_id = v_uid for update;
  if private.owner_eligible(v_uid) is not true then
    return 'refused';
  end if;

  -- Any bundle this owner ever accepted is a no-op, and the current one is kept.
  if exists (
    select 1 from public.participation_events e
    where e.owner_user_id = v_uid
      and e.event_type in ('adult_attested', 'acceptance_recorded')
      and e.attestation_version = p_attestation_version
      and e.terms_version = p_terms_version
      and e.privacy_version = p_privacy_version
  ) then
    return 'already_recorded';
  end if;

  update public.athlete_participation p
  set attestation_version = p_attestation_version,
      terms_version = p_terms_version,
      privacy_version = p_privacy_version
  where p.owner_user_id = v_uid;
  insert into public.participation_events (
    owner_user_id, event_type, actor, actor_basis,
    attestation_version, terms_version, privacy_version
  ) values (
    v_uid, 'acceptance_recorded', 'athlete', 'athlete_session',
    p_attestation_version, p_terms_version, p_privacy_version
  );
  return 'recorded';
end;
$$;

-- For routing only. Adds 'not_invited'. 'absent' now also means that an invitation is
-- waiting to be claimed, which is the same next step: attest.
create or replace function public.participation_status()
returns text
language plpgsql
security definer
stable
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_invite public.pilot_invites;
  v_current public.athlete_participation;
begin
  if v_uid is null then
    return 'absent';
  end if;

  if exists (
    select 1 from public.account_deletions d
    where d.owner_user_id = v_uid and d.closed_at is null
  ) then
    return 'revoked';
  end if;
  select * into v_invite from public.pilot_invites i where i.owner_user_id = v_uid;
  if not found then
    select * into v_invite
    from public.pilot_invites i
    where i.email = private.confirmed_email(v_uid) and i.owner_user_id is null;
  end if;
  if v_invite.revoked_at is not null then
    return 'revoked';
  end if;

  select * into v_current from public.athlete_participation p where p.owner_user_id = v_uid;
  if v_current.status = 'revoked' then
    return 'revoked';
  end if;
  if v_current.bracket = 'minor' then
    return case
      when v_current.status = 'pending' and v_current.expires_at < now() then 'expired'
      else 'minor_' || v_current.status
    end;
  end if;

  if v_invite.email is null then
    return 'not_invited';
  end if;
  if v_invite.owner_user_id is null or v_current.owner_user_id is null then
    return 'absent';
  end if;
  return 'adult_approved';
end;
$$;

-- ── Drafts ────────────────────────────────────────────────────────────────────

-- Writes the supplied fields and leaves the rest. The caller has validated p_fields
-- and holds the locks. Every column is named, so nothing else can be reached, and a
-- field without NOT NULL is told apart from one that was not supplied.
--
-- The revision is written here, in the same statement. A second update of the row in
-- one transaction makes PostgreSQL check its foreign key again, which locks the Auth
-- user and could deadlock with the account being removed.
create function private.write_draft_fields(p_owner uuid, p_fields jsonb, p_revision integer)
returns void
language sql
set search_path = ''
as $$
  update public.athlete_profile_drafts d
  set
    slug = coalesce(p_fields ->> 'slug', d.slug),
    first_name = coalesce(p_fields ->> 'first_name', d.first_name),
    last_name = coalesce(p_fields ->> 'last_name', d.last_name),
    sport = coalesce(p_fields ->> 'sport', d.sport),
    "position" = coalesce(p_fields ->> 'position', d."position"),
    class_year = coalesce(p_fields ->> 'class_year', d.class_year),
    school_or_team = coalesce(p_fields ->> 'school_or_team', d.school_or_team),
    city = coalesce(p_fields ->> 'city', d.city),
    state = coalesce(p_fields ->> 'state', d.state),
    -- Through numeric, because a whole number may be written 70.0.
    height_in = case when p_fields ? 'height_in'
      then (p_fields ->> 'height_in')::numeric::integer else d.height_in end,
    weight_lb = case when p_fields ? 'weight_lb'
      then (p_fields ->> 'weight_lb')::numeric::integer else d.weight_lb end,
    bio = coalesce(p_fields ->> 'bio', d.bio),
    hero_photo_position_x =
      coalesce((p_fields ->> 'hero_photo_position_x')::numeric, d.hero_photo_position_x),
    hero_photo_position_y =
      coalesce((p_fields ->> 'hero_photo_position_y')::numeric, d.hero_photo_position_y),
    hero_photo_zoom = coalesce((p_fields ->> 'hero_photo_zoom')::numeric, d.hero_photo_zoom),
    hero_photo_path = case when p_fields ? 'hero_photo_path'
      then p_fields ->> 'hero_photo_path' else d.hero_photo_path end,
    profile_photo_path = case when p_fields ? 'profile_photo_path'
      then p_fields ->> 'profile_photo_path' else d.profile_photo_path end,
    highlight_links = coalesce(p_fields -> 'highlight_links', d.highlight_links),
    recruiting_status = coalesce(p_fields ->> 'recruiting_status', d.recruiting_status),
    recruiting_contact = coalesce(p_fields ->> 'recruiting_contact', d.recruiting_contact),
    recruiting_notes = coalesce(p_fields ->> 'recruiting_notes', d.recruiting_notes),
    social_instagram = coalesce(p_fields ->> 'social_instagram', d.social_instagram),
    social_twitter = coalesce(p_fields ->> 'social_twitter', d.social_twitter),
    social_tiktok = coalesce(p_fields ->> 'social_tiktok', d.social_tiktok),
    social_hudl = coalesce(p_fields ->> 'social_hudl', d.social_hudl),
    social_youtube = coalesce(p_fields ->> 'social_youtube', d.social_youtube),
    social_website = coalesce(p_fields ->> 'social_website', d.social_website),
    nil_open = coalesce((p_fields ->> 'nil_open')::boolean, d.nil_open),
    nil_contact = coalesce(p_fields ->> 'nil_contact', d.nil_contact),
    nil_interests = coalesce(p_fields ->> 'nil_interests', d.nil_interests),
    design_settings = coalesce(p_fields -> 'design_settings', d.design_settings),
    revision = p_revision,
    updated_at = clock_timestamp()
  where d.owner_user_id = p_owner
$$;

-- Creates the caller's draft from a complete set of fields, and reserves the username
-- with an unpublished live row that holds nothing else. An existing draft or live row
-- is left exactly as it is, so calling this again is safe.
--
-- Errors: 42501 not eligible, 23514 invalid field (the detail names it), 23505 the
-- username is taken. Any error leaves nothing behind.
create function public.create_profile_draft(p_fields jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := private.require_eligible_owner();
  v_draft public.athlete_profile_drafts;
  v_has_draft boolean;
  v_problem text;
begin
  select * into v_draft
  from public.athlete_profile_drafts d where d.owner_user_id = v_owner for update;
  v_has_draft := found;

  if not v_has_draft then
    v_problem := private.draft_fields_violation(v_owner, p_fields, true);
    if v_problem is not null then
      raise exception 'invalid draft field' using errcode = '23514', detail = v_problem;
    end if;
  end if;

  perform 1 from public.athlete_profiles p where p.owner_user_id = v_owner for update;
  if not found then
    if v_has_draft then
      -- Checked when it was saved, but the reserved names may have grown since.
      v_problem := private.draft_field_violation(v_owner, 'slug', to_jsonb(v_draft.slug));
      if v_problem is not null then
        raise exception 'invalid draft field' using errcode = '23514', detail = 'slug' || v_problem;
      end if;
    end if;
    insert into public.athlete_profiles (owner_user_id, slug, is_published)
    values (v_owner, case when v_has_draft then v_draft.slug else p_fields ->> 'slug' end, false);
  end if;

  if not v_has_draft then
    insert into public.athlete_profile_drafts (owner_user_id, slug, design_settings)
    values (v_owner, p_fields ->> 'slug', p_fields -> 'design_settings')
    returning * into v_draft;
    perform private.write_draft_fields(v_owner, p_fields, v_draft.revision);
  end if;

  return jsonb_build_object(
    'draft_id', v_draft.draft_id, 'revision', v_draft.revision, 'created', not v_has_draft
  );
end;
$$;

-- Saves some fields of the caller's draft, only if it is still the draft and revision
-- they were editing. Returns the new revision.
--
-- Errors: PT409 (HTTP 409) the draft moved on or is gone, 42501 not eligible, 23514
-- invalid field (the detail names it).
create function public.save_profile_draft(
  p_draft_id uuid,
  p_expected_revision integer,
  p_changes jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := private.require_eligible_owner();
  v_draft public.athlete_profile_drafts;
  v_problem text;
begin
  -- Found by owner, never by the id the caller sent.
  select * into v_draft
  from public.athlete_profile_drafts d where d.owner_user_id = v_owner for update;
  if not found
     or v_draft.draft_id is distinct from p_draft_id
     or v_draft.revision is distinct from p_expected_revision then
    raise exception 'the draft has changed' using errcode = 'PT409';
  end if;

  v_problem := private.draft_fields_violation(v_owner, p_changes, false);
  if v_problem is not null then
    raise exception 'invalid draft field' using errcode = '23514', detail = v_problem;
  end if;

  perform private.write_draft_fields(v_owner, p_changes, v_draft.revision + 1);
  return jsonb_build_object('draft_id', v_draft.draft_id, 'revision', v_draft.revision + 1);
end;
$$;

-- ── Who may call what ─────────────────────────────────────────────────────────

revoke all on function
  private.lock_owner(uuid),
  private.owner_eligible(uuid),
  private.require_eligible_owner(),
  private.confirmed_email(uuid),
  private.guard_pilot_invite(),
  private.end_participation(uuid),
  private.revoke_pilot_invite(text),
  private.open_account_deletion(uuid),
  private.write_draft_fields(uuid, jsonb, integer)
from public, anon, authenticated, service_role;

revoke all on function
  public.participation_allows_retention(),
  public.participation_allows_publication(),
  public.participation_status(),
  public.initialize_adult_participation(text, text, text),
  public.record_acceptance_bundle(text, text, text),
  public.create_profile_draft(jsonb),
  public.save_profile_draft(uuid, integer, jsonb)
from public, anon, authenticated, service_role;

grant execute on function
  public.participation_allows_retention(),
  public.participation_allows_publication(),
  public.participation_status(),
  public.initialize_adult_participation(text, text, text),
  public.record_acceptance_bundle(text, text, text),
  public.create_profile_draft(jsonb),
  public.save_profile_draft(uuid, integer, jsonb)
to authenticated;

-- These replace comments that describe the older rules.
comment on function public.participation_allows_retention() is
  'True only when the caller is eligible: private.owner_eligible. Takes no argument, so '
  'it cannot be used to ask about another athlete.';
comment on function public.participation_allows_publication() is
  'The same answer as participation_allows_retention during the 18+ pilot.';
comment on function public.initialize_adult_participation(text, text, text) is
  'Claims the caller''s invitation and records their adult attestation, together or not at all.';
comment on function public.record_acceptance_bundle(text, text, text) is
  'Records that an eligible adult accepted a newer bundle. Accepting an old one again changes nothing.';
comment on function public.participation_status() is
  'The caller''s own status, for routing only. Authorizes nothing.';
