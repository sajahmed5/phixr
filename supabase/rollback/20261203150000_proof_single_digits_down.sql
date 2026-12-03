-- Rollback for 20261203150000_proof_single_digits.
-- Puts back two-digit proof numbers (10 to 99).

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
  $f$string_agg((get_byte(_b, i) % 10)::text, ' ' order by i)$f$,
  $f$string_agg((10 + get_byte(_b, i) % 90)::text, ' ' order by i)$f$);

drop function pg_temp._patch(regprocedure, text, text);
