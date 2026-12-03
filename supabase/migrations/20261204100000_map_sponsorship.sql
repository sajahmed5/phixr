-- Promote on the map (Saj, 3 December): businesses buy a sponsored spot themselves.
--
-- What a business buys: one of its verified places shown as "Sponsored" to people
-- searching within 1, 5, 10 or 25 miles of THAT place, for 1-4 weeks. A New York pizza
-- place can never reach someone in Manchester: the searcher must be inside the area the
-- business paid for (and, as before, within their own radius plus a few miles).
--
-- Two ways to pay, one order record:
--   * the website (joinphixr.com/promote) with Stripe - the sponsor-checkout and
--     stripe-webhook functions;
--   * the app, with Apple / Google in-app purchase - iap-validate.
-- The app or the website only ever creates a PENDING order (create_sponsor_order). The
-- spot goes live only when the server has seen the payment (fulfil_sponsor_order,
-- service role only, once per payment reference).
--
-- Prices live in platform_settings (sponsor_week_price_pence) so they can change any time
-- without an app update. Apple and Google charge their own price points for the in-app
-- products, set in their consoles.
--
-- Serving (get_sponsored_results):
--   * searching: up to max_sponsored_search_results (2) matching places, as before;
--   * browsing the map with no search: up to sponsor_browse_max (1);
--   * when more businesses want the same spot than there is room, the one shown least
--     goes first, so they take turns;
--   * always labelled Sponsored in the app, with the real distance. Matching uses only
--     the search and the place - nothing about the person - so nobody is targeted
--     personally, under-18s included.
-- Buying is for business accounts (18+ by rule) and only for places they've verified.

set search_path = public, extensions;

-- ---------------------------------------------------------------------------
-- 1. Settings.
-- ---------------------------------------------------------------------------
insert into public.platform_settings (key, value, description, client_visible) values
  ('sponsor_week_price_pence', '{"1": 1500, "5": 2500, "10": 4000, "25": 7500}'::jsonb,
   'Promote on the map: price per week in pence for each area (miles around the place), web / Stripe.', true),
  ('sponsor_max_weeks', '4'::jsonb, 'Promote on the map: most weeks bought at once.', true),
  ('sponsor_browse_max', '1'::jsonb, 'Promote on the map: sponsored pins per screen while browsing (no search).', true),
  ('sponsor_max_keywords', '8'::jsonb, 'Promote on the map: most search words per sponsorship.', true),
  ('stripe_enabled', '0'::jsonb, 'Website payments with Stripe switched on (1) or off (0).', true)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 2. The area on a sponsored spot. Admin-made spots (fame-admin) leave it empty and
