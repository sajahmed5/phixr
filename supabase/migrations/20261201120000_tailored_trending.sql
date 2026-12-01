-- ============================================================================
-- 20261201120000_tailored_trending
--
-- Trending is tailored to each person: what they like, and where they are.
--
--   * "Trending on Phixr" (get_discover): the Home deck's learned interests, plus how near
--     the post is, plus likes, freshness and quality. It had no idea of place, and one
--     account could fill the page.
--   * "Trending near you" (search_posts_local, _browse): interests as well as distance, and
--     it now leaves out muted people and muted topics like everywhere else.
--   * Trending tags (trending_tags): the same list for everyone until now.
--
-- Who and what may appear is unchanged, apart from mutes. Results have the same columns, so
-- the app needs no update. Every weight is a platform setting.
--
-- Place: only a post's ~5 km gh5 square is used, which the app already shows; never
-- location_fine. The viewer's own encrypted position is read inside the function and is
-- never returned.
-- ============================================================================

insert into public.platform_settings (key, value, description, client_visible) values
  ('trend_w_taste',       '3',    'Trending: weight of the viewer''s own interests', false),
  ('trend_w_near',        '2',    'Trending: weight of how near the post is', false),
  ('trend_w_heat',        '1',    'Trending: weight of likes', false),
  ('trend_w_fresh',       '1',    'Trending: weight of how new the post is (72 h)', false),
  ('trend_w_quality',     '1',    'Trending: weight of likes against skips', false),
  ('trend_near_km',       '80',   'Trending: distance at which the nearness weight halves', false),
  ('trend_far_km',        '1500', 'Trending: posts further than this count as far away', false),
  ('trend_far_penalty',   '1',    'Trending: taken off the score of a far-away post', false),
  ('trend_place_unknown', '0.2',  'Trending: share of the nearness weight for a post with no place', false),
  ('trend_taste_half',    '0.75', 'Trending: interest weight that scores half marks', false),
  ('trend_spread',        '0.1',  'Trending: taken off for each earlier post by the same account', false),
  ('trend_local_w_taste', '1',    'Trending near you: weight of the viewer''s own interests', false)
on conflict (key) do nothing;

-- Place tags are found by this; it is small, post_tags is not.
create index if not exists post_tags_geo_idx on public.post_tags (tag_id) where source = 'geo';

-- ---------------------------------------------------------------------------
-- The viewer's interest in each tag: the Home deck's learned weights (user_tags). A place
-- name ("manchester") is not an interest, because distance is scored on its own, unless
-- they follow it.
-- ---------------------------------------------------------------------------
create or replace function public._trend_interests()
returns table(tag_id uuid, weight double precision)
language sql stable security definer set search_path to '' as $$
  select ut.tag_id, ut.weight::double precision
  from public.user_tags ut
  where ut.user_id = auth.uid()
    and (ut.is_followed
         or not exists (select 1 from public.post_tags g where g.tag_id = ut.tag_id and g.source = 'geo'));
$$;

-- Summed per post and squashed to -1..1, so one strong interest can't swamp everything.
create or replace function public._trend_taste()
returns table(post_id uuid, taste double precision)
language sql stable security definer set search_path to '' as $$
  select s.post_id,
         s.w / (abs(s.w) + greatest(public.setting_numeric('trend_taste_half', 0.75)::double precision, 0.01))
  from (
    select pt.post_id, sum(i.weight) as w
    from public._trend_interests() i
    join public.post_tags pt on pt.tag_id = i.tag_id
    group by pt.post_id
  ) s;
$$;

-- Distance in km from a point to the middle of a ~5 km square; null when either is unknown.
create or replace function public._trend_km(_cell text, _from extensions.geography)
returns double precision
language sql stable set search_path to '' as $$
  select case when _from is not null and left(_cell, 4) = 'gh5:'
    then extensions.st_distance(
           extensions.st_pointfromgeohash(substr(_cell, 5))::extensions.geography, _from) / 1000.0 end;
$$;

revoke all on function public._trend_interests() from public, anon, authenticated;
revoke all on function public._trend_taste() from public, anon, authenticated;
revoke all on function public._trend_km(text, extensions.geography) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Trending on Phixr.
-- ---------------------------------------------------------------------------
create or replace function public.get_discover(_limit integer default 30)
returns table(id uuid, user_id uuid, media_url text, thumbnail_url text, media_type text, caption text,
              alt_text text, like_count integer, skip_count integer, comment_count integer,
              created_at timestamptz, poster_handle text, poster_display_name text,
              poster_avatar_url text, tags text[])
