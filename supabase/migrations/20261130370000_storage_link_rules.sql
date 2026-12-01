-- ============================================================================
-- 20261130370000_storage_link_rules
--
-- One rule for who can open a file, whichever way its link is made, and a highlight's
-- cover opens only for people who can see that story. Goes after 20261130350000.
-- ============================================================================

-- Small edits to long functions: refuses if the text isn't there exactly once.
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
-- 1. Links signed by storage: the rule Cloudflare links use (sign_media).
--
--    The old rule's lookups ran as the viewer, so posts_select was quietly adding the
--    under-18 and active-account rules. Now they're stated, and can't be lost by a change
--    to posts_select. Ads open here too, as they already did through Cloudflare.
--    Message photos, stories, highlights and groups posts are all inside can_read_media.
-- ---------------------------------------------------------------------------
alter policy media_read on storage.objects
  using (bucket_id = 'media' and public.can_read_media(name));
drop policy media_read_message on storage.objects;
drop policy media_read_shared on storage.objects;

-- Signed-out visitors: opens nothing today (they can't read posts), but if that ever
-- changes, sensitive photos stay shut, since we don't know how old a visitor is.
alter policy media_read_public_anon on storage.objects using (
  bucket_id = 'media' and exists (
    select 1 from public.posts p
    join public.profiles pr on pr.id = p.user_id
    where (p.media_url = objects.name or p.thumbnail_url = objects.name)
      and p.visibility = 'public' and p.moderation_status = 'approved'
      and not p.sensitive and pr.account_status = 'active'
  )
);

-- ---------------------------------------------------------------------------
-- 2. Highlight covers. A cover comes from a story in the highlight, so the rule for that
--    story already covers it. The separate cover rule let a groups-only story's picture
--    open for everyone who can see the owner's stories.
-- ---------------------------------------------------------------------------
select pg_temp.patch('public.can_read_shared_media(text)',
  '    or exists (
      select 1 from public.story_highlights h
      where h.cover_url = _key
        and not public.is_blocked_with(h.user_id)
        and public.can_see_stories(auth.uid(), h.user_id)
    )
', '');

-- Each person gets a cover they can open: the chosen one, or else the first story in the
-- highlight they can see. No story they can see, no cover (the app shows its plain circle).
create or replace function public.get_highlights(_user_id uuid)
returns table(id uuid, name text, cover_url text, "position" integer, item_count bigint)
language sql stable security definer set search_path to '' as $$
  select h.id, h.name,
         (select coalesce(i.thumbnail_url, i.media_url)
          from public.get_highlight_items(h.id) i
          order by (coalesce(i.thumbnail_url, i.media_url) = h.cover_url) desc nulls last,
                   i.position, i.added_at
          limit 1),
         h.position,
         (select count(*) from public.story_highlight_items i where i.highlight_id = h.id)
  from public.story_highlights h
  where h.user_id = _user_id
    and not public.is_blocked_with(h.user_id)
  order by h.position, h.created_at;
$$;