--    keep the old rule (within the searcher's radius plus a few miles).
-- ---------------------------------------------------------------------------
alter table public.sponsored_search
  add column radius_miles integer check (radius_miles in (1, 5, 10, 25));

-- ---------------------------------------------------------------------------
-- 3. Orders: one per purchase, whichever way it's paid.
-- ---------------------------------------------------------------------------
create table public.sponsor_orders (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.profiles (id) on delete cascade,
  venue_id      uuid not null references public.venues (id) on delete cascade,
  radius_miles  integer not null check (radius_miles in (1, 5, 10, 25)),
  weeks         integer not null check (weeks between 1 and 12),
  keywords      text[] not null default '{}',
  provider      text not null check (provider in ('stripe', 'apple', 'google')),
  -- The price we asked for (Stripe). In-app purchases are priced by the store.
  amount_pence  integer check (amount_pence >= 0),
  currency      text not null default 'gbp',
  status        text not null default 'pending'
                check (status in ('pending', 'paid', 'cancelled')),
  -- Stripe checkout session id, or the store's transaction id. One payment, one order.
  provider_ref  text unique,
  paid_amount_pence integer,
  sponsored_id  uuid references public.sponsored_search (id) on delete set null,
  created_at    timestamptz not null default now(),
  paid_at       timestamptz
);
create index sponsor_orders_business on public.sponsor_orders (business_id, created_at desc);
alter table public.sponsor_orders enable row level security;
-- A business can read its own orders; nobody can write them except through the functions below.
create policy sponsor_orders_own_select on public.sponsor_orders
  for select to authenticated using (business_id = auth.uid());
revoke all on table public.sponsor_orders from public, anon, authenticated;
grant select on public.sponsor_orders to authenticated;
-- The payment functions (iap-validate, stripe-webhook) and fame-admin read orders as the service role.
grant select, insert, update on public.sponsor_orders to service_role;

alter table public.sponsored_search
  add column order_id uuid references public.sponsor_orders (id) on delete set null;

-- ---------------------------------------------------------------------------
-- 4. Price.
-- ---------------------------------------------------------------------------
create or replace function public.sponsor_price_pence(_radius integer, _weeks integer)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select ((select value from public.platform_settings where key = 'sponsor_week_price_pence')
            ->> _radius::text)::integer * _weeks;
$$;
revoke all on function public.sponsor_price_pence(integer, integer) from public, anon, authenticated;
grant execute on function public.sponsor_price_pence(integer, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Start an order (app or website). Pending until the payment is seen.
-- ---------------------------------------------------------------------------
create or replace function public.create_sponsor_order(
  _venue_id uuid, _radius integer, _weeks integer, _keywords text[], _provider text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  _uid uuid := auth.uid();
  _max_weeks integer := public.setting_numeric('sponsor_max_weeks', 4)::integer;
  _max_words integer := public.setting_numeric('sponsor_max_keywords', 8)::integer;
  _words text[];
  _price integer;
  _id uuid;
begin
  if _uid is null then raise exception 'sponsor: sign in first' using errcode = '28000'; end if;
  perform public._require_business(_uid, 'Promotions');
  if public.is_minor(_uid) then
    raise exception 'sponsor: promotions are for over-18s' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.business_venues bv
                 where bv.business_id = _uid and bv.venue_id = _venue_id and bv.verified) then
    raise exception 'sponsor: only a place you have verified can be promoted' using errcode = 'P0001';
  end if;
  if _radius not in (1, 5, 10, 25) then raise exception 'sponsor: bad area' using errcode = '22023'; end if;
  if _weeks is null or _weeks < 1 or _weeks > _max_weeks then
    raise exception 'sponsor: weeks must be 1 to %', _max_weeks using errcode = '22023';
  end if;
  if _provider not in ('stripe', 'apple', 'google') then
    raise exception 'sponsor: bad provider' using errcode = '22023';
  end if;

  -- Search words: lower case, trimmed, 2-30 letters, no repeats, at most _max_words.
  select coalesce(array_agg(w order by first), '{}') into _words
  from (
    select w, min(ord) as first
    from unnest(coalesce(_keywords, '{}')) with ordinality as k(raw, ord)
    cross join lateral (select lower(btrim(k.raw)) as w) x
    where char_length(x.w) between 2 and 30
    group by w
    order by first
    limit _max_words
  ) z;

  _price := public.sponsor_price_pence(_radius, _weeks);
  if _price is null then raise exception 'sponsor: no price for that area' using errcode = 'P0001'; end if;

  insert into public.sponsor_orders (business_id, venue_id, radius_miles, weeks, keywords, provider, amount_pence)
  values (_uid, _venue_id, _radius, _weeks, _words, _provider,
          case when _provider = 'stripe' then _price else null end)
  returning id into _id;

  return jsonb_build_object('order_id', _id, 'amount_pence', _price, 'currency', 'gbp',
                            'weeks', _weeks, 'radius_miles', _radius, 'keywords', _words);
end;
$$;
revoke all on function public.create_sponsor_order(uuid, integer, integer, text[], text) from public, anon, authenticated;
grant execute on function public.create_sponsor_order(uuid, integer, integer, text[], text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Server only: note the Stripe checkout session against the order.
-- ---------------------------------------------------------------------------
create or replace function public.attach_sponsor_checkout(_order_id uuid, _session_id text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.sponsor_orders set provider_ref = _session_id
  where id = _order_id and status = 'pending' and provider = 'stripe';
$$;
revoke all on function public.attach_sponsor_checkout(uuid, text) from public, anon, authenticated;
grant execute on function public.attach_sponsor_checkout(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 7. Server only: the payment has been seen. Puts the spot live (after any spot the
--    business already has running for that place, so buying again extends it).
--    Safe to call twice for the same payment: the second call returns the same spot.
-- ---------------------------------------------------------------------------
create or replace function public.fulfil_sponsor_order(
  _order_id uuid, _provider_ref text, _paid_amount_pence integer, _weeks_paid integer)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  o public.sponsor_orders;
  _start timestamptz;
  _sid uuid;
begin
  select * into o from public.sponsor_orders where id = _order_id for update;
  if not found then raise exception 'sponsor: no such order' using errcode = 'P0002'; end if;
  if o.status = 'paid' then
    if o.provider_ref is distinct from _provider_ref then
      raise exception 'sponsor: order already paid by another payment' using errcode = 'P0001';
    end if;
    return o.sponsored_id;
  end if;
  if o.status <> 'pending' then raise exception 'sponsor: order was cancelled' using errcode = 'P0001'; end if;
  if _provider_ref is null or btrim(_provider_ref) = '' then
    raise exception 'sponsor: payment reference missing' using errcode = '22023';
  end if;
  if o.provider = 'stripe' and o.provider_ref is distinct from _provider_ref then
    raise exception 'sponsor: payment is for a different checkout' using errcode = 'P0001';
  end if;
  if o.provider = 'stripe' and _paid_amount_pence is distinct from o.amount_pence then
    raise exception 'sponsor: paid % but the order is %', _paid_amount_pence, o.amount_pence using errcode = 'P0001';
  end if;
  if o.provider = 'stripe' and _weeks_paid is distinct from o.weeks then
    raise exception 'sponsor: paid for % weeks but the order is %', _weeks_paid, o.weeks using errcode = 'P0001';
  end if;
  -- In the app the store charges per week and the buyer can change the number in the
  -- store's own sheet (Google), so the spot runs for the weeks the store says were paid.
  if o.provider <> 'stripe' then
    if _weeks_paid is null or _weeks_paid < 1 or _weeks_paid > 12 then
      raise exception 'sponsor: bad number of weeks paid' using errcode = '22023';
    end if;
    o.weeks := _weeks_paid;
  end if;

  select greatest(now(), coalesce(max(s.ends_at), now())) into _start
  from public.sponsored_search s
  where s.business_id = o.business_id and s.venue_id = o.venue_id
    and s.status = 'active' and s.ends_at > now();

  insert into public.sponsored_search
    (business_id, venue_id, keywords, status, starts_at, ends_at, radius_miles, order_id)
  values (o.business_id, o.venue_id, o.keywords, 'active', _start,
          _start + make_interval(days => 7 * o.weeks), o.radius_miles, o.id)
  returning id into _sid;

  update public.sponsor_orders
     set status = 'paid', weeks = o.weeks, provider_ref = _provider_ref, paid_amount_pence = _paid_amount_pence,
         sponsored_id = _sid, paid_at = now()
   where id = o.id;
  return _sid;
end;
$$;
revoke all on function public.fulfil_sponsor_order(uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.fulfil_sponsor_order(uuid, text, integer, integer) to service_role;

-- Server only: a checkout that was abandoned or expired.
create or replace function public.cancel_sponsor_order(_order_id uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.sponsor_orders set status = 'cancelled' where id = _order_id and status = 'pending';
$$;
revoke all on function public.cancel_sponsor_order(uuid) from public, anon, authenticated;
grant execute on function public.cancel_sponsor_order(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 8. The business's own spots, with how they're doing.
-- ---------------------------------------------------------------------------
create or replace function public.get_my_sponsorships()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'venue_id', s.venue_id, 'venue_name', v.name,
      'radius_miles', s.radius_miles, 'keywords', s.keywords,
      'starts_at', s.starts_at, 'ends_at', s.ends_at,
      'state', case when s.status <> 'active' or s.ends_at <= now() then 'ended'
                    when s.starts_at > now() then 'scheduled'
                    else 'running' end,
      'impressions', s.impressions, 'clicks', s.clicks,
      'paid_with', o.provider)
    order by s.ends_at desc), '[]'::jsonb)
  from public.sponsored_search s
  join public.venues v on v.id = s.venue_id
  left join public.sponsor_orders o on o.id = s.order_id
  where s.business_id = auth.uid();
$$;
revoke all on function public.get_my_sponsorships() from public, anon, authenticated;
grant execute on function public.get_my_sponsorships() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Serving: the area rule, browsing, and taking turns.
-- ---------------------------------------------------------------------------
create or replace function public.get_sponsored_results(_q text)
returns table (
  id uuid, business_id uuid, business_handle text, venue_id uuid,
  venue_name text, venue_category text, distance_m double precision,
  venue_lat double precision, venue_lon double precision
)
language plpgsql
volatile
security definer
set search_path = ''
as $fn$
declare
  _browse boolean := coalesce(btrim(_q), '') = '';
  _max integer := case when coalesce(btrim(_q), '') = ''
                       then public.setting_numeric('sponsor_browse_max', 1)::integer
                       else public.setting_numeric('max_sponsored_search_results', 2)::integer end;
  _extra numeric := public.setting_numeric('sponsored_radius_extra_miles', 10);
  _ids uuid[];
begin
  with me as (
    select public._search_point(pr.search_center_enc, pr.search_location_enc) as centre,
           pr.search_radius_miles as radius
    from public.profiles pr where pr.id = auth.uid()
  ),
  hits as (
    select s.id, s.impressions,
           extensions.st_distance(
             extensions.st_setsrid(extensions.st_makepoint(v.lon, v.lat), 4326)::extensions.geography,
             (select centre from me)) as dist,
           s.radius_miles
    from public.sponsored_search s
    join public.venues v on v.id = s.venue_id
    where s.status = 'active'
      and exists (select 1 from public.business_venues bv
                  where bv.business_id = s.business_id and bv.venue_id = s.venue_id and bv.verified)
      and now() >= s.starts_at and now() < s.ends_at
      and (select centre from me) is not null
      and (
        -- Browsing the map: only spots a business bought for an area.
        (_browse and s.radius_miles is not null)
        or (not _browse and (
          exists (select 1 from unnest(s.keywords) kw where _q ilike '%' || kw || '%')
          or v.name ilike '%' || btrim(_q) || '%'
          or public.venue_category_group(v.category) = lower(btrim(_q))
          or coalesce(v.category, '') ilike '%' || btrim(_q) || '%'
        ))
      )
  )
  select coalesce(array_agg(h.id order by h.impressions asc, h.dist asc), '{}') into _ids
  from (
    select h.* from hits h
    where h.dist <= ((select radius from me) + _extra) * 1609.34
      -- The searcher must be inside the area the business paid for.
      and (h.radius_miles is null or h.dist <= h.radius_miles * 1609.34)
    -- Taking turns: the spot shown least goes first.
    order by h.impressions asc, h.dist asc
    limit _max
  ) h;

  return query
  select s.id, s.business_id, pr.handle, s.venue_id, v.name, v.category,
         extensions.st_distance(
           extensions.st_setsrid(extensions.st_makepoint(v.lon, v.lat), 4326)::extensions.geography,
           (select public._search_point(p2.search_center_enc, p2.search_location_enc)
              from public.profiles p2 where p2.id = auth.uid())),
         v.lat, v.lon
  from unnest(_ids) with ordinality as u(sid, ord)
  join public.sponsored_search s on s.id = u.sid
  join public.venues v on v.id = s.venue_id
  join public.profiles pr on pr.id = s.business_id
  order by u.ord;

  -- Count what was just served.
  update public.sponsored_search s
     set impressions = s.impressions + 1
   where s.id = any (_ids);
end;
$fn$;
revoke all on function public.get_sponsored_results(text) from public, anon, authenticated;
grant execute on function public.get_sponsored_results(text) to authenticated, service_role;