language sql stable security definer set search_path to '' as $$
  with cfg as materialized (
    select n.k as one_in, greatest(_limit, 0) as lim, greatest(_limit, 0) / n.k as explore_n,
           public.setting_numeric('trend_w_taste', 3)::double precision         as w_taste,
           public.setting_numeric('trend_w_near', 2)::double precision          as w_near,
           public.setting_numeric('trend_w_heat', 1)::double precision          as w_heat,
           public.setting_numeric('trend_w_fresh', 1)::double precision         as w_fresh,
           public.setting_numeric('trend_w_quality', 1)::double precision       as w_quality,
           greatest(public.setting_numeric('trend_near_km', 80), 1)::double precision as near_km,
           public.setting_numeric('trend_far_km', 1500)::double precision       as far_km,
           public.setting_numeric('trend_far_penalty', 1)::double precision     as far_penalty,
           public.setting_numeric('trend_place_unknown', 0.2)::double precision as unknown,
           public.setting_numeric('trend_spread', 0.1)::double precision        as spread
    from (select greatest(coalesce(
            public.effective_numeric_setting(auth.uid(), 'explore_share_one_in'), 8), 2)::integer as k) n
  ),
  -- Where they really are, else the place they picked for Local search.
  me as materialized (
    select public._search_point(pr.search_location_enc, pr.search_center_enc) as pt
    from public.profiles pr where pr.id = auth.uid()
  ),
  base as (
    select p.id, p.user_id, p.like_count, p.skip_count, p.created_at, p.location_cell
    from public.posts p
    where p.visibility = 'public' and p.moderation_status = 'approved' and p.user_id <> auth.uid()
      and not p.sensitive and not public.is_muting(p.user_id)
      and exists (select 1 from public.profiles pra
                  where pra.id = p.user_id and pra.account_status = 'active'
                    and (pra.age_band = 'adult'
                         or public.is_minor(auth.uid())
                         or public.setting_numeric('teen_posts_in_adult_deck', 0) = 1))
      and not exists (
        select 1 from public.blocks b
        where (b.blocker_id = auth.uid() and b.blocked_id = p.user_id)
           or (b.blocker_id = p.user_id and b.blocked_id = auth.uid())
      )
      and not exists (
        select 1 from public.muted_topics mt
        join public.post_tags pt on pt.tag_id = mt.tag_id and pt.post_id = p.id
        where mt.user_id = auth.uid()
          and (mt.muted_until is null or mt.muted_until > now())
      )
  ),
  cells as materialized (
    select c.location_cell, public._trend_km(c.location_cell, (select pt from me)) as km
    from (select distinct location_cell from base where location_cell is not null) c
  ),
  parts as (
    select b.id, b.user_id, b.created_at,
      coalesce(ta.taste, 0) as taste,
      case when (select pt from me) is null then 0
           when c.km is null then cfg.w_near * cfg.unknown
           when c.km > cfg.far_km then -cfg.far_penalty
           else cfg.w_near / (1 + c.km / cfg.near_km) end as near,
      coalesce(c.km > cfg.far_km, false) as far,
      exp(-extract(epoch from (now() - b.created_at)) / (72.0 * 3600.0))::double precision as fresh,
      ln(1 + greatest(b.like_count - coalesce(bc.bot_like_count, 0), 0))::double precision as heat,
      ((greatest(b.like_count - coalesce(bc.bot_like_count, 0), 0) + 1.0)
        / (greatest(b.like_count - coalesce(bc.bot_like_count, 0), 0)
           + greatest(b.skip_count - coalesce(bc.bot_skip_count, 0), 0) + 2.0))::double precision as quality,
      -- Skipped ones sink; ones they already liked sink a little.
      case sw.direction when 'left' then 1.0 when 'right' then 0.5 else 0.0 end as seen
    from base b
    cross join cfg
    left join public._trend_taste() ta on ta.post_id = b.id
    left join cells c on c.location_cell = b.location_cell
    left join public.post_bot_counts bc on bc.post_id = b.id
    left join public.swipes sw on sw.user_id = auth.uid() and sw.post_id = b.id
  ),
  scored as (
    select x.*, x.pop + cfg.w_taste * x.taste + x.near as score
    from (
      select p.*,
        cfg.w_heat * coalesce(p.heat / nullif(max(p.heat) over (), 0), 0)
          + cfg.w_fresh * p.fresh + cfg.w_quality * p.quality - p.seen as pop
      from parts p cross join cfg
    ) x cross join cfg
  ),
  personal as (
    select s.*, row_number() over (order by s.spread_score desc, s.created_at desc, s.id) as rn
    from (
      select s0.*, s0.score - cfg.spread
        * (row_number() over (partition by s0.user_id order by s0.score desc, s0.created_at desc, s0.id) - 1)
        as spread_score
      from scored s0 cross join cfg
    ) s
  ),
  -- One tile in explore_share_one_in from outside their interests, so it isn't a bubble.
  explore as (
    select e.id, row_number() over (order by e.far, e.pop desc, e.created_at desc, e.id) as en
    from personal e cross join cfg
    where e.taste <= 0 and e.seen < 1 and e.rn > cfg.lim - cfg.explore_n
  ),
  placed as (
    select p.id, e.id is not null as is_explore,
      case when e.id is not null then e.en * cfg.one_in
           else p.rn + least((p.rn - 1) / (cfg.one_in - 1), cfg.explore_n) end as slot,
      p.rn
    from personal p
    cross join cfg
    left join explore e on e.id = p.id and e.en <= cfg.explore_n
  ),
  chosen as (
    select pl.id, row_number() over (order by pl.slot, pl.is_explore desc, pl.rn) as pos
    from placed pl
    order by pos
    limit (select lim from cfg)
  )
  select p.id, p.user_id, p.media_url, p.thumbnail_url, p.media_type, p.caption, p.alt_text,
    p.like_count, p.skip_count, p.comment_count, p.created_at,
    pr.handle, pr.display_name, pr.avatar_url,
    coalesce((select array_agg(t.name) from public.post_tags pt
              join public.tags t on t.id = pt.tag_id where pt.post_id = p.id), '{}')
  from chosen c
  join public.posts p on p.id = c.id
  join public.profiles pr on pr.id = p.user_id
  order by c.pos;
