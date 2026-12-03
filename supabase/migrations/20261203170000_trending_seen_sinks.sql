-- Trending: posts you've already liked (or skipped) drop below everything you haven't seen.
--
-- Saj's report 115/116 (30 November, agreed 3 December): "Once liked, shouldn't see again
-- unless there isn't much else available". Trending (Worldwide and "Trending near you")
-- only took 0.5 off a liked post's score and 1 off a skipped one, so they kept coming back
-- near the top. Now each takes a setting's worth off: big enough to put them after every
-- post you haven't seen, so they still fill the page when there's little else. Skipped
-- posts sink furthest. The "something new" picks only use posts you haven't seen at all.
--
-- Tune without an app update: platform_settings trend_seen_liked / trend_seen_skipped.

insert into public.platform_settings (key, value, description, client_visible) values
  ('trend_seen_liked',   '10', 'Trending: taken off the score of a post you already liked', false),
  ('trend_seen_skipped', '12', 'Trending: taken off the score of a post you skipped', false)
on conflict (key) do nothing;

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
  $f$case sw.direction when 'left' then 1.0 when 'right' then 0.5 else 0.0 end as seen$f$,
  $f$case sw.direction when 'left' then public.setting_numeric('trend_seen_skipped', 12)
                           when 'right' then public.setting_numeric('trend_seen_liked', 10)
                           else 0 end::double precision as seen$f$);
select pg_temp._patch('public.get_discover(integer)'::regprocedure,
  $f$where e.taste <= 0 and e.seen < 1$f$,
  $f$where e.taste <= 0 and e.seen = 0$f$);
select pg_temp._patch('public.search_posts_local(text, integer, integer, text, boolean)'::regprocedure,
  $f$- case sw.direction when 'left' then 1.0 when 'right' then 0.5 else 0.0 end end as own_score$f$,
  $f$- case sw.direction when 'left' then public.setting_numeric('trend_seen_skipped', 12)
                             when 'right' then public.setting_numeric('trend_seen_liked', 10)
                             else 0 end end as own_score$f$);

drop function pg_temp._patch(regprocedure, text, text);
