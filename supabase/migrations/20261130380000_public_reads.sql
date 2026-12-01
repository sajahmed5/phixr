-- ============================================================================
-- 20261130380000_public_reads
--
-- Two places that told people more than the app shows them. Goes after 20261130370000.
-- ============================================================================

-- Small edits to functions: refuses if the text isn't there exactly once.
-- A pg_temp.patch from an earlier migration may survive when migrations run in
-- one session (the Supabase CLI does); drop it so this create cannot collide.
drop function if exists pg_temp.patch(regprocedure, text, text);
drop function if exists pg_temp.patch(regprocedure, text, text, integer);
create function pg_temp.patch(_fn regprocedure, _was text, _now text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn);
begin
  if (length(_def) - length(replace(_def, _was, ''))) / length(_was) <> 1 then
    raise exception 'patch %: text not found exactly once', _fn;
  end if;
  execute replace(_def, _was, _now);
end $$;

-- ---------------------------------------------------------------------------
-- 1. Public pages: no sensitive posts, for anyone. They work signed out, and we don't know
--    how old a visitor is.
-- ---------------------------------------------------------------------------
select pg_temp.patch('public.get_public_post(uuid)',
  'p.moderation_status = ''approved''', 'p.moderation_status = ''approved'' and not p.sensitive');
select pg_temp.patch('public.get_public_profile_posts(text, integer)',
  'p.moderation_status = ''approved''', 'p.moderation_status = ''approved'' and not p.sensitive');

-- ---------------------------------------------------------------------------
-- 2. Highlights. Anyone signed in could read every highlight's name and cover file name
--    from the table. The app reads only your own there (story_highlights_own_write covers
--    that); everybody else's comes from get_highlights.
-- ---------------------------------------------------------------------------
drop policy story_highlights_public_read on public.story_highlights;

-- Yours: all of them. Someone else's: only those with a story you can see, counting only
-- those stories. So nothing from a private account you don't follow or a suspended account,
-- and no names of groups-only highlights.
create or replace function public.get_highlights(_user_id uuid)
returns table(id uuid, name text, cover_url text, "position" integer, item_count bigint)
language sql stable security definer set search_path to '' as $$
  select h.id, h.name, v.cover, h.position, v.n
  from public.story_highlights h
  cross join lateral (
    select count(*) as n,
           (array_agg(coalesce(i.thumbnail_url, i.media_url)
              order by (coalesce(i.thumbnail_url, i.media_url) = h.cover_url) desc nulls last,
                       i.position, i.added_at))[1] as cover
    from public.get_highlight_items(h.id) i
  ) v
  where h.user_id = _user_id
    and not public.is_blocked_with(h.user_id)
    and (h.user_id = auth.uid() or v.n > 0)
  order by h.position, h.created_at;
$$;
