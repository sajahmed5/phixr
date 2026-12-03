-- Proof videos: the five numbers to say are single digits now (e.g. "4 7 1 9 3").
--
-- From the camera-round iPhone test (3 December 2026): two-digit numbers like "17 15 24 97
-- 88" are slow to read out and easy to mishear. Single digits are quick to say clearly and
-- quick for the Phixr team to check. They still change every time, and the video still has
-- to be made within minutes of them appearing, so an old video can't be reused.

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

select pg_temp._patch(
  'public.begin_proof(text, uuid, text, text, double precision, double precision, boolean)'::regprocedure,
  $f$string_agg((10 + get_byte(_b, i) % 90)::text, ' ' order by i)$f$,
  $f$string_agg((get_byte(_b, i) % 10)::text, ' ' order by i)$f$);

drop function pg_temp._patch(regprocedure, text, text);
