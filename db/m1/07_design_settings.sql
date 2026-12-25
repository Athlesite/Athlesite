-- M1, forward-only correction to 01 and 04: the design settings the approved Studio saves (design-v1.10
-- to design-v1.12), and what hides a section.
--
-- NOT A MIGRATION, NOT DEPLOYED, and not independently reviewed. Nothing reads db/m1/ except the tests
-- and the local lab. See db/m1/README.md.
--
-- 01 and 02 are frozen and are not edited, nor is 04. This file replaces three functions with the same
-- signatures. It creates no table, policy or grant, and reads or writes no data. Run it after 06.
--
--   1. private.draft_design_options(): Highlight's first cover, `sideline`, was missing.
--   2. private.draft_design_settings_violation(jsonb): knows `motion` and `layout.shade`, which 01 refuses
--      as unknown, and refuses an order that leaves a section out.
--   3. private.section_is_hidden(jsonb, text): ONLY `hidden` hides. 04 also hid a section missing from
--      `order`, while the Studio shows it, so an athlete could see Film in Preview and lose it by publishing.
--
-- src/lib/design-settings.ts keeps the same rules; scripts/m1-draft-fields-suite.mjs compares the two.
-- The anonymous public read is not touched: it does not return design settings.

create or replace function private.draft_design_options()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '{
    "looks": {
      "cinematic": {
        "palettes": ["night", "cherry", "forest", "gold"],
        "types": ["blockbuster", "velocity", "premiere"],
        "covers": ["left", "center", "split"]
      },
      "editorial": {
        "palettes": ["pitch", "porcelain", "clay", "evening"],
        "types": ["feature", "warm", "classic"],
        "covers": ["split", "cover", "stacked"]
      },
      "highlight": {
        "palettes": ["blaze", "volt", "electric", "crimson", "daylight"],
        "types": ["scoreboard", "stadium", "arena"],
        "covers": ["sideline", "number", "block", "center"]
      },
      "portrait": {
        "palettes": ["gallery", "bone", "charcoal"],
        "types": ["gallery", "fashion", "heritage"],
        "covers": ["side", "photo", "center"]
      },
      "prospect": {
        "palettes": ["chalk", "field", "maroon", "navy"],
        "types": ["standard", "technical", "grotesk"],
        "covers": ["card", "banner", "compact"]
      }
    },
    "sections": [
      "film", "stats", "results", "story", "custom",
      "milestones", "gallery", "nil", "details"
    ]
  }'::jsonb
$$;

create or replace function private.draft_design_settings_violation(p_value jsonb)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_keys constant text[] := array[
    'look', 'palette', 'accent', 'type', 'photo', 'layout', 'order', 'hidden', 'intro'
  ];
  v_layout_keys constant text[] := array['cover', 'stats', 'gallery', 'film', 'mirror'];
  -- Added by this file. A value without them is one stored before it, and means the defaults:
  -- full motion, and a cover photo darkened behind the words.
  v_new_keys constant text[] := array['motion'];
  v_new_layout_keys constant text[] := array['shade'];
  v_layout jsonb;
  v_unknown text;
  v_name text;
  v_look jsonb;
  v_problem text;
