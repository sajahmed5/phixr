-- Rollback for 20261204100000_map_sponsorship.
-- Businesses can no longer buy a sponsored spot themselves; admin-made spots carry on.
-- Any spots that were bought stay in sponsored_search (they lose their area, so they fall
-- back to the old rule) - refund or end them in fame-admin before rolling back.

drop function if exists public.get_my_sponsorships();
drop function if exists public.cancel_sponsor_order(uuid);
drop function if exists public.fulfil_sponsor_order(uuid, text, integer, integer);
drop function if exists public.attach_sponsor_checkout(uuid, text);
drop function if exists public.create_sponsor_order(uuid, integer, integer, text[], text);
drop function if exists public.sponsor_price_pence(integer, integer);

-- Serving goes back to search-only, nearest first, no area rule.
CREATE OR REPLACE FUNCTION public.get_sponsored_results(_q text)
 RETURNS TABLE(id uuid, business_id uuid, business_handle text, venue_id uuid, venue_name text, venue_category text, distance_m double precision, venue_lat double precision, venue_lon double precision)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  _max integer := public.setting_numeric('max_sponsored_search_results', 2)::integer;
  _extra numeric := public.setting_numeric('sponsored_radius_extra_miles', 10);
begin
  return query
  with me as (
    select public._search_point(pr.search_center_enc, pr.search_location_enc) as centre,
           pr.search_radius_miles as radius
    from public.profiles pr where pr.id = auth.uid()
  ),
  hits as (
    select s.id, s.business_id, s.venue_id, v.name, v.category, v.lat, v.lon,
           extensions.st_distance(
             extensions.st_setsrid(extensions.st_makepoint(v.lon, v.lat), 4326)::extensions.geography,
             (select centre from me)) as dist
    from public.sponsored_search s
    join public.venues v on v.id = s.venue_id
    where s.status = 'active'
      and exists (select 1 from public.business_venues bv
                  where bv.business_id = s.business_id and bv.venue_id = s.venue_id and bv.verified)
      and now() >= s.starts_at and now() < s.ends_at
      and (select centre from me) is not null
      and coalesce(btrim(_q), '') <> ''
      and (
        exists (select 1 from unnest(s.keywords) kw where _q ilike '%' || kw || '%')
        or v.name ilike '%' || btrim(_q) || '%'
        or public.venue_category_group(v.category) = lower(btrim(_q))
        or coalesce(v.category, '') ilike '%' || btrim(_q) || '%'
      )
  ),
  chosen as (
    select h.* from hits h
    where h.dist <= ((select radius from me) + _extra) * 1609.34
    order by h.dist asc
    limit _max
  )
  select c.id, c.business_id, pr.handle, c.venue_id, c.name, c.category, c.dist,
         c.lat, c.lon
  from chosen c
  join public.profiles pr on pr.id = c.business_id;

  -- Count what was just served (same selection, same limits).
  update public.sponsored_search s
     set impressions = s.impressions + 1
   where s.id in (
     with me as (
       select public._search_point(pr.search_center_enc, pr.search_location_enc) as centre,
              pr.search_radius_miles as radius
       from public.profiles pr where pr.id = auth.uid()
     ),
     hits as (
       select s2.id,
              extensions.st_distance(
                extensions.st_setsrid(extensions.st_makepoint(v.lon, v.lat), 4326)::extensions.geography,
                (select centre from me)) as dist
       from public.sponsored_search s2
       join public.venues v on v.id = s2.venue_id
       where s2.status = 'active'
         and exists (select 1 from public.business_venues bv
                     where bv.business_id = s2.business_id and bv.venue_id = s2.venue_id and bv.verified)
         and now() >= s2.starts_at and now() < s2.ends_at
         and (select centre from me) is not null
         and coalesce(btrim(_q), '') <> ''
         and (
           exists (select 1 from unnest(s2.keywords) kw where _q ilike '%' || kw || '%')
           or v.name ilike '%' || btrim(_q) || '%'
           or public.venue_category_group(v.category) = lower(btrim(_q))
           or coalesce(v.category, '') ilike '%' || btrim(_q) || '%'
         )
     )
     select h.id from hits h
     where h.dist <= ((select radius from me) + _extra) * 1609.34
     order by h.dist asc
     limit _max
   );
end;
$function$
;
revoke all on function public.get_sponsored_results(text) from public, anon, authenticated;
grant execute on function public.get_sponsored_results(text) to authenticated, service_role;

alter table public.sponsored_search drop column if exists order_id;
drop table if exists public.sponsor_orders;
alter table public.sponsored_search drop column if exists radius_miles;

delete from public.platform_settings
 where key in ('sponsor_week_price_pence', 'sponsor_max_weeks', 'sponsor_browse_max',
               'sponsor_max_keywords', 'stripe_enabled');
