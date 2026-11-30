-- ============================================================================
-- 20261130160000_local_search_visibility
--
-- Saj, 2026-11-30: Local search (and "Trending near you", which reuses it) was
-- looser than the other grids. Now:
--   * Trending (_browse): public posts only.
--   * Local search: public, your own, followers-only posts from people you
--     follow, and audience-group posts ONLY if you're in the group (before, any
--     accepted follower saw them). Same rules as the posts SELECT policy.
--   * Both: the under-18 rule the deck, map and place pages use.
-- Same signature, so grants are kept. Ranking unchanged.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.search_posts_local(_q text, _limit integer DEFAULT 24, _offset integer DEFAULT 0, _category text DEFAULT NULL::text, _browse boolean DEFAULT false)
 RETURNS TABLE(id uuid, user_id uuid, media_url text, thumbnail_url text, media_type text, caption text, alt_text text, like_count integer, skip_count integer, comment_count integer, created_at timestamp with time zone, poster_handle text, poster_display_name text, poster_avatar_url text, tags text[], distance_m double precision, venue_name text, venue_id uuid, venue_is_business boolean, location_label text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with me as (
    select coalesce(search_center_location, search_location) as centre, search_radius_miles as radius
    from public.profiles where id = auth.uid()
  ),
  cells as (
    select public.local_cells(
      extensions.st_y(centre::extensions.geometry),
      extensions.st_x(centre::extensions.geometry),
      radius * 1609.34) as arr
    from me where centre is not null
  ),
  q as (
    select case when coalesce(btrim(_q), '') = '' then null
                else websearch_to_tsquery('english', _q) end as tsq
  ),
  w as (
    select public.setting_numeric('local_rank_w_relevance', 1.0)::double precision as rel,
           public.setting_numeric('local_rank_w_quality', 1.0)::double precision as qual,
           public.setting_numeric('local_rank_w_popularity', 0.5)::double precision as pop,
           public.setting_numeric('local_rank_w_distance', 1.0)::double precision as dist,
           public.setting_numeric('local_rank_w_freshness', 0.5)::double precision as fresh,
           greatest(public.setting_numeric('local_rank_distance_km', 2.0), 0.1)::double precision * 1000 as scale_m
  ),
  matched as (
    select p.id, coalesce(ts_rank(p.search_vector, (select tsq from q)), 0) as rank, p.created_at,
           greatest(p.like_count - coalesce(bc.bot_like_count, 0), 0) as likes,
           (greatest(p.like_count - coalesce(bc.bot_like_count, 0), 0) + 1.0)
             / (greatest(p.like_count - coalesce(bc.bot_like_count, 0), 0)
              + greatest(p.skip_count - coalesce(bc.bot_skip_count, 0), 0) + 2.0) as quality,
           coalesce(
             (select extensions.st_distance(
                       extensions.st_setsrid(extensions.st_makepoint(v.lon, v.lat), 4326)::extensions.geography,
                       (select centre from me))
              from public.venues v where v.id = p.venue_id),
             (select min(extensions.st_distance(
                       extensions.st_setsrid(extensions.st_makepoint(v2.lon, v2.lat), 4326)::extensions.geography,
                       (select centre from me)))
              from public.business_venues bv
              join public.venues v2 on v2.id = bv.venue_id
              where bv.business_id = p.user_id)
           ) as distance_m,
           extensions.st_distance(
             coalesce(public.fine_cell_centre(p.location_fine),
                      case when left(p.location_cell, 4) = 'gh5:'
                           then extensions.st_pointfromgeohash(substr(p.location_cell, 5))::extensions.geography end),
             (select centre from me)) as area_distance_m,
           coalesce(
             (select v.name from public.venues v where v.id = p.venue_id),
             (select v2.name from public.business_venues bv
              join public.venues v2 on v2.id = bv.venue_id
              where bv.business_id = p.user_id
              order by extensions.st_distance(
                extensions.st_setsrid(extensions.st_makepoint(v2.lon, v2.lat), 4326)::extensions.geography,
                (select centre from me)) asc
              limit 1)
           ) as venue_name
    from public.posts p
    left join public.post_bot_counts bc on bc.post_id = p.id
    where ((select tsq from q) is not null or _category is not null or _browse)
      and ((select tsq from q) is null or p.search_vector @@ (select tsq from q))
      and p.location_cell is not null
      and p.location_cell = any(coalesce((select arr from cells), array[]::text[]))
      and p.moderation_status = 'approved'
      and not p.sensitive
      and public.post_in_category(p.id, _category)
      and (
        p.visibility = 'public'
        or (not _browse and p.user_id = auth.uid())
        or (not _browse and p.visibility = 'private' and public.is_accepted_follower_of(p.user_id))
        or (not _browse and p.visibility = 'groups' and public.is_accepted_follower_of(p.user_id)
            and public.viewer_in_post_groups(p.id))
      )
      and not exists (select 1 from public.blocks b
                      where (b.blocker_id = auth.uid() and b.blocked_id = p.user_id)
                         or (b.blocker_id = p.user_id and b.blocked_id = auth.uid()))
      and exists (select 1 from public.profiles pr
                  where pr.id = p.user_id and pr.account_status = 'active'
                    and (pr.age_band = 'adult' or p.user_id = auth.uid() or public.is_minor(auth.uid())
                         or public.setting_numeric('teen_posts_in_adult_deck', 0) = 1))
  ),
  scored as (
    select m.*,
             (select rel from w) * coalesce(m.rank / nullif(max(m.rank) over (), 0), 0)
           + (select qual from w) * m.quality
           + (select pop from w) * coalesce(ln(1 + m.likes) / nullif(ln(1 + max(m.likes) over ()), 0), 0)
           + (select dist from w) * coalesce(
               exp(-coalesce(m.distance_m, m.area_distance_m) / (select scale_m from w)), 0.3)
           + (select fresh from w) * exp(-extract(epoch from (now() - m.created_at)) / 86400.0 / 30.0)
             as score
    from matched m
  )
  select p.id, p.user_id, p.media_url, p.thumbnail_url, p.media_type, p.caption, p.alt_text,
    p.like_count, p.skip_count, p.comment_count, p.created_at,
    pr.handle, pr.display_name, pr.avatar_url,
    coalesce(array_agg(t.name) filter (where t.name is not null), '{}'),
    m.distance_m, m.venue_name,
    p.venue_id,
    exists (select 1 from public.business_venues bv where bv.venue_id = p.venue_id),
    p.location_label
  from scored m
  join public.posts p on p.id = m.id
  join public.profiles pr on pr.id = p.user_id
  left join public.post_tags pt on pt.post_id = p.id
  left join public.tags t on t.id = pt.tag_id
  group by p.id, pr.handle, pr.display_name, pr.avatar_url, m.score, m.distance_m, m.venue_name
  order by m.score desc, p.created_at desc, p.id
  limit greatest(_limit, 0) offset greatest(_offset, 0);
$function$;
