-- Rollback for 20261201230000_deck_candidate_cap.
-- Reverses the three patches: the ranking pipeline reads the uncapped base
-- again, the pool CTE goes away, and the cfg entry is removed.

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

select pg_temp.patch('public.get_deck(integer, uuid[])',
  'from pool b
    join public.profiles pr on pr.id = b.user_id',
  'from base b
    join public.profiles pr on pr.id = b.user_id');

select pg_temp.patch('public.get_deck(integer, uuid[])',
  '  -- Candidate-pool cap (Phase 6): the ranking arms read only the newest
  -- eligible posts; boosts below keep reading the uncapped base.
  pool as (
    select * from base
    order by created_at desc
    limit (select candidate_cap from cfg)
  ),
  -- Part 5B: active boosts matching this (adult) viewer, least-served first.',
  '  -- Part 5B: active boosts matching this (adult) viewer, least-served first.');

select pg_temp.patch('public.get_deck(integer, uuid[])',
  'as featured_boost,
      greatest(public.setting_numeric(''deck_candidate_cap'', 2000), 100)::integer as candidate_cap
  ),',
  'as featured_boost
  ),');
