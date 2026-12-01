-- ============================================================================
-- 20261201230000_deck_candidate_cap
--
-- The deck's candidate pool gets a settings-driven recency cap (launch plan
-- Phase 6; recommended in docs/launch-readiness.md before public scale).
--
-- Before: every eligible public post was ranked on every deal, so get_deck
-- cost grew with the whole post table. Now the ranking arms (matched /
-- explore / backfill) work on `pool` — the newest `deck_candidate_cap`
-- eligible posts (default 2000, floor 100, tunable in platform_settings
-- without an OTA).
--
-- Kept sensible:
--   - ALL safety/visibility filters still run first — the cap selects from
--     already-eligible posts only, newest first;
--   - a heavy swiper still gets a full pool (swiped posts are excluded
--     BEFORE the cap, so the pool refills with older posts);
--   - BOOSTS bypass the cap (they keep joining the uncapped base): a paid
--     boost on an older post still serves, gated and scored exactly as
--     before.
--
-- Each patch below must leave the function valid on its own (SQL-language
-- functions are checked at CREATE time), which is why the capped slice is a
-- NEW CTE and base keeps its name.
-- ============================================================================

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

-- 1. The cap joins the deal-shape settings in cfg.
select pg_temp.patch('public.get_deck(integer, uuid[])',
  'as featured_boost
  ),',
  'as featured_boost,
      greatest(public.setting_numeric(''deck_candidate_cap'', 2000), 100)::integer as candidate_cap
  ),');

-- 2. The capped slice: the newest eligible posts, as their own CTE.
select pg_temp.patch('public.get_deck(integer, uuid[])',
  '  -- Part 5B: active boosts matching this (adult) viewer, least-served first.',
  '  -- Candidate-pool cap (Phase 6): the ranking arms read only the newest
  -- eligible posts; boosts below keep reading the uncapped base.
  pool as (
    select * from base
    order by created_at desc
    limit (select candidate_cap from cfg)
  ),
  -- Part 5B: active boosts matching this (adult) viewer, least-served first.');

-- 3. The ranking pipeline (ranked -> matched/explore/backfill) reads the
--    capped pool. Boosts still join base and so bypass the cap.
select pg_temp.patch('public.get_deck(integer, uuid[])',
  'from base b
    join public.profiles pr on pr.id = b.user_id',
  'from pool b
    join public.profiles pr on pr.id = b.user_id');