begin
  if (jsonb_typeof(p_value) = 'object') is not true then
    return ':not-an-object';
  end if;
  if (octet_length(p_value::text) < 4096) is not true then
    return ':too-large';
  end if;

  select k into v_unknown
  from jsonb_object_keys(p_value - v_keys - v_new_keys) as k
  order by k collate "C" limit 1;
  if v_unknown is not null then
    return format('.%s:unknown-key', left(v_unknown, 64));
  end if;
  if (p_value ?& v_keys) is not true then
    return ':incomplete';
  end if;

  v_layout := p_value -> 'layout';
  if (jsonb_typeof(v_layout) = 'object') is not true then
    return '.layout:not-an-object';
  end if;
  select k into v_unknown
  from jsonb_object_keys(v_layout - v_layout_keys - v_new_layout_keys) as k
  order by k collate "C" limit 1;
  if v_unknown is not null then
    return format('.layout.%s:unknown-key', left(v_unknown, 64));
  end if;
  if (v_layout ?& v_layout_keys) is not true then
    return ':incomplete';
  end if;

  foreach v_name in array array['look', 'palette', 'accent', 'type', 'photo'] loop
    if (jsonb_typeof(p_value -> v_name) = 'string') is not true then
      return format('.%s:not-a-string', v_name);
    end if;
  end loop;
  foreach v_name in array array['cover', 'stats', 'gallery', 'film'] loop
    if (jsonb_typeof(v_layout -> v_name) = 'string') is not true then
      return format('.layout.%s:not-a-string', v_name);
    end if;
  end loop;
  if (jsonb_typeof(p_value -> 'intro') = 'boolean') is not true then
    return '.intro:not-a-boolean';
  end if;
  if (jsonb_typeof(v_layout -> 'mirror') = 'boolean') is not true then
    return '.layout.mirror:not-a-boolean';
  end if;
  if v_layout ? 'shade' and (jsonb_typeof(v_layout -> 'shade') = 'boolean') is not true then
    return '.layout.shade:not-a-boolean';
  end if;
  if p_value ? 'motion' then
    if (jsonb_typeof(p_value -> 'motion') = 'string') is not true then
      return '.motion:not-a-string';
    end if;
    if (p_value ->> 'motion' in ('full', 'calm', 'off')) is not true then
      return '.motion:unknown-motion';
    end if;
  end if;

  v_look := private.draft_design_options() -> 'looks' -> (p_value ->> 'look');
  if (jsonb_typeof(v_look) = 'object') is not true then
    return '.look:unknown-look';
  end if;

  -- An empty string means "this look's default".
  if (p_value ->> 'palette' = '' or v_look -> 'palettes' @> (p_value -> 'palette')) is not true then
    return '.palette:unknown-palette';
  end if;
  if (p_value ->> 'type' = '' or v_look -> 'types' @> (p_value -> 'type')) is not true then
    return '.type:unknown-type';
  end if;
  if (v_layout ->> 'cover' = '' or v_look -> 'covers' @> (v_layout -> 'cover')) is not true then
    return '.layout.cover:unknown-cover';
  end if;
  -- The only value that reaches CSS.
  if (
    p_value ->> 'accent' = '' or (p_value ->> 'accent') collate "C" ~ '^#[0-9A-F]{6}$'
  ) is not true then
    return '.accent:malformed-accent';
  end if;
  if (p_value ->> 'photo' in ('', 'color', 'mono', 'duotone')) is not true then
    return '.photo:unknown-photo-treatment';
  end if;
  if (v_layout ->> 'stats' in ('', 'spotlight', 'ledger')) is not true then
    return '.layout.stats:unknown-stats-layout';
  end if;
  if (v_layout ->> 'gallery' in ('', 'strip', 'feature', 'folio')) is not true then
    return '.layout.gallery:unknown-gallery-layout';
  end if;
  if (v_layout ->> 'film' in ('', 'list', 'reel')) is not true then
    return '.layout.film:unknown-film-layout';
  end if;

  -- `order: null` means "use the look's own order". Any other order names every section: the list
  -- has been checked for unknown and repeated names, so the right length means none is missing.
  if (jsonb_typeof(p_value -> 'order') = 'null') is not true then
    v_problem := private.draft_section_list_violation('order', p_value -> 'order');
    if v_problem is not null then
      return v_problem;
    end if;
    if (
      jsonb_array_length(p_value -> 'order')
      = jsonb_array_length(private.draft_design_options() -> 'sections')
    ) is not true then
      return '.order:incomplete-order';
    end if;
  end if;
  return private.draft_section_list_violation('hidden', p_value -> 'hidden');
end;
$$;

-- A design that cannot be read hides everything, as in 04: when in doubt, nothing is published.
create or replace function private.section_is_hidden(p_design jsonb, p_section text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (
    jsonb_typeof(p_design -> 'hidden') = 'array'
    and not (p_design -> 'hidden') ? p_section
    and jsonb_typeof(p_design -> 'order') in ('null', 'array')
  ) is not true
$$;

-- CREATE OR REPLACE keeps a function's privileges. They are stated again so this file is correct on its own.
revoke all on function
  private.draft_design_options(),
  private.draft_design_settings_violation(jsonb),
  private.section_is_hidden(jsonb, text)
from public, anon, authenticated, service_role;
