-- Rollback for 20261202000000_impression_boosts.
-- Restores the day-based boost functions (bodies from 20261125220000_boosts
-- and 20261125410000_iap), reverses the two text patches, then drops the
-- target column and the new settings. Functions first: they reference
-- target_impressions, so the column goes last.

set search_path = public, extensions;

drop function if exists pg_temp.patch(regprocedure, text, text);
drop function if exists pg_temp.patch(regprocedure, text, text, integer);
create function pg_temp.patch(_fn regprocedure, _was text, _now text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn);
begin
  if (length(_def) - length(replace(_def, _was, ''))) / length(_was) <> 1 then
    raise exception 'patch %: text not found exactly once', _fn;
  end if;
  execute replace(_def, _was, _now);
end $$;

-- 1. The deck serves on time alone again.
select pg_temp.patch('public.get_deck(integer, uuid[])',
  'where bo.status = ''active''
      and now() >= bo.starts_at and now() < bo.ends_at
      and (bo.target_impressions is null
           or bo.served_impressions < bo.target_impressions)',
  'where bo.status = ''active''
      and now() >= bo.starts_at and now() < bo.ends_at');

-- 2. Views ingest no longer ends boosts at a target.
select pg_temp.patch('public.record_view_events(jsonb)',
  '  -- Impression boosts (build 8): stop at the target.
  update public.boosts
     set status = ''ended'', ends_at = now()
   where status = ''active''
     and target_impressions is not null
     and served_impressions >= target_impressions;

  perform public._flag_bot_patterns(_uid);',
  '  perform public._flag_bot_patterns(_uid);');

-- 3. create_boost buys days again (body from 20261125220000_boosts).
drop function if exists public.create_boost(uuid, integer, text[], text, uuid[]);
create function public.create_boost(
  _post_id uuid,
  _days integer,
  _age_bands text[] default '{}',
  _region_label text default null,
  _tag_ids uuid[] default '{}'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  _uid uuid := auth.uid();
  _per_day integer := public.setting_numeric('boost_points_per_day', 100)::integer;
  _max_days integer := public.setting_numeric('boost_max_days', 7)::integer;
  _cost integer;
  _balance bigint;
  _id uuid;
begin
  if _uid is null then raise exception 'create_boost: not authenticated'; end if;
  if _days < 1 or _days > _max_days then
    raise exception 'create_boost: days must be between 1 and %', _max_days;
  end if;
  if exists (select 1 from public.profiles pr where pr.id = _uid and pr.age_band = 'minor') then
    raise exception 'create_boost: not available for under-18 accounts';
  end if;
  if not exists (
    select 1 from public.posts p
    where p.id = _post_id and p.user_id = _uid
      and p.visibility = 'public' and p.moderation_status = 'approved'
  ) then
    raise exception 'create_boost: post not eligible';
  end if;
  if exists (select 1 from public.boosts b
             where b.post_id = _post_id and b.status = 'active' and b.ends_at > now()) then
    raise exception 'create_boost: post already boosted';
  end if;
  if exists (select 1 from unnest(_age_bands) ab
             where ab not in ('18-24','25-34','35-44','45-54','55+')) then
    raise exception 'create_boost: bad age band';
  end if;

  _cost := _days * _per_day;
  select points_balance into _balance from public.profiles where id = _uid;
  if _balance < _cost then
    raise exception 'create_boost: not enough points (need %, have %)', _cost, _balance;
  end if;

  insert into public.boosts (post_id, owner_id, age_bands, region_label, tag_ids,
                             ends_at, days, points_cost)
  values (_post_id, _uid, coalesce(_age_bands, '{}'), nullif(btrim(coalesce(_region_label, '')), ''),
          coalesce(_tag_ids, '{}'), now() + make_interval(days => _days), _days, _cost)
  returning id into _id;

  perform public._award_to(_uid, -_cost, 'boost_purchase', 'boost', _id);
  return _id;
end;
$fn$;
revoke all on function public.create_boost(uuid, integer, text[], text, uuid[])
  from public, anon, authenticated;
grant execute on function public.create_boost(uuid, integer, text[], text, uuid[]) to authenticated;

-- 4. create_boost_from_iap buys days again (body from 20261125410000_iap).
drop function if exists public.create_boost_from_iap(uuid, uuid, integer, text[], text, uuid[], text, text, text, integer, text, jsonb);
create function public.create_boost_from_iap(
  _user_id uuid,
  _post_id uuid,
  _days integer,
  _age_bands text[],
  _region_label text,
  _tag_ids uuid[],
  _provider text,
  _transaction_id text,
  _product_id text,
  _amount_pence integer default null,
  _currency text default null,
  _raw jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $fn$
declare
  _max_days integer := public.setting_numeric('boost_max_days', 7)::integer;
  _id uuid;
begin
  if _provider not in ('apple', 'google') then
    raise exception 'create_boost_from_iap: bad provider';
  end if;
  if _days < 1 or _days > _max_days then
    raise exception 'create_boost_from_iap: days must be between 1 and %', _max_days;
  end if;
  if exists (select 1 from public.profiles pr where pr.id = _user_id and pr.age_band = 'minor') then
    raise exception 'create_boost_from_iap: not available for under-18 accounts';
  end if;
  if not exists (
    select 1 from public.posts p
    where p.id = _post_id and p.user_id = _user_id
      and p.visibility = 'public' and p.moderation_status = 'approved'
  ) then
    raise exception 'create_boost_from_iap: post not eligible';
  end if;
  if exists (select 1 from public.boosts b
             where b.post_id = _post_id and b.status = 'active' and b.ends_at > now()) then
    raise exception 'create_boost_from_iap: post already boosted';
  end if;
  if exists (select 1 from unnest(_age_bands) ab
             where ab not in ('18-24','25-34','35-44','45-54','55+')) then
    raise exception 'create_boost_from_iap: bad age band';
  end if;

  begin
    insert into public.iap_receipts (user_id, provider, product_id, transaction_id,
                                     amount_pence, currency, raw)
    values (_user_id, _provider, _product_id, _transaction_id, _amount_pence, _currency, _raw);
  exception when unique_violation then
    raise exception 'create_boost_from_iap: transaction already redeemed';
  end;

  insert into public.boosts (post_id, owner_id, age_bands, region_label, tag_ids,
                             ends_at, days, points_cost, money_pence, provider)
  values (_post_id, _user_id, coalesce(_age_bands, '{}'),
          nullif(btrim(coalesce(_region_label, '')), ''),
          coalesce(_tag_ids, '{}'), now() + make_interval(days => _days), _days,
          0, coalesce(_amount_pence, 0), _provider)
  returning id into _id;

  update public.iap_receipts set boost_id = _id where transaction_id = _transaction_id;
  return _id;
end;
$fn$;
revoke all on function public.create_boost_from_iap(uuid, uuid, integer, text[], text, uuid[], text, text, text, integer, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_boost_from_iap(uuid, uuid, integer, text[], text, uuid[], text, text, text, integer, text, jsonb)
  to service_role;

-- 5. Cron ends boosts on time alone (body from 20261125220000_boosts).
create or replace function public.end_expired_boosts()
returns void
language sql
security definer
set search_path = ''
as $fn$
  update public.boosts set status = 'ended'
  where status = 'active' and ends_at <= now();
$fn$;
revoke all on function public.end_expired_boosts() from public, anon, authenticated;

-- 6. cancel_boost whole-days refund only (body from 20261125220000_boosts).
create or replace function public.cancel_boost(_boost_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  _uid uuid := auth.uid();
  b public.boosts;
  _unused_days integer;
  _refund integer;
begin
  select * into b from public.boosts where id = _boost_id and owner_id = _uid;
  if not found then raise exception 'cancel_boost: not your boost'; end if;
  if b.status <> 'active' or b.ends_at <= now() then
    raise exception 'cancel_boost: boost is not running';
  end if;

  _unused_days := floor(extract(epoch from (b.ends_at - now())) / 86400.0)::integer;
  _refund := _unused_days * (b.points_cost / b.days);

  update public.boosts
     set status = 'cancelled', cancelled_at = now(), ends_at = now()
   where id = _boost_id;
  if _refund > 0 then
    perform public._award_to(_uid, _refund, 'boost_refund', 'boost', _boost_id);
  end if;
end;
$fn$;
revoke all on function public.cancel_boost(uuid) from public, anon, authenticated;
grant execute on function public.cancel_boost(uuid) to authenticated;

-- 7. get_my_boosts without the target column (body from 20261125220000_boosts).
drop function if exists public.get_my_boosts(integer);
create function public.get_my_boosts(_limit integer default 20)
returns table (
  id uuid, post_id uuid, status text, starts_at timestamptz, ends_at timestamptz,
  days integer, points_cost integer, age_bands text[], region_label text,
  served_impressions integer,
  window_views bigint, window_likes bigint, points_per_like numeric,
  thumbnail_url text, media_type text, caption text
)
language sql
stable
security definer
set search_path = ''
as $fn$
  select b.id, b.post_id, b.status, b.starts_at, b.ends_at, b.days, b.points_cost,
         b.age_bands, b.region_label, b.served_impressions,
         coalesce(w.views, 0), coalesce(w.likes, 0),
         case when coalesce(w.likes, 0) > 0
              then round(b.points_cost::numeric / w.likes, 1) end,
         p.thumbnail_url, p.media_type, p.caption
  from public.boosts b
  join public.posts p on p.id = b.post_id
  left join lateral (
    select sum(s.views) as views, sum(s.right_swipes) as likes
    from public.post_daily_stats s
    where s.post_id = b.post_id
      and s.day >= (b.starts_at at time zone 'Europe/London')::date
      and s.day <= (b.ends_at   at time zone 'Europe/London')::date
  ) w on true
  where b.owner_id = auth.uid()
  order by b.created_at desc
  limit greatest(_limit, 0);
$fn$;
revoke all on function public.get_my_boosts(integer) from public, anon, authenticated;
grant execute on function public.get_my_boosts(integer) to authenticated;

-- 8. Column and settings last (functions above no longer reference them).
alter table public.boosts drop column target_impressions;
delete from public.platform_settings
 where key in ('boost_points_per_1k', 'boost_max_impressions', 'boost_window_days');
