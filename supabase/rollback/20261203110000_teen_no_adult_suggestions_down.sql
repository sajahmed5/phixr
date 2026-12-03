-- Rollback for 20261203110000_teen_no_adult_suggestions.
-- Teens outside teen_no_suggestions countries can be shown adults in suggestions again.

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

select pg_temp._patch('public.get_suggested_accounts(integer)'::regprocedure,
  $f$(case when public.is_minor(auth.uid())
          then p.age_band = 'minor' and not public._teen_rule(p.id, 'no_suggestions')
          else p.age_band = 'adult' end)$f$,
  $f$(p.age_band = 'adult' or (public.is_minor(auth.uid()) and not public._teen_rule(p.id, 'no_suggestions')))$f$);
select pg_temp._patch('public.recommended_accounts(integer)'::regprocedure,
  $f$(case when public.is_minor(auth.uid())
          then pr.age_band = 'minor' and not public._teen_rule(pr.id, 'no_suggestions')
          else pr.age_band = 'adult' end)$f$,
  $f$(pr.age_band = 'adult' or (public.is_minor(auth.uid()) and not public._teen_rule(pr.id, 'no_suggestions')))$f$);
select pg_temp._patch('public.people_to_follow(integer, uuid[])'::regprocedure,
  $f$(case when me.minor
          then pr.age_band = 'minor' and not public._teen_rule(pr.id, 'no_suggestions')
          else pr.age_band = 'adult' end)$f$,
  $f$(pr.age_band = 'adult' or (me.minor and not public._teen_rule(pr.id, 'no_suggestions')))$f$);

drop function pg_temp._patch(regprocedure, text, text);
