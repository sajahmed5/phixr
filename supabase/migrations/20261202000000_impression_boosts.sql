-- Impression-based boosts (build 8, Saj's 2026-12-01 decision).
--
-- Boosts stop being sold by the day and are sold as impression packages:
-- every deck card is a real swipe decision, so "1,000 impressions" is an
-- honest unit (100 likes + 50 skips = 150 impressions). The six store
-- products (phixr.boost.mini/basic/standard/premium/business/maximum →
-- 1k/2k/5k/10k/25k/50k impressions) and the points path both buy a TARGET:
--   * the deck serves the boost only while served_impressions < target;
--   * served_impressions already counts REAL bot-gated views (ingest);
--   * ingest ends a boost the moment it reaches its target, and the
--     15-minute cron catches stragglers;
--   * a time window (boost_window_days, default 30) still backstops a boost
--     that never reaches its target, so nothing runs forever;
--   * cancelling refunds the unserved share of a points purchase.
-- Rows with target_impressions NULL are legacy day-based boosts and behave
-- exactly as before.
--
-- The target stays an honest TARGET, not a promise: with a small audience a
-- boost may hit its time window first (copy in the app says so).
--
-- APPLY WITH BUILD 8: create_boost/create_boost_from_iap change their named
-- parameters (_days → _impressions), so build 7's boost composer cannot buy
-- boosts once this is live. Pre-launch (Saj is the only tester) that is the
-- accepted trade for not keeping two purchase paths.

set search_path = public, extensions;

-- ---------------------------------------------------------------------------
-- 0. The usual text-patch helper (CLI runs all migrations in one session, so
--    earlier pg_temp helpers must be dropped first).
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 1. Settings.
-- ---------------------------------------------------------------------------
insert into public.platform_settings (key, value, description, client_visible) values
  ('boost_points_per_1k',    '100'::jsonb,   'Points cost per 1,000 boost impressions.', true),
  ('boost_max_impressions',  '50000'::jsonb, 'Largest impression package a boost can buy in one go.', true),
  ('boost_window_days',      '30'::jsonb,    'Time backstop for impression boosts: a boost that has not reached its target by then ends anyway.', false)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 2. The target column. NULL = legacy day-based boost.
-- ---------------------------------------------------------------------------
alter table public.boosts
  add column target_impressions integer check (target_impressions > 0);

-- ---------------------------------------------------------------------------
-- 3. create_boost now buys impressions (points path).
--    Parameter names change, so drop + create (OR REPLACE can't rename).
-- ---------------------------------------------------------------------------
drop function if exists public.create_boost(uuid, integer, text[], text, uuid[]);
create function public.create_boost(
  _post_id uuid,
  _impressions integer,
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
  _per_1k integer := public.setting_numeric('boost_points_per_1k', 100)::integer;
  _max integer := public.setting_numeric('boost_max_impressions', 50000)::integer;
  _window integer := greatest(public.setting_numeric('boost_window_days', 30)::integer, 1);
  _cost integer;
  _balance bigint;
  _id uuid;
begin
  if _uid is null then raise exception 'create_boost: not authenticated'; end if;
  if _impressions < 1000 or _impressions > _max then
    raise exception 'create_boost: impressions must be between 1000 and %', _max;
  end if;
  -- Under-18s can't buy boosts (brief 5B).
  if exists (select 1 from public.profiles pr where pr.id = _uid and pr.age_band = 'minor') then
    raise exception 'create_boost: not available for under-18 accounts';
  end if;
  -- Only your own public, approved posts. Group/followers posts can't be
  -- boosted (they are not deck material).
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
  -- All stored bands must be adult bands.
  if exists (select 1 from unnest(_age_bands) ab
             where ab not in ('18-24','25-34','35-44','45-54','55+')) then
    raise exception 'create_boost: bad age band';
  end if;

  _cost := ceil(_impressions::numeric * _per_1k / 1000.0)::integer;
  select points_balance into _balance from public.profiles where id = _uid;
  if _balance < _cost then
    raise exception 'create_boost: not enough points (need %, have %)', _cost, _balance;
  end if;

  insert into public.boosts (post_id, owner_id, age_bands, region_label, tag_ids,
                             ends_at, days, points_cost, target_impressions)
  values (_post_id, _uid, coalesce(_age_bands, '{}'), nullif(btrim(coalesce(_region_label, '')), ''),
          coalesce(_tag_ids, '{}'), now() + make_interval(days => _window), _window, _cost,
          _impressions)
  returning id into _id;

  perform public._award_to(_uid, -_cost, 'boost_purchase', 'boost', _id);
  return _id;
end;
$fn$;
revoke all on function public.create_boost(uuid, integer, text[], text, uuid[])
  from public, anon, authenticated;
grant execute on function public.create_boost(uuid, integer, text[], text, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. create_boost_from_iap: the money twin follows (SERVICE ROLE ONLY, only
--    reachable through the receipt-validated iap-validate edge function).
-- ---------------------------------------------------------------------------
drop function if exists public.create_boost_from_iap(uuid, uuid, integer, text[], text, uuid[], text, text, text, integer, text, jsonb);
create function public.create_boost_from_iap(
  _user_id uuid,
  _post_id uuid,
  _impressions integer,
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
  _max integer := public.setting_numeric('boost_max_impressions', 50000)::integer;
  _window integer := greatest(public.setting_numeric('boost_window_days', 30)::integer, 1);
  _id uuid;
begin
  if _provider not in ('apple', 'google') then
    raise exception 'create_boost_from_iap: bad provider';
  end if;
  if _impressions < 1000 or _impressions > _max then
    raise exception 'create_boost_from_iap: impressions must be between 1000 and %', _max;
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

  -- Replay protection: one boost per store transaction, atomically.
  begin
    insert into public.iap_receipts (user_id, provider, product_id, transaction_id,
                                     amount_pence, currency, raw)
    values (_user_id, _provider, _product_id, _transaction_id, _amount_pence, _currency, _raw);
  exception when unique_violation then
    raise exception 'create_boost_from_iap: transaction already redeemed';
  end;

  insert into public.boosts (post_id, owner_id, age_bands, region_label, tag_ids,
                             ends_at, days, points_cost, money_pence, provider,
                             target_impressions)
  values (_post_id, _user_id, coalesce(_age_bands, '{}'),
          nullif(btrim(coalesce(_region_label, '')), ''),
          coalesce(_tag_ids, '{}'), now() + make_interval(days => _window), _window,
          0, coalesce(_amount_pence, 0), _provider, _impressions)
  returning id into _id;

  update public.iap_receipts set boost_id = _id where transaction_id = _transaction_id;
  return _id;
end;
$fn$;
revoke all on function public.create_boost_from_iap(uuid, uuid, integer, text[], text, uuid[], text, text, text, integer, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_boost_from_iap(uuid, uuid, integer, text[], text, uuid[], text, text, text, integer, text, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------
-- 5. The deck stops serving a boost once it reaches its target (legacy
--    day-based rows, target NULL, keep serving on time alone).
-- ---------------------------------------------------------------------------
select pg_temp.patch('public.get_deck(integer, uuid[])',
  'where bo.status = ''active''
      and now() >= bo.starts_at and now() < bo.ends_at',
  'where bo.status = ''active''
      and now() >= bo.starts_at and now() < bo.ends_at
      and (bo.target_impressions is null
           or bo.served_impressions < bo.target_impressions)');

-- ---------------------------------------------------------------------------
-- 6. Views ingest ends a boost the moment its counter reaches the target.
--    (A separate statement, not a CTE: the same boost row is already updated
--    by the serving-counter CTE in the same statement, and Postgres does not
--    apply two updates to one row in one statement.)
-- ---------------------------------------------------------------------------
select pg_temp.patch('public.record_view_events(jsonb)',
  '  perform public._flag_bot_patterns(_uid);',
  '  -- Impression boosts (build 8): stop at the target.
  update public.boosts
     set status = ''ended'', ends_at = now()
   where status = ''active''
     and target_impressions is not null
     and served_impressions >= target_impressions;

  perform public._flag_bot_patterns(_uid);');

-- ---------------------------------------------------------------------------
-- 7. The 15-minute cron also catches target-reached stragglers.
-- ---------------------------------------------------------------------------
create or replace function public.end_expired_boosts()
returns void
language sql
security definer
set search_path = ''
as $fn$
  update public.boosts set status = 'ended'
  where status = 'active'
    and (ends_at <= now()
         or (target_impressions is not null
             and served_impressions >= target_impressions));
$fn$;
revoke all on function public.end_expired_boosts() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. Cancelling an impression boost refunds the UNSERVED share of a points
--    purchase (money purchases refund through Apple/Google, never here).
--    Legacy day-based boosts keep the whole-days refund.
-- ---------------------------------------------------------------------------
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

  if b.target_impressions is not null then
    -- Unserved share of the points price, rounded down. IAP boosts have
    -- points_cost 0, so this is naturally 0 for them.
    _refund := floor(b.points_cost::numeric
                     * greatest(b.target_impressions - b.served_impressions, 0)
                     / b.target_impressions)::integer;
  else
    _unused_days := floor(extract(epoch from (b.ends_at - now())) / 86400.0)::integer;
    _refund := _unused_days * (b.points_cost / b.days);
  end if;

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

-- ---------------------------------------------------------------------------
-- 9. get_my_boosts reports the target and how much of it has served.
--    (Return type changes → drop + create.)
-- ---------------------------------------------------------------------------
drop function if exists public.get_my_boosts(integer);
create function public.get_my_boosts(_limit integer default 20)
returns table (
  id uuid, post_id uuid, status text, starts_at timestamptz, ends_at timestamptz,
  days integer, points_cost integer, age_bands text[], region_label text,
  served_impressions integer, target_impressions integer,
  window_views bigint, window_likes bigint, points_per_like numeric,
  thumbnail_url text, media_type text, caption text
)
language sql
stable
security definer
set search_path = ''
as $fn$
  select b.id, b.post_id, b.status, b.starts_at, b.ends_at, b.days, b.points_cost,
         b.age_bands, b.region_label, b.served_impressions, b.target_impressions,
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