$$;

-- ---------------------------------------------------------------------------
-- Trending near you. Only the _browse path changes; a typed search ranks as before.
-- ---------------------------------------------------------------------------
create or replace function public.search_posts_local(
  _q text, _limit integer default 24, _offset integer default 0,
  _category text default null::text, _browse boolean default false)
returns table(id uuid, user_id uuid, media_url text, thumbnail_url text, media_type text, caption text,
              alt_text text, like_count integer, skip_count integer, comment_count integer,
              created_at timestamptz, poster_handle text, poster_display_name text,
              poster_avatar_url text, tags text[], distance_m double precision, venue_name text,
              venue_id uuid, venue_is_business boolean, location_label text)
language sql stable security definer set search_path to '' as $$
  with me as (
    select public._search_point(search_center_enc, search_location_enc) as centre, search_radius_miles as radius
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
           greatest(public.setting_numeric('local_rank_distance_km', 2.0), 0.1)::double precision * 1000 as scale_m,
           public.setting_numeric('trend_local_w_taste', 1)::double precision as taste,
           public.setting_numeric('trend_spread', 0.1)::double precision as spread
  ),
  matched as (
    select p.id, p.user_id, coalesce(ts_rank(p.search_vector, (select tsq from q)), 0) as rank, p.created_at,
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
              where bv.business_id = p.user_id and bv.verified and not public._goes_to_customers(p.user_id))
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
              where bv.business_id = p.user_id and bv.verified and not public._goes_to_customers(p.user_id)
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
      -- Muting someone, or a topic, hides them from Trending near you too.
      and (not _browse or not public.is_muting(p.user_id))
      and (not _browse or not exists (
            select 1 from public.muted_topics mt
            join public.post_tags pt on pt.tag_id = mt.tag_id and pt.post_id = p.id
            where mt.user_id = auth.uid()
              and (mt.muted_until is null or mt.muted_until > now())))
      and exists (select 1 from public.profiles pr
                  where pr.id = p.user_id and pr.account_status = 'active'
                    and (pr.age_band = 'adult' or p.user_id = auth.uid() or public.is_minor(auth.uid())
                         or public.setting_numeric('teen_posts_in_adult_deck', 0) = 1))
  ),
  scored0 as (
    select m.*,
             (select rel from w) * coalesce(m.rank / nullif(max(m.rank) over (), 0), 0)
           + (select qual from w) * m.quality
           + (select pop from w) * coalesce(ln(1 + m.likes) / nullif(ln(1 + max(m.likes) over ()), 0), 0)
           + (select dist from w) * coalesce(
               exp(-coalesce(m.distance_m, m.area_distance_m) / (select scale_m from w)), 0.3)
           + (select fresh from w) * exp(-extract(epoch from (now() - m.created_at)) / 86400.0 / 30.0)
             as base_score
    from matched m
  ),
  scored1 as (
    select s.*,
           s.base_score + case when not _browse then 0 else
             (select taste from w) * coalesce(ta.taste, 0)
             - case sw.direction when 'left' then 1.0 when 'right' then 0.5 else 0.0 end end as own_score
    from scored0 s
    left join public._trend_taste() ta on _browse and ta.post_id = s.id
    left join public.swipes sw on _browse and sw.user_id = auth.uid() and sw.post_id = s.id
  ),
  scored as (
    select s.*,
           s.own_score - case when not _browse then 0 else (select spread from w)
             * (row_number() over (partition by s.user_id order by s.own_score desc, s.created_at desc, s.id) - 1)
             end as score
    from scored1 s
  )
  select p.id, p.user_id, p.media_url, p.thumbnail_url, p.media_type, p.caption, p.alt_text,
    p.like_count, p.skip_count, p.comment_count, p.created_at,
    pr.handle, pr.display_name, pr.avatar_url,
    coalesce(array_agg(t.name) filter (where t.name is not null), '{}'),
    m.distance_m, m.venue_name,
    p.venue_id,
    public.venue_has_business(p.venue_id),
    p.location_label
  from scored m
  join public.posts p on p.id = m.id
  join public.profiles pr on pr.id = p.user_id
  left join public.post_tags pt on pt.post_id = p.id
  left join public.tags t on t.id = pt.tag_id
  group by p.id, pr.handle, pr.display_name, pr.avatar_url, m.score, m.distance_m, m.venue_name
  order by m.score desc, p.created_at desc, p.id
  limit greatest(_limit, 0) offset greatest(_offset, 0);
