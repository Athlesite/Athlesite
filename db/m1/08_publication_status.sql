-- M1, forward-only addition to 04: how the publisher finds out what became of an attempt whose answer
-- it lost, without being able to read a table.
--
-- NOT A MIGRATION, NOT DEPLOYED, and unaccepted: a review asked for changes, which are not reviewed. Nothing reads db/m1/ except the tests
-- and the local lab. See db/m1/README.md. Run it after 07.
--
-- It adds one function, which nobody may run, and puts its name on the list of 04 that says so. It adds
-- no table, role, policy or grant, and writes nothing. 04 itself is not edited.
--
-- WHY BY WHAT WAS REVIEWED, NOT BY THE ATTEMPT'S ID. Only begin_publication's answer holds the id. If that
-- answer is lost, or the publisher stops before keeping it, nobody has it. The five values the athlete
-- reviewed are in the request itself, so asking again always works. They lead to at most one publication:
-- a commit needs the live page to be at the reviewed revision, and raises it.

-- The answer is about the REVIEW, not about one attempt: the same five values may have been sent more than
-- once, and one that is still on its way cannot be seen. p_owner is the athlete whose sign-in the publisher
-- verified, never a value from the request. `status` is one of:
--   committed  It was published. `still_published` says whether it is what the page shows now.
--   refused    It was not published and never will be, whatever may still arrive: the draft or the live page
--              has gone past the reviewed one, or is another (`reason`: draft or live), and every begin and commit
--              asks that. A revision still to come is not that: it is `unknown`, because it may yet be published.
--   pending    It is not published YET. It still may be: a commit that was sent may only now arrive. So
--              this never means that it failed. The publisher may finish this same attempt, with what
--              begin_publication answered, which is given again. It must not begin another.
--   unknown    Nothing final can be said, so this does not mean that it failed either. No attempt is recorded, or
--              the last one has ended (`ended`: expired, switched-off or abandoned) while the review itself could
--              still be published by a begin that was sent before and has yet to arrive. Keep asking.
--              Any saved change to a draft that was really reviewed settles it: from then on the answer is
--              refused, or committed.
--
-- committed and refused are final. Everything is read after the owner lock, which a commit holds until it
-- has ended: one in progress is waited for, not reported as pending or expired.
--
-- What it does not foresee: a pending attempt whose athlete is no longer eligible, whose photo is missing
-- or whose username was taken stays pending until it expires. Committing it says why it cannot be.
--
-- NOBODY MAY CALL THIS YET, exactly like commit_publication: its one executor will be the publisher role.
-- Never grant it to authenticated, anon or service_role. It is VOLATILE on purpose. As STABLE its reads
-- would use the view of the database from before it waited for the lock, and miss the commit it waited for.
--
-- Errors: 22004 no owner, 25000 not at READ COMMITTED.
create function public.publication_status(
  p_owner uuid,
  p_draft_id uuid,
  p_draft_revision integer,
  p_live_id uuid,
  p_live_revision integer,
  p_hero_sha256 text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_record public.published_media;
  v_draft public.athlete_profile_drafts;
  v_live public.athlete_profiles;
  v_generation bigint;
  v_reason text;
begin
  perform private.lock_owner(p_owner);

  -- The one that was committed, or else the latest: an earlier one was given up for it.
  select * into v_record
  from public.published_media m
  where m.owner_user_id = p_owner
    and m.draft_id = p_draft_id
    and m.draft_revision = p_draft_revision
    and m.live_id = p_live_id
    and m.live_revision_at_begin = p_live_revision
    and m.sha256 is not distinct from p_hero_sha256
  order by (m.live_revision_committed is not null) desc, (m.state = 'pending') desc, m.created_at desc
  limit 1;

  select * into v_live from public.athlete_profiles p where p.owner_user_id = p_owner;
  if v_record.live_revision_committed is not null then
    return jsonb_build_object(
      'status', 'committed',
      'publication_id', v_record.id,
      'still_published', coalesce(
        v_live.is_published
        and v_live.id = v_record.live_id
        and v_live.revision = v_record.live_revision_committed, false)
    );
  end if;

  -- Never right again: revisions only rise, and a row made again has a new, random id. So it holds for an
  -- attempt that nobody has seen yet, too. Only PASSED revisions: one that is higher than the row's comes true
  -- with the next save. No value at all never does.
  select * into v_draft from public.athlete_profile_drafts d where d.owner_user_id = p_owner;
  v_reason := case
    when v_draft.draft_id is distinct from p_draft_id
      or (v_draft.revision <= p_draft_revision) is not true then 'draft'
    when v_live.id is distinct from p_live_id
      or (v_live.revision <= p_live_revision) is not true then 'live'
  end;
  if v_reason is not null then
    return jsonb_build_object('status', 'refused', 'reason', v_reason);
  end if;

  if v_record.id is null then
    return jsonb_build_object('status', 'unknown');
  end if;
  select s.generation into v_generation from public.publishing_switch s where s.id;
  v_reason := case
    when v_record.state <> 'pending' then 'abandoned'
    when v_record.generation < v_generation then 'switched-off'
    when (clock_timestamp() < v_record.expires_at) is not true then 'expired'
  end;
  if v_reason is not null then
    return jsonb_build_object('status', 'unknown', 'ended', v_reason);
  end if;
  return jsonb_build_object(
    'status', 'pending',
    'publication_id', v_record.id,
    'source_path', v_record.source_path,
    'sha256', v_record.sha256,
    'destination_path', v_record.destination_path,
    'expires_at', v_record.expires_at
  );
end;
$$;

-- As in 04, with one more name that nobody may run. The rest is unchanged.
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
  public.publication_status(uuid, uuid, integer, uuid, integer, text),
  private.unexpected_callers()
from public, anon, authenticated, service_role;

comment on function public.publication_status(uuid, uuid, integer, uuid, integer, text) is
  'What became of an attempt to publish. For the trusted publisher only, whose role does not exist yet. '
  'Never grant it to authenticated, anon or service_role.';

do $$ begin perform private.require_no_unexpected_access(); end; $$;
