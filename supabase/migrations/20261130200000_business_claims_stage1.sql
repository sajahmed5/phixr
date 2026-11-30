-- ============================================================================
-- 20261130200000_business_claims_stage1
--
-- Business approval plan, stage 1 (Saj, 2026-11-30; docs/business-verification-plan.md).
-- A claim gives a business nothing public until it's approved:
--   * claim_place no longer creates or changes a place from the caller's values
--     (any business account could rename or move a place, or invent one). New
--     places are looked up and saved by the `places` edge function (action: claim).
--   * at most max_pending_claims (3) unapproved claims per business.
--   * BUSINESS badge / pin, automatic tagging and Local placement need an approved claim.
--   * pending claims are visible only to the business that made them.
--   * sponsored search needs an approved claim, when sold and when shown.
-- ============================================================================

insert into public.platform_settings (key, value, description, client_visible) values
  ('max_pending_claims', to_jsonb(3), 'How many places a business can have waiting for approval at once.', false)
on conflict (key) do nothing;

create or replace function public.claim_venue(_venue_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare _uid uuid := auth.uid();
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
  if exists (select 1 from public.business_venues bv
             where bv.business_id = _uid and bv.venue_id = _venue_id) then
    return;
  end if;
  if exists (select 1 from public.business_venues bv
             where bv.venue_id = _venue_id and bv.verified and bv.business_id <> _uid) then
    raise exception 'claim_venue: this venue is owned by a verified business';
  end if;
  if (select count(*) from public.business_venues bv
      where bv.business_id = _uid and not bv.verified)
     >= public.setting_numeric('max_pending_claims', 3) then
    raise exception 'claim_venue: too many pending claims';
  end if;
  insert into public.business_venues (business_id, venue_id)
  values (_uid, _venue_id)
  on conflict (business_id, venue_id) do nothing;
end;
$function$;

-- Kept for app versions that still call it: claims a place Phixr already has,
-- and ignores the name, category, address and position it is given.
create or replace function public.claim_place(_provider text, _provider_place_id text, _name text,
  _category text default null, _lat double precision default null, _lon double precision default null,
  _address text default null)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare _venue uuid;
begin
  select v.id into _venue from public.venues v
  where v.provider = coalesce(nullif(btrim(_provider), ''), 'google')
    and v.provider_place_id = _provider_place_id;
  if _venue is null then
    raise exception 'claim_place: unknown place, update the app';
  end if;
  perform public.claim_venue(_venue);
  return _venue;
end;
$function$;

-- The one definition of "this place belongs to an approved business".
create or replace function public.venue_has_business(_venue_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1 from public.business_venues bv
    join public.profiles pr on pr.id = bv.business_id
    where bv.venue_id = _venue_id and bv.verified
      and pr.account_status = 'active' and pr.account_type = 'business');
$function$;
revoke all on function public.venue_has_business(uuid) from public, anon;
grant execute on function public.venue_has_business(uuid) to authenticated, service_role;

-- Swap the unapproved checks inside the existing functions, leaving everything else
-- in them as it is. Each swap must match exactly as often as expected, or this fails.
do $do$
declare
  r record;
  _def text;
  _n integer;
begin
  for r in
    select * from (values
      ('get_map_pins', 'exists (select 1 from public.business_venues bv where bv.venue_id = v.id)',
        'public.venue_has_business(v.id)', 2),
      ('get_map_pins_in_view', 'exists (select 1 from public.business_venues bv where bv.venue_id = v.id)',
        'public.venue_has_business(v.id)', 2),
      ('get_post_places', 'exists (select 1 from public.business_venues bv where bv.venue_id = p.venue_id)',
        'public.venue_has_business(p.venue_id)', 1),
      ('search_posts_local', 'exists (select 1 from public.business_venues bv where bv.venue_id = p.venue_id)',
        'public.venue_has_business(p.venue_id)', 1),
      ('search_posts_local', 'where bv.business_id = p.user_id',
        'where bv.business_id = p.user_id and bv.verified', 2),
      ('tg_posts_business_venue', 'where bv.business_id = new.user_id',
        'where bv.business_id = new.user_id and bv.verified', 1),
      ('get_sponsored_results', 'where s.status = ''active''',
        'where s.status = ''active''
      and exists (select 1 from public.business_venues bv
                  where bv.business_id = s.business_id and bv.venue_id = s.venue_id and bv.verified)', 1),
      ('get_sponsored_results', 'where s2.status = ''active''',
        'where s2.status = ''active''
         and exists (select 1 from public.business_venues bv
                     where bv.business_id = s2.business_id and bv.venue_id = s2.venue_id and bv.verified)', 1)
    ) as t(fn, old, new, times)
  loop
    select pg_get_functiondef(p.oid) into strict _def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = r.fn;
    _n := (length(_def) - length(replace(_def, r.old, ''))) / length(r.old);
    if _n <> r.times then
      raise exception '%: expected % matches, found %', r.fn, r.times, _n;
    end if;
    execute replace(_def, r.old, r.new);
  end loop;
end;
$do$;

-- Sponsored search can only be sold on an approved claim.
create or replace function public.tg_sponsored_needs_approval()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if new.status = 'active' and not exists (
    select 1 from public.business_venues bv
    where bv.business_id = new.business_id and bv.venue_id = new.venue_id and bv.verified
  ) then
    raise exception 'sponsored_search: this business is not approved for this place';
  end if;
  return new;
end;
$function$;
drop trigger if exists sponsored_needs_approval on public.sponsored_search;
create trigger sponsored_needs_approval
  before insert or update of status, business_id, venue_id on public.sponsored_search
  for each row execute function public.tg_sponsored_needs_approval();

-- A pending claim is between the business and Phixr.
drop policy if exists business_venues_select on public.business_venues;
create policy business_venues_select on public.business_venues
  for select to authenticated
  using (verified or business_id = auth.uid());

-- Places are written by the server only (row security already refused these).
revoke insert, update, delete, truncate on public.venues from anon, authenticated;