$$;

-- ---------------------------------------------------------------------------
-- Trending tags: used most on posts this person may see, their interests and nearby ones
-- first. The number shown is still the tag's public post count.
-- ---------------------------------------------------------------------------
create or replace function public.trending_tags(_limit integer default 20)
returns table(name text, usage_count integer, is_following boolean)
language sql stable security definer set search_path to '' as $$
  with me as materialized (
    select public._search_point(pr.search_location_enc, pr.search_center_enc) as pt
    from public.profiles pr where pr.id = auth.uid()
  ),
  base as (
    select p.id, p.location_cell
    from public.posts p
    where p.visibility = 'public' and p.moderation_status = 'approved' and not p.sensitive
      and not public.is_muting(p.user_id)
      and exists (select 1 from public.profiles pra
                  where pra.id = p.user_id and pra.account_status = 'active'
                    and (pra.age_band = 'adult' or p.user_id = auth.uid()
                         or public.is_minor(auth.uid())
                         or public.setting_numeric('teen_posts_in_adult_deck', 0) = 1))
      and not exists (
        select 1 from public.blocks b
        where (b.blocker_id = auth.uid() and b.blocked_id = p.user_id)
           or (b.blocker_id = p.user_id and b.blocked_id = auth.uid()))
  ),
  cfg as materialized (
    select public.setting_numeric('trend_w_taste', 3)::double precision as w_taste,
           public.setting_numeric('trend_w_near', 2)::double precision as w_near,
           greatest(public.setting_numeric('trend_near_km', 80), 1)::double precision as near_km,
           public.setting_numeric('trend_far_km', 1500)::double precision as far_km,
           public.setting_numeric('trend_far_penalty', 1)::double precision as far_penalty,
           public.setting_numeric('trend_place_unknown', 0.2)::double precision as unknown,
           greatest(public.setting_numeric('trend_taste_half', 0.75)::double precision, 0.01) as half
  ),
  cells as materialized (
    select c.location_cell, public._trend_km(c.location_cell, (select pt from me)) as km
    from (select distinct location_cell from base where location_cell is not null) c
  ),
  used as (
    select pt.tag_id, count(*) as n,
      avg(case when (select pt from me) is null then 0
               when c.km is null then cfg.w_near * cfg.unknown
               when c.km > cfg.far_km then -cfg.far_penalty
               else cfg.w_near / (1 + c.km / cfg.near_km) end) as near
    from base b
    cross join cfg
    join public.post_tags pt on pt.post_id = b.id
    left join cells c on c.location_cell = b.location_cell
    group by pt.tag_id
  )
  select t.name, t.usage_count,
    exists (select 1 from public.user_tags ut where ut.user_id = auth.uid() and ut.tag_id = t.id and ut.is_followed)
  from used u
  cross join cfg
  join public.tags t on t.id = u.tag_id
  left join public._trend_interests() i on i.tag_id = u.tag_id
  where t.usage_count > 0
    and not exists (select 1 from public.muted_topics mt
                    where mt.user_id = auth.uid() and mt.tag_id = t.id
                      and (mt.muted_until is null or mt.muted_until > now()))
  order by 1.5 * ln(1 + u.n) / ln(1 + max(u.n) over ())
         + cfg.w_taste * coalesce(i.weight / (abs(i.weight) + cfg.half), 0)
         + u.near desc, t.usage_count desc, t.name
  limit greatest(_limit, 0);
$$;
