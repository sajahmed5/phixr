-- #82 (28 Nov): Local map photo pins follow the area the map is SHOWING, anywhere in
-- the world — scroll to Bangkok and Bangkok's food photos appear. Until now
-- get_map_pins only ever returned pins inside the viewer's search radius around
-- their search centre, so Aunty Ji's (58 miles from the tester's centre) never
-- showed however far they scrolled.
--
-- Same filters, ranking inputs and privacy rules as get_map_pins:
--   * venues pin at their public coordinates;
--   * untagged posts pin only at their coarse ~5km cell (or ~300m square when the
--     poster's precision allows it), never at a person.
-- The only change is WHERE: a bounding box (the visible map, padded by the app)
-- instead of the radius. distance_m stays "from your search centre" for the card.
-- get_map_pins is kept for app builds still running older JS.

create or replace function public.get_map_pins_in_view(
  _north double precision,
  _south double precision,
  _east double precision,
  _west double precision,
  _q text default null,
  _category text default null,
  _since timestamptz default null
)
returns table(kind text, id text, name text, category_group text, lat double precision, lon double precision,
              post_count integer, is_business boolean, like_rate double precision, distance_m double precision,
              cell text, last_post_at timestamptz, thumb_path text)
language sql
stable
security definer
set search_path to ''
as $fn$
  with me as (
    select coalesce(pr.search_center_location, pr.search_location) as centre
    from public.profiles pr where pr.id = auth.uid()
  ),
  box as (
    select greatest(least(_north, 90), -90) as n,
           greatest(least(_south, 90), -90) as s,
           _east as e, _west as w,
           -- A box that crosses the antimeridian (west > east) wraps around.
           _west > _east as wraps
  ),
  q as (
    select case when coalesce(btrim(_q), '') = '' then null
                else websearch_to_tsquery('english', _q) end as tsq
  ),
  matched as (
    select p.id, p.venue_id, p.location_cell, p.location_fine, p.location_label, p.created_at,
           p.thumbnail_url,
           greatest(p.like_count - coalesce(bc.bot_like_count, 0), 0) as likes,
           greatest(p.like_count - coalesce(bc.bot_like_count, 0), 0)
             + greatest(p.skip_count - coalesce(bc.bot_skip_count, 0), 0) as swipes
    from public.posts p
    left join public.post_bot_counts bc on bc.post_id = p.id
    where p.visibility = 'public'
      and p.moderation_status = 'approved'
      and not p.sensitive
      and (p.venue_id is not null or p.location_cell like 'gh5:%')
      and (_since is null or p.created_at >= _since)
      and ((select tsq from q) is null or p.search_vector @@ (select tsq from q))
      and public.post_in_category(p.id, _category)
      and exists (select 1 from public.profiles pra
                  where pra.id = p.user_id and pra.account_status = 'active'
                    and (pra.age_band = 'adult' or public.is_minor(auth.uid())
                         or public.setting_numeric('teen_posts_in_adult_deck', 0) = 1))
      and not exists (select 1 from public.blocks b
                      where (b.blocker_id = auth.uid() and b.blocked_id = p.user_id)
                         or (b.blocker_id = p.user_id and b.blocked_id = auth.uid()))
  ),
  in_view as (
    select v.id, v.name, v.category, v.lat, v.lon,
           case when (select centre from me) is not null then
             extensions.st_distance(
               extensions.st_setsrid(extensions.st_makepoint(v.lon, v.lat), 4326)::extensions.geography,
               (select centre from me))
           end as dist
    from public.venues v, box b
    where v.lat is not null and v.lon is not null
      and v.lat between b.s and b.n
      and (case when b.wraps then v.lon >= b.w or v.lon <= b.e else v.lon between b.w and b.e end)
      and v.id in (select m.venue_id from matched m where m.venue_id is not null)
  ),
  untagged as (
    select m.*, extensions.st_pointfromgeohash(substr(m.location_cell, 5)) as c
    from matched m
    where m.venue_id is null
  ),
  untagged_in_view as (
    select u.* from untagged u, box b
    where extensions.st_y(u.c) between b.s and b.n
      and (case when b.wraps then extensions.st_x(u.c) >= b.w or extensions.st_x(u.c) <= b.e
                else extensions.st_x(u.c) between b.w and b.e end)
  )
  select 'venue', v.id::text, v.name, public.venue_category_group(v.category),
         v.lat, v.lon, count(m.id)::integer,
         exists (select 1 from public.business_venues bv where bv.venue_id = v.id),
         case when sum(m.swipes) > 0 then (sum(m.likes)::numeric / sum(m.swipes))::double precision end,
         v.dist,
         null::text,
         max(m.created_at),
         (array_agg(m.thumbnail_url order by m.likes desc, m.created_at desc)
            filter (where m.thumbnail_url is not null))[1]
  from matched m
  join in_view v on v.id = m.venue_id
  group by v.id, v.name, v.category, v.lat, v.lon, v.dist
  union all
  select 'venue_part', v.id::text, v.name, public.venue_category_group(v.category),
         v.lat, v.lon, count(m.id)::integer,
         exists (select 1 from public.business_venues bv where bv.venue_id = v.id),
         case when sum(m.swipes) > 0 then (sum(m.likes)::numeric / sum(m.swipes))::double precision end,
         v.dist,
         m.location_fine,
         max(m.created_at),
         null::text
  from matched m
  join in_view v on v.id = m.venue_id
  where m.location_fine is not null
  group by v.id, v.name, v.category, v.lat, v.lon, v.dist, m.location_fine
  union all
  select 'cell', m.location_cell, (array_agg(m.location_label) filter (where m.location_label is not null))[1],
         null, null, null, count(m.id)::integer, false,
         case when sum(m.swipes) > 0 then (sum(m.likes)::numeric / sum(m.swipes))::double precision end,
         null, m.location_cell,
         max(m.created_at),
         null::text
  from untagged_in_view m
  group by m.location_cell
  union all
  select 'cell_part', m.location_cell, (array_agg(m.location_label) filter (where m.location_label is not null))[1],
         null, null, null, count(m.id)::integer, false,
         case when sum(m.swipes) > 0 then (sum(m.likes)::numeric / sum(m.swipes))::double precision end,
         null, m.location_fine,
         max(m.created_at),
         null::text
  from untagged_in_view m
  where m.location_fine is not null
  group by m.location_cell, m.location_fine
  order by 7 desc
  limit 500;
$fn$;

revoke all on function public.get_map_pins_in_view(double precision, double precision, double precision, double precision, text, text, timestamptz) from public, anon;
grant execute on function public.get_map_pins_in_view(double precision, double precision, double precision, double precision, text, text, timestamptz) to authenticated, service_role;
