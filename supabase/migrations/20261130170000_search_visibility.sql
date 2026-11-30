-- ============================================================================
-- 20261130170000_search_visibility
--
-- Saj, 2026-11-30: Worldwide search and tag pages get the same rules as Local
-- search (20261130160000): audience-group posts only for members of the group
-- (before, any accepted follower saw them), 'ad' posts no longer returned to
-- followers, and the under-18 rule the deck, map and place pages use. You always
-- see your own posts. Same signatures, so grants are kept. Ranking unchanged.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.search_posts(_q text, _limit integer DEFAULT 24, _offset integer DEFAULT 0, _category text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, user_id uuid, media_url text, thumbnail_url text, media_type text, caption text, alt_text text, like_count integer, skip_count integer, comment_count integer, created_at timestamp with time zone, poster_handle text, poster_display_name text, poster_avatar_url text, tags text[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with q as (
    select case when coalesce(btrim(_q), '') = '' then null
                else websearch_to_tsquery('english', _q) end as tsq
  ),
  matched as (
    select p.id, coalesce(ts_rank(p.search_vector, (select tsq from q)), 0) as rank, p.created_at, p.user_id,
           (greatest(p.like_count - coalesce(bc.bot_like_count, 0), 0) + 1.0)
             / (greatest(p.like_count - coalesce(bc.bot_like_count, 0), 0)
              + greatest(p.skip_count - coalesce(bc.bot_skip_count, 0), 0) + 2.0) as quality
    from public.posts p
    left join public.post_bot_counts bc on bc.post_id = p.id
    where ((select tsq from q) is not null or _category is not null)
      and ((select tsq from q) is null or p.search_vector @@ (select tsq from q))
      and p.moderation_status = 'approved'
      and not p.sensitive
      and public.post_in_category(p.id, _category)
      and (
        p.visibility = 'public'
        or p.user_id = auth.uid()
        or (p.visibility = 'private' and public.is_accepted_follower_of(p.user_id))
        or (p.visibility = 'groups' and public.is_accepted_follower_of(p.user_id)
            and public.viewer_in_post_groups(p.id))
      )
      and not exists (select 1 from public.blocks b
                      where (b.blocker_id = auth.uid() and b.blocked_id = p.user_id)
                         or (b.blocker_id = p.user_id and b.blocked_id = auth.uid()))
      and exists (select 1 from public.profiles pr
                  where pr.id = p.user_id and pr.account_status = 'active'
                    and (pr.age_band = 'adult' or p.user_id = auth.uid() or public.is_minor(auth.uid())
                         or public.setting_numeric('teen_posts_in_adult_deck', 0) = 1))
  )
  select p.id, p.user_id, p.media_url, p.thumbnail_url, p.media_type, p.caption, p.alt_text,
    p.like_count, p.skip_count, p.comment_count, p.created_at,
    pr.handle, pr.display_name, pr.avatar_url,
    coalesce(array_agg(t.name) filter (where t.name is not null), '{}')
  from matched m
  join public.posts p on p.id = m.id
  join public.profiles pr on pr.id = p.user_id
  left join public.post_tags pt on pt.post_id = p.id
  left join public.tags t on t.id = pt.tag_id
  group by p.id, pr.handle, pr.display_name, pr.avatar_url, m.rank, m.quality
  order by m.rank desc, m.quality desc, p.created_at desc, p.id
  limit greatest(_limit, 0) offset greatest(_offset, 0);
$function$;

CREATE OR REPLACE FUNCTION public.search_posts_by_tag(_name text, _limit integer DEFAULT 24, _offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, user_id uuid, media_url text, thumbnail_url text, media_type text, caption text, alt_text text, like_count integer, skip_count integer, comment_count integer, created_at timestamp with time zone, poster_handle text, poster_display_name text, poster_avatar_url text, tags text[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select p.id, p.user_id, p.media_url, p.thumbnail_url, p.media_type, p.caption, p.alt_text,
    p.like_count, p.skip_count, p.comment_count, p.created_at,
    pr.handle, pr.display_name, pr.avatar_url,
    coalesce(array_agg(at.name) filter (where at.name is not null), '{}')
  from public.tags tg
  join public.post_tags tpt on tpt.tag_id = tg.id
  join public.posts p on p.id = tpt.post_id
  join public.profiles pr on pr.id = p.user_id
  left join public.post_tags pt on pt.post_id = p.id
  left join public.tags at on at.id = pt.tag_id
  where tg.name = lower(_name)
    and p.moderation_status = 'approved'
    and not p.sensitive
    and (
      p.visibility = 'public'
      or p.user_id = auth.uid()
      or (p.visibility = 'private' and public.is_accepted_follower_of(p.user_id))
      or (p.visibility = 'groups' and public.is_accepted_follower_of(p.user_id)
          and public.viewer_in_post_groups(p.id))
    )
    and not exists (select 1 from public.blocks b
                    where (b.blocker_id = auth.uid() and b.blocked_id = p.user_id)
                       or (b.blocker_id = p.user_id and b.blocked_id = auth.uid()))
    and pr.account_status = 'active'
    and (pr.age_band = 'adult' or p.user_id = auth.uid() or public.is_minor(auth.uid())
         or public.setting_numeric('teen_posts_in_adult_deck', 0) = 1)
  group by p.id, pr.handle, pr.display_name, pr.avatar_url
  order by p.created_at desc
  limit greatest(_limit, 0) offset greatest(_offset, 0);
$function$;
