-- Timings for the hot read paths against the seeded load-test population
-- (scripts/seed-load-test.js). Local / branch only, like the seed itself.
--
--   docker exec -i supabase_db_phixr psql -U postgres -d postgres -f - \
--     < scripts/measure-load-test.sql
--
-- Samples 20 random seeded adults and times each RPC 3x per user, exactly as
-- the app calls it (authenticated role + JWT claims), then reports p50 / p95.

create temp table _timings (fn text, ms double precision);
grant insert on _timings to authenticated;

do $$
declare
  _u record; _t0 timestamptz;
begin
  for _u in
    select p.id from public.profiles p
    where p.handle like 'load\_user\_%' escape '\' and p.age_band = 'adult'
    order by random() limit 20
  loop
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims',
      json_build_object('sub', _u.id, 'role', 'authenticated')::text, true);

    for _i in 1..3 loop
      _t0 := clock_timestamp();
      perform count(*) from public.get_deck(20, '{}');
      insert into _timings values
        ('get_deck(20)', extract(epoch from clock_timestamp() - _t0) * 1000);

      _t0 := clock_timestamp();
      perform count(*) from public.get_following_deck(20, '{}');
      insert into _timings values
        ('get_following_deck(20)', extract(epoch from clock_timestamp() - _t0) * 1000);

      _t0 := clock_timestamp();
      perform count(*) from public.search_posts('sunrise', 24, 0, null);
      insert into _timings values
        ('search_posts', extract(epoch from clock_timestamp() - _t0) * 1000);

      _t0 := clock_timestamp();
      perform count(*) from public.get_notifications(30, null);
      insert into _timings values
        ('get_notifications(30)', extract(epoch from clock_timestamp() - _t0) * 1000);
    end loop;

    perform set_config('role', 'none', true);
  end loop;
end $$;

select fn,
       count(*)                                                        as runs,
       round(percentile_cont(0.5) within group (order by ms)::numeric, 1)  as p50_ms,
       round(percentile_cont(0.95) within group (order by ms)::numeric, 1) as p95_ms,
       round(max(ms)::numeric, 1)                                      as max_ms
from _timings
group by fn
order by fn;
