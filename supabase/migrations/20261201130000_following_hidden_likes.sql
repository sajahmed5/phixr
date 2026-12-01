-- ============================================================================
-- 20261201130000_following_hidden_likes
--
-- "Hide like counts on my posts" (Wellbeing) was obeyed on Home (get_deck) but not in
-- Following, which now also shows counts on Board tiles. Both counts come back null when
-- the owner hides them. Otherwise identical to the live function.
-- ============================================================================
create or replace function public.get_following_feed(
  _limit integer default 15,
  _before timestamp with time zone default null::timestamp with time zone
)
returns table(
  id uuid, user_id uuid, media_url text, thumbnail_url text, media_type text, caption text,
  alt_text text, like_count integer, skip_count integer, feed_like_count integer,
  comment_count integer, created_at timestamp with time zone, poster_handle text,
  poster_display_name text, poster_avatar_url text, tags text[], my_feed_like boolean,
  overlays jsonb, sensitive boolean
)
language sql
stable security definer
set search_path to ''
as $function$
  with base as (
    select p.id, p.user_id, p.media_url, p.thumbnail_url, p.media_type, p.caption,
           p.alt_text, p.like_count, p.skip_count, p.feed_like_count, p.comment_count,
           p.created_at, p.overlays, p.sensitive
    from public.posts p
    join public.follows f
      on f.followee_id = p.user_id and f.follower_id = auth.uid() and f.status = 'accepted'
    where p.moderation_status = 'approved'
      and (p.visibility in ('public', 'private')
           or (p.visibility = 'groups' and public.viewer_in_post_groups(p.id)))
      and p.user_id <> auth.uid()
      and (not p.sensitive or not public.is_minor(auth.uid()))
      and (_before is null or p.created_at < _before)
      and exists (
        select 1 from public.profiles pra
        where pra.id = p.user_id and pra.account_status = 'active'
      )
      and not exists (
        select 1 from public.blocks b
        where (b.blocker_id = auth.uid() and b.blocked_id = p.user_id)
           or (b.blocker_id = p.user_id and b.blocked_id = auth.uid())
      )
      and not exists (
        select 1 from public.mutes m where m.muter_id = auth.uid() and m.muted_id = p.user_id
      )
  )
  select b.id, b.user_id, b.media_url, b.thumbnail_url, b.media_type, b.caption, b.alt_text,
    case when uw.hide_like_counts_mine then null else b.like_count end as like_count,
    b.skip_count,
    case when uw.hide_like_counts_mine then null else b.feed_like_count end as feed_like_count,
    b.comment_count, b.created_at,
    pr.handle, pr.display_name, pr.avatar_url,
    coalesce(array_agg(t.name) filter (where t.name is not null), '{}') as tags,
    (pl.user_id is not null) as my_feed_like,
    b.overlays, b.sensitive
  from base b
  join public.profiles pr on pr.id = b.user_id
  left join public.user_wellbeing uw on uw.user_id = b.user_id
  left join public.post_likes pl on pl.post_id = b.id and pl.user_id = auth.uid()
  left join public.post_tags pt on pt.post_id = b.id
  left join public.tags t on t.id = pt.tag_id
  group by b.id, b.user_id, b.media_url, b.thumbnail_url, b.media_type, b.caption, b.alt_text,
    b.like_count, b.skip_count, b.feed_like_count, b.comment_count, b.created_at, b.overlays, b.sensitive,
    pr.handle, pr.display_name, pr.avatar_url, pl.user_id, uw.hide_like_counts_mine
  order by b.created_at desc
  limit greatest(_limit, 0);
$function$;
