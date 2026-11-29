-- ============================================================================
-- 20261129160000_following_layout_test
--
-- Report #103 (Saj, 2026-11-29): the Following tab gets a second layout, the
-- "Board" (two-column mosaic), next to today's "List". Both stay, so Saj can
-- see which works better:
--   * profiles.following_layout: the person's own pick in Settings → Display
--     (null = not picked; the split decides).
--   * platform setting following_board_share: % of people who haven't picked
--     that get the Board. Stable per person (hash of their id), and per-person
--     forceable with platform_setting_overrides (effective_numeric_setting).
--   * following_layout_daily: per-day totals per layout and per source
--     ('assigned' by the split, or 'chosen' in Settings). NO user ids — only
--     counts — and the app only sends them when "Share anonymous usage data"
--     is on. Nobody reads it from the app; it's for the team.
-- ============================================================================

alter table public.profiles
  add column if not exists following_layout text
    check (following_layout in ('list', 'board'));

insert into public.platform_settings (key, value, description, client_visible) values
  ('following_board_share', to_jsonb(50),
   'Percent of people whose Following tab shows the Board (mosaic) layout, unless they pick a layout in Settings (#103 test).',
   false)
on conflict (key) do nothing;

create table if not exists public.following_layout_daily (
  day         date    not null default current_date,
  layout      text    not null check (layout in ('list', 'board')),
  source      text    not null check (source in ('assigned', 'chosen')),
  people      integer not null default 0,  -- devices that opened the tab that day
  tab_opens   integer not null default 0,
  post_opens  integer not null default 0,  -- Board: tiles tapped open
  likes       integer not null default 0,
  comments    integer not null default 0,
  shares      integer not null default 0,  -- share sheet opened
  seconds     bigint  not null default 0,  -- time on the tab
  primary key (day, layout, source)
);
alter table public.following_layout_daily enable row level security;
-- No policies: the app never reads or writes it directly, only through
-- record_following_activity below.

-- Which layout the signed-in person sees, and why.
create or replace function public.get_following_layout()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  _uid    uuid := auth.uid();
  _chosen text;
  _share  numeric;
  _bucket integer;
begin
  if _uid is null then
    return jsonb_build_object('layout', 'list', 'source', 'assigned');
  end if;
  select p.following_layout into _chosen from public.profiles p where p.id = _uid;
  if _chosen is not null then
    return jsonb_build_object('layout', _chosen, 'source', 'chosen');
  end if;
  _share := coalesce(public.effective_numeric_setting(_uid, 'following_board_share'), 0);
  -- 0..99, stable for this person and independent of other tests.
  _bucket := (('x' || substr(md5(_uid::text || ':following_layout'), 1, 7))::bit(28)::integer) % 100;
  return jsonb_build_object(
    'layout', case when _bucket < _share then 'board' else 'list' end,
    'source', 'assigned');
end;
$$;

-- Pick a layout in Settings (null = go back to the automatic split).
create or replace function public.set_following_layout(_layout text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  if auth.uid() is null then
    raise exception 'set_following_layout: not authenticated';
  end if;
  if _layout is not null and _layout not in ('list', 'board') then
    raise exception 'set_following_layout: unknown layout';
  end if;
  update public.profiles set following_layout = _layout where id = auth.uid();
end;
$$;

-- Add one batch of anonymous counts. Values are clamped so one client can't
-- skew the totals much.
create or replace function public.record_following_activity(
  _layout text, _source text,
  _people integer default 0, _tab_opens integer default 0, _post_opens integer default 0,
  _likes integer default 0, _comments integer default 0, _shares integer default 0,
  _seconds integer default 0)
returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  if auth.uid() is null then
    return;
  end if;
  if _layout not in ('list', 'board') or _source not in ('assigned', 'chosen') then
    return;
  end if;
  insert into public.following_layout_daily as d
    (day, layout, source, people, tab_opens, post_opens, likes, comments, shares, seconds)
  values (current_date, _layout, _source,
    least(greatest(coalesce(_people, 0), 0), 1),
    least(greatest(coalesce(_tab_opens, 0), 0), 20),
    least(greatest(coalesce(_post_opens, 0), 0), 200),
    least(greatest(coalesce(_likes, 0), 0), 200),
    least(greatest(coalesce(_comments, 0), 0), 100),
    least(greatest(coalesce(_shares, 0), 0), 100),
    least(greatest(coalesce(_seconds, 0), 0), 3600))
  on conflict (day, layout, source) do update set
    people     = d.people + excluded.people,
    tab_opens  = d.tab_opens + excluded.tab_opens,
    post_opens = d.post_opens + excluded.post_opens,
    likes      = d.likes + excluded.likes,
    comments   = d.comments + excluded.comments,
    shares     = d.shares + excluded.shares,
    seconds    = d.seconds + excluded.seconds;
end;
$$;

revoke all on function public.get_following_layout() from public, anon;
revoke all on function public.set_following_layout(text) from public, anon;
revoke all on function public.record_following_activity(text, text, integer, integer, integer, integer, integer, integer, integer) from public, anon;
grant execute on function public.get_following_layout() to authenticated;
grant execute on function public.set_following_layout(text) to authenticated;
grant execute on function public.record_following_activity(text, text, integer, integer, integer, integer, integer, integer, integer) to authenticated;
