-- ============================================================================
-- 20261130250000_business_places
--
-- Business approval plan, screens 4 to 6 (docs/business-verification-plan.md):
--   * Claims of listed places get a review status and a reason, not just
--     approved or not.
--   * business_places: "Add my place", for places Google and Apple don't list.
--     Private. Only approval creates the public venue (provider 'phixr').
--   * Claims and added places share one limit (max_pending_claims).
--   * Approved places show on the map with no photos yet, and Phixr-approved
--     places can be picked when posting.
--   * A business that goes to its customers is never tagged automatically.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Claims: where each one is, and why
-- ---------------------------------------------------------------------------
alter table public.business_venues
  add column review_status text not null default 'waiting'
    check (review_status in ('waiting', 'more_info', 'approved', 'rejected')),
  add column review_reason text check (char_length(review_reason) <= 1000);
update public.business_venues set review_status = 'approved' where verified;

-- What an added place is: shown on its page. Null for Google and Apple places.
alter table public.venues
  add column place_kind text check (place_kind in ('office', 'open', 'opening_soon'));

-- ---------------------------------------------------------------------------
-- Added places (private)
-- ---------------------------------------------------------------------------
create table public.business_places (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references public.profiles(id) on delete cascade,
  name           text not null check (char_length(name) between 1 and 80),
  address        text not null check (char_length(address) between 5 and 200),
  lat            double precision not null check (lat between -90 and 90),
  lon            double precision not null check (lon between -180 and 180),
  kind           text not null check (kind in ('office', 'open', 'opening_soon')),
  category_group text not null default 'other'
                 check (category_group in ('food', 'drink', 'shops', 'todo', 'other')),
  status         text not null default 'waiting'
                 check (status in ('waiting', 'more_info', 'approved', 'rejected')),
  reason         text check (char_length(reason) <= 1000),
  venue_id       uuid references public.venues(id) on delete set null,
  decided_at     timestamptz,
  decided_by     uuid,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index business_places_business_idx on public.business_places (business_id);
create index business_places_status_idx on public.business_places (status, created_at);
create index business_places_venue_idx on public.business_places (venue_id);
alter table public.business_places enable row level security;
revoke all on public.business_places from anon, authenticated;
grant select, insert, update, delete on public.business_places to service_role;

-- ---------------------------------------------------------------------------
-- The shared limit
-- ---------------------------------------------------------------------------
create function public._pending_place_count(_uid uuid)
returns bigint
language sql
stable
security definer
set search_path to ''
as $$
  select (select count(*) from public.business_venues bv
          where bv.business_id = _uid and not bv.verified and bv.review_status <> 'rejected')
       + (select count(*) from public.business_places bp
          where bp.business_id = _uid and bp.status in ('waiting', 'more_info'));
$$;
revoke all on function public._pending_place_count(uuid) from public, anon, authenticated;

create or replace function public.claim_venue(_venue_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _was text;
begin
  if not exists (select 1 from public.profiles pr
                 where pr.id = _uid and pr.account_type = 'business' and pr.account_status = 'active') then
    raise exception 'claim_venue: switch to a business account first';
  end if;
  if not exists (select 1 from public.venues v where v.id = _venue_id) then
    raise exception 'claim_venue: unknown venue';
  end if;
  -- One claim at a time per business, so two taps can't both pass the limit.
  perform pg_advisory_xact_lock(hashtext('claim_venue:' || _uid::text));
  select bv.review_status into _was from public.business_venues bv
  where bv.business_id = _uid and bv.venue_id = _venue_id;
  -- Already claimed. Only a rejected one can be asked for again.
  if found and _was <> 'rejected' then
    return;
  end if;
  if exists (select 1 from public.business_venues bv
             where bv.venue_id = _venue_id and bv.verified and bv.business_id <> _uid) then
    raise exception 'claim_venue: this venue is owned by a verified business';
  end if;
  if public._pending_place_count(_uid) >= public.setting_numeric('max_pending_claims', 3) then
    raise exception 'claim_venue: too many pending claims';
  end if;
  insert into public.business_venues (business_id, venue_id)
  values (_uid, _venue_id)
  on conflict (business_id, venue_id)
  do update set review_status = 'waiting', review_reason = null, created_at = now();
end;
$$;

-- ---------------------------------------------------------------------------
-- The business's own places
-- ---------------------------------------------------------------------------
create function public.get_my_business_places()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(jsonb_agg(x.j order by x.at desc), '[]'::jsonb) from (
    select bv.created_at as at, jsonb_build_object(
      'source', 'claim', 'id', v.id, 'name', v.name, 'address', v.address,
      'lat', v.lat, 'lon', v.lon, 'kind', v.place_kind, 'category_group', null,
      'status', case when bv.verified then 'approved'
                     when bv.review_status = 'approved' then 'waiting'
                     else bv.review_status end,
      'reason', case when bv.verified then null else bv.review_reason end) as j
    from public.business_venues bv
    join public.venues v on v.id = bv.venue_id
    where bv.business_id = auth.uid()
    union all
    select bp.created_at, jsonb_build_object(
      'source', 'added', 'id', bp.id, 'name', bp.name, 'address', bp.address,
      'lat', bp.lat, 'lon', bp.lon, 'kind', bp.kind, 'category_group', bp.category_group,
      'status', bp.status, 'reason', bp.reason)
    from public.business_places bp
    where bp.business_id = auth.uid() and bp.status <> 'approved'
  ) x;
$$;

-- Add a place, or change one that isn't approved yet (which sends it again).
create function public.save_business_place(_id uuid, _fields jsonb)
returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid  uuid := auth.uid();
  _was  text;
  _name text := btrim(regexp_replace(coalesce(_fields ->> 'name', ''), '\s+', ' ', 'g'));
  _addr text := btrim(regexp_replace(coalesce(_fields ->> 'address', ''), '\s+', ' ', 'g'));
  _lat  double precision;
  _lon  double precision;
  _out  uuid;
begin
  if not exists (select 1 from public.profiles p
                 where p.id = _uid and p.account_type = 'business' and p.account_status = 'active') then
    raise exception 'business_place: not a business account';
  end if;
  if (_fields ->> 'not_home') is distinct from 'true' then
    raise exception 'business_place: not for homes';
  end if;
  if char_length(_name) not between 1 and 80 then raise exception 'business_place: missing name'; end if;
  if char_length(_addr) not between 5 and 200 then raise exception 'business_place: missing address'; end if;
  if coalesce(_fields ->> 'kind', '') not in ('office', 'open', 'opening_soon') then
    raise exception 'business_place: missing kind';
  end if;
  if coalesce(_fields ->> 'category_group', 'other') not in ('food', 'drink', 'shops', 'todo', 'other') then
    raise exception 'business_place: bad type';
  end if;
  if jsonb_typeof(_fields -> 'lat') is distinct from 'number' or jsonb_typeof(_fields -> 'lon') is distinct from 'number' then
    raise exception 'business_place: missing pin';
  end if;
  _lat := (_fields ->> 'lat')::double precision;
  _lon := (_fields ->> 'lon')::double precision;
  if abs(_lat) > 90 or abs(_lon) > 180 or (_lat = 0 and _lon = 0) then
    raise exception 'business_place: missing pin';
  end if;

  perform pg_advisory_xact_lock(hashtext('claim_venue:' || _uid::text));
  if _id is not null then
    select bp.status into _was from public.business_places bp
    where bp.id = _id and bp.business_id = _uid for update;
    if _was is null or _was = 'approved' then
      raise exception 'business_place: can''t be changed';
    end if;
  end if;
  -- A new one, or a rejected one asked for again, needs a free slot.
  if (_was is null or _was = 'rejected')
     and public._pending_place_count(_uid) >= public.setting_numeric('max_pending_claims', 3) then
    raise exception 'business_place: too many pending';
  end if;

  if _id is null then
    insert into public.business_places (business_id, name, address, lat, lon, kind, category_group)
    values (_uid, _name, _addr, _lat, _lon, _fields ->> 'kind', coalesce(_fields ->> 'category_group', 'other'))
    returning id into _out;
  else
    update public.business_places set
      name = _name, address = _addr, lat = _lat, lon = _lon, kind = _fields ->> 'kind',
      category_group = coalesce(_fields ->> 'category_group', 'other'),
      status = 'waiting', reason = null, updated_at = now()
    where id = _id
    returning id into _out;
  end if;
  return _out;
end;
$$;

create function public.remove_business_place(_id uuid)
returns void
language sql
security definer
set search_path to ''
as $$
  delete from public.business_places
  where id = _id and business_id = auth.uid() and status <> 'approved';
$$;

-- "Opening soon" has opened. Only its approved owner, only for an added place.
create function public.open_business_place(_venue_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  update public.venues v set place_kind = 'open', updated_at = now()
  where v.id = _venue_id and v.provider = 'phixr' and v.place_kind = 'opening_soon'
    and exists (select 1 from public.business_venues bv
                where bv.venue_id = v.id and bv.business_id = auth.uid() and bv.verified);
  if not found then raise exception 'business_place: can''t be changed'; end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- An added place goes with its owner: nobody else ever vouched for it
-- ---------------------------------------------------------------------------
create function public.tg_phixr_venue_cleanup()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if exists (select 1 from public.venues v where v.id = old.venue_id and v.provider = 'phixr')
     and not exists (select 1 from public.business_venues bv where bv.venue_id = old.venue_id) then
    if exists (select 1 from public.posts p where p.venue_id = old.venue_id) then
      -- People's photos are there: keep the name they tagged, drop the address.
      update public.venues set address = null, place_kind = null where id = old.venue_id;
    else
      delete from public.venues where id = old.venue_id;
    end if;
  end if;
  return null;
end;
$$;
create trigger business_venues_phixr_cleanup after delete on public.business_venues
  for each row execute function public.tg_phixr_venue_cleanup();

create or replace function public.unclaim_venue(_venue_id uuid)
returns void
language sql
security definer
set search_path to ''
as $$
  delete from public.business_places where business_id = auth.uid() and venue_id = _venue_id;
  delete from public.business_venues where business_id = auth.uid() and venue_id = _venue_id;
$$;

-- ---------------------------------------------------------------------------
-- Staff decisions. Service role only; the portal checks who may decide.
-- The notification reuses kind 'business_application' so the push wording and
-- older app versions already handle it.
-- ---------------------------------------------------------------------------
create function public._notify_business_place(_business uuid, _decision text, _name text, _reason text)
returns void
language sql
security definer
set search_path to ''
as $$
  insert into public.notifications (user_id, type, payload)
  values (_business, 'moderation', jsonb_build_object(
    'kind', 'business_application', 'about', 'place', 'decision', _decision,
    'message', case _decision
      when 'approved'  then _name || ' is approved on Phixr.'
      when 'more_info' then 'We need a bit more to approve ' || _name || ': ' || _reason
      when 'rejected'  then _name || ' wasn’t approved: ' || _reason
      else 'Approval of ' || _name || ' was removed: ' || _reason end));
$$;
revoke all on function public._notify_business_place(uuid, text, text, text) from public, anon, authenticated;

create function public.decide_business_claim(
  _business uuid, _venue uuid, _admin uuid, _decision text, _reason text default null)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  _bv   public.business_venues;
  _name text;
  _prov text;
  _r    text := nullif(btrim(coalesce(_reason, '')), '');
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then raise exception 'decide: not staff'; end if;
  if _business = _admin then raise exception 'decide: your own place'; end if;
  select * into _bv from public.business_venues bv
  where bv.business_id = _business and bv.venue_id = _venue for update;
  if _bv.business_id is null then raise exception 'decide: not found'; end if;
  select v.name, v.provider into _name, _prov from public.venues v where v.id = _venue;
  if _decision not in ('approved', 'more_info', 'rejected', 'withdrawn')
     or (_decision = 'withdrawn') is distinct from _bv.verified then
    raise exception 'decide: can''t set % from %', _decision, case when _bv.verified then 'approved' else _bv.review_status end;
  end if;
  if _decision <> 'approved' and _r is null then raise exception 'decide: give a reason'; end if;

  if _decision = 'approved' then
    if not exists (select 1 from public.profiles p where p.id = _business
                   and p.account_type = 'business' and p.account_status = 'active') then
      raise exception 'decide: not an active business account';
    end if;
    -- Two approvals of one place at once can't both pass.
    perform 1 from public.venues v where v.id = _venue for update;
    if exists (select 1 from public.business_venues o
               where o.venue_id = _venue and o.verified and o.business_id <> _business) then
      raise exception 'decide: another business already has this place';
    end if;
    update public.business_venues set verified = true, verification_method = 'manual', verified_at = now(),
      verified_by = _admin, review_status = 'approved', review_reason = null
    where business_id = _business and venue_id = _venue;
  elsif _decision = 'withdrawn' and _prov = 'phixr' then
    -- Back to a private application, with the reason; the public place goes.
    update public.business_places set status = 'rejected', reason = _r, decided_at = now(), decided_by = _admin
    where business_id = _business and venue_id = _venue;
    delete from public.business_venues where business_id = _business and venue_id = _venue;
  else
    update public.business_venues set verified = false, verification_method = null, verified_at = null,
      verified_by = null, review_status = case when _decision = 'more_info' then 'more_info' else 'rejected' end,
      review_reason = _r
    where business_id = _business and venue_id = _venue;
  end if;
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id, reason, metadata)
  values (_admin, 'business_claim_' || _decision, 'business_venue', _venue, _business, _r, jsonb_build_object('name', _name));
  perform public._notify_business_place(_business, _decision, coalesce(_name, 'Your place'), _r);
end;
$$;

create function public.decide_business_place(_id uuid, _admin uuid, _decision text, _reason text default null)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  _p     public.business_places;
  _r     text := nullif(btrim(coalesce(_reason, '')), '');
  _venue uuid;
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then raise exception 'decide: not staff'; end if;
  select * into _p from public.business_places where id = _id for update;
  if _p.id is null then raise exception 'decide: not found'; end if;
  if _p.business_id = _admin then raise exception 'decide: your own place'; end if;
  if _decision not in ('approved', 'more_info', 'rejected') or _p.status not in ('waiting', 'more_info') then
    raise exception 'decide: can''t set % from %', _decision, _p.status;
  end if;
  if _decision <> 'approved' and _r is null then raise exception 'decide: give a reason'; end if;

  if _decision = 'approved' then
    if not exists (select 1 from public.profiles p where p.id = _p.business_id
                   and p.account_type = 'business' and p.account_status = 'active') then
      raise exception 'decide: not an active business account';
    end if;
    -- Nobody lists this place but the business, so the company must be approved first.
    if not exists (select 1 from public.business_applications a
                   where a.business_id = _p.business_id and a.status = 'approved') then
      raise exception 'decide: approve the company first';
    end if;
    insert into public.venues (provider, provider_place_id, name, category, lat, lon, address, location_cell, place_kind)
    values ('phixr', _p.id::text, _p.name,
      case _p.category_group when 'food' then 'restaurant' when 'drink' then 'bar' when 'shops' then 'store'
                             when 'todo' then 'tourist_attraction' else 'point_of_interest' end,
      _p.lat, _p.lon, _p.address,
      'gh5:' || extensions.st_geohash(extensions.st_setsrid(extensions.st_makepoint(_p.lon, _p.lat), 4326), 5),
      _p.kind)
    on conflict (provider, provider_place_id) do update set
      name = excluded.name, category = excluded.category, lat = excluded.lat, lon = excluded.lon,
      address = excluded.address, location_cell = excluded.location_cell, place_kind = excluded.place_kind,
      updated_at = now()
    returning id into _venue;
    insert into public.business_venues (business_id, venue_id, verified, verification_method, verified_at, verified_by, review_status)
    values (_p.business_id, _venue, true, 'manual', now(), _admin, 'approved')
    on conflict (business_id, venue_id) do update set verified = true, verification_method = 'manual',
      verified_at = now(), verified_by = _admin, review_status = 'approved', review_reason = null;
  end if;
  update public.business_places set status = _decision, reason = _r, venue_id = coalesce(_venue, venue_id),
    decided_at = now(), decided_by = _admin, updated_at = now()
  where id = _id;
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id, reason, metadata)
  values (_admin, 'business_place_' || _decision, 'business_place', _id, _p.business_id, _r, jsonb_build_object('name', _p.name));
  perform public._notify_business_place(_p.business_id, _decision, _p.name, _r);
end;
$$;

-- For the reviewer: what's already near an added place, or has its name nearby.
create function public.similar_places(_id uuid)
returns table (source text, name text, address text, distance_m double precision, owner_handle text)
language sql
stable
security definer
set search_path to ''
as $$
  with me as (
    select bp.*, extensions.st_setsrid(extensions.st_makepoint(bp.lon, bp.lat), 4326)::extensions.geography as g,
           lower(regexp_replace(bp.name, '[^[:alnum:]]', '', 'g')) as norm
    from public.business_places bp where bp.id = _id
  ),
  cands as (
    select v.provider as source, v.name, v.address, v.lat, v.lon,
           (select p.handle from public.business_venues bv join public.profiles p on p.id = bv.business_id
            where bv.venue_id = v.id and bv.verified limit 1) as owner_handle
    from public.venues v, me
    where v.lat between me.lat - 0.02 and me.lat + 0.02 and v.lon between me.lon - 0.035 and me.lon + 0.035
      and v.id is distinct from me.venue_id
    union all
    select 'added', o.name, o.address, o.lat, o.lon, p.handle
    from public.business_places o join public.profiles p on p.id = o.business_id, me
    where o.id <> me.id and o.status in ('waiting', 'more_info')
      and o.lat between me.lat - 0.02 and me.lat + 0.02 and o.lon between me.lon - 0.035 and me.lon + 0.035
  ),
  d as (
    select c.*, extensions.st_distance(
        extensions.st_setsrid(extensions.st_makepoint(c.lon, c.lat), 4326)::extensions.geography, me.g) as dist,
      lower(regexp_replace(c.name, '[^[:alnum:]]', '', 'g')) as norm, me.norm as my_norm
    from cands c, me
  )
  select d.source, d.name, d.address, d.dist, d.owner_handle from d
  where d.dist <= 100 or (d.norm <> '' and (d.norm like '%' || d.my_norm || '%' or d.my_norm like '%' || d.norm || '%'))
  order by d.dist limit 15;
$$;

-- ---------------------------------------------------------------------------
-- Map and photo picker
-- ---------------------------------------------------------------------------
-- Approved places in the area shown. The app adds those that have no photo pin.
create function public.get_business_pins(
  _north double precision, _south double precision, _east double precision, _west double precision,
  _q text default null, _category text default null)
returns table (id uuid, name text, category_group text, lat double precision, lon double precision)
language sql
stable
security definer
set search_path to ''
as $$
  select v.id, v.name, public.venue_category_group(v.category), v.lat, v.lon
  from public.business_venues bv
  join public.venues v on v.id = bv.venue_id
  join public.profiles p on p.id = bv.business_id
  where bv.verified and p.account_status = 'active' and p.account_type = 'business'
    and v.lat between _south and _north
    and (case when _west > _east then v.lon >= _west or v.lon <= _east else v.lon between _west and _east end)
    and (_category is null or public.venue_category_group(v.category) = _category)
    and (coalesce(btrim(_q), '') = '' or position(lower(btrim(_q)) in lower(v.name)) > 0)
    and not public.is_blocked_with(p.id)
  order by bv.verified_at desc nulls last
  limit 100;
$$;

-- Approved places Google and Apple don't list, for the photo picker.
create function public.search_phixr_places(_lat double precision, _lon double precision, _q text default null)
returns table (id uuid, name text, address text, category text, lat double precision, lon double precision, distance_m double precision)
language sql
stable
security definer
set search_path to ''
as $$
  select v.id, v.name, v.address, v.category, v.lat, v.lon, d.m
  from public.venues v
  cross join lateral (select extensions.st_distance(
    extensions.st_setsrid(extensions.st_makepoint(v.lon, v.lat), 4326)::extensions.geography,
    extensions.st_setsrid(extensions.st_makepoint(_lon, _lat), 4326)::extensions.geography) as m) d
  where v.provider = 'phixr'
    and not public.is_minor(auth.uid())
    and exists (select 1 from public.business_venues bv join public.profiles p on p.id = bv.business_id
                where bv.venue_id = v.id and bv.verified and p.account_status = 'active'
                  and p.account_type = 'business' and not public.is_blocked_with(p.id))
    and case when coalesce(btrim(_q), '') = '' then d.m <= 1000
             else position(lower(btrim(_q)) in lower(v.name)) > 0 end
  order by d.m limit 10;
$$;

-- A business that goes to its customers posts from people's homes: never tag it.
create or replace function public.tg_posts_business_venue()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare _only_venue uuid;
begin
  if new.venue_id is null and exists (
    select 1 from public.profiles pr
    where pr.id = new.user_id and pr.account_type = 'business'
  ) and not exists (
    select 1 from public.business_applications a
    where a.business_id = new.user_id and 'goes_to_customers' = any(a.works)
  ) then
    select case when count(*) = 1 then min(venue_id::text)::uuid end into _only_venue
    from public.business_venues bv where bv.business_id = new.user_id and bv.verified;
    if _only_venue is not null then
      new.venue_id := _only_venue;
    end if;
  end if;
  return new;
end;
$$;

-- Going back to personal also drops added places.
create or replace function public.set_account_type(_type text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare _uid uuid := auth.uid();
begin
  if _type not in ('personal', 'business') then
    raise exception 'set_account_type: bad type';
  end if;
  if _type = 'business' and exists (
    select 1 from public.profiles pr where pr.id = _uid and pr.age_band = 'minor'
  ) then
    raise exception 'set_account_type: business accounts are 18+';
  end if;
  update public.profiles set account_type = _type where id = _uid;
  if _type = 'personal' then
    delete from public.business_places where business_id = _uid;
    delete from public.business_venues where business_id = _uid;
    with w as (
      update public.business_applications set status = 'withdrawn', updated_at = now()
      where business_id = _uid and status in ('submitted', 'more_info', 'approved') returning id)
    insert into public.business_application_events (application_id, actor, kind, message)
    select id, _uid, 'withdrawn', 'Switched to a personal account' from w;
  end if;
end;
$$;

revoke all on function public.get_my_business_places(), public.save_business_place(uuid, jsonb),
  public.remove_business_place(uuid), public.open_business_place(uuid),
  public.get_business_pins(double precision, double precision, double precision, double precision, text, text),
  public.search_phixr_places(double precision, double precision, text) from public, anon;
grant execute on function public.get_my_business_places(), public.save_business_place(uuid, jsonb),
  public.remove_business_place(uuid), public.open_business_place(uuid),
  public.get_business_pins(double precision, double precision, double precision, double precision, text, text),
  public.search_phixr_places(double precision, double precision, text) to authenticated, service_role;
revoke all on function public.decide_business_claim(uuid, uuid, uuid, text, text),
  public.decide_business_place(uuid, uuid, text, text), public.similar_places(uuid),
  public.tg_phixr_venue_cleanup() from public, anon, authenticated;
grant execute on function public.decide_business_claim(uuid, uuid, uuid, text, text),
  public.decide_business_place(uuid, uuid, text, text), public.similar_places(uuid) to service_role;
