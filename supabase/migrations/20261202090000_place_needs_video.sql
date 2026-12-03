-- ============================================================================
-- 20261202090000_place_needs_video
--
-- A place is only approved on a walkthrough video (Saj, 2 December 2026).
--
-- "I'm here now" or a photo of the kitchen doesn't show that someone runs a place: a
-- customer or a worker could do either. So, like Google Business Profile, approving a
-- place now needs a live video recorded inside Phixr (one take, the five numbers said out
-- loud, outside then staff-only areas), finished uploading. A bill or lease is still
-- welcome but optional. Asking for more and rejecting need no video. Places already
-- approved stay approved.
--
-- Both ways a place gets approved change: a claim on a listed place
-- (decide_business_claim) and a place the business added itself (decide_business_place).
-- Their bodies are otherwise exactly as in 20261130280000 / 20261130250000.
-- ============================================================================

create function public._has_walkthrough_video(_user uuid, _subject text, _subject_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists (
    select 1 from public.proof_files f
    where f.user_id = _user and f.subject = _subject and f.subject_id = _subject_id
      and f.kind = 'video' and f.status = 'ready'
  );
$$;
revoke all on function public._has_walkthrough_video(uuid, text, uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.decide_business_claim(_business uuid, _venue uuid, _admin uuid, _decision text, _reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    -- 20261202090000: a place is only approved on a walkthrough video recorded in Phixr.
    if not public._has_walkthrough_video(_business, 'claim', _venue) then
      raise exception 'decide: needs a walkthrough video';
    end if;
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
    update public.posts set venue_id = null, location_fine = null where venue_id = _venue and user_id = _business;
    delete from public.business_venues where business_id = _business and venue_id = _venue;
    update public.venues set lat = null, lon = null, location_cell = null, address = null where id = _venue;
    update public.posts set location_fine = null where venue_id = _venue;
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
$function$;

CREATE OR REPLACE FUNCTION public.decide_business_place(_id uuid, _admin uuid, _decision text, _reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    -- 20261202090000: a place is only approved on a walkthrough video recorded in Phixr.
    if not public._has_walkthrough_video(_p.business_id, 'place', _p.id) then
      raise exception 'decide: needs a walkthrough video';
    end if;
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
$function$;
