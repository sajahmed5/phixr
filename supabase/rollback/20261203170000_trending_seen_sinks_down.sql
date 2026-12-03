-- Rollback for 20261203170000_trending_seen_sinks.
-- Back to taking 0.5 off a liked post and 1 off a skipped one in Trending.

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

select pg_temp._patch('public.get_discover(integer)'::regprocedure,
  $f$case sw.direction when 'left' then public.setting_numeric('trend_seen_skipped', 12)
                           when 'right' then public.setting_numeric('trend_seen_liked', 10)
                           else 0 end::double precision as seen$f$,
  $f$case sw.direction when 'left' then 1.0 when 'right' then 0.5 else 0.0 end as seen$f$);
select pg_temp._patch('public.get_discover(integer)'::regprocedure,
  $f$where e.taste <= 0 and e.seen = 0$f$,
  $f$where e.taste <= 0 and e.seen < 1$f$);
select pg_temp._patch('public.search_posts_local(text, integer, integer, text, boolean)'::regprocedure,
  $f$- case sw.direction when 'left' then public.setting_numeric('trend_seen_skipped', 12)
                             when 'right' then public.setting_numeric('trend_seen_liked', 10)
                             else 0 end end as own_score$f$,
  $f$- case sw.direction when 'left' then 1.0 when 'right' then 0.5 else 0.0 end end as own_score$f$);

drop function pg_temp._patch(regprocedure, text, text);

delete from public.platform_settings where key in ('trend_seen_liked', 'trend_seen_skipped');
