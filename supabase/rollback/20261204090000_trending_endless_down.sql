-- Rollback for 20261204090000_trending_endless.
-- Trending goes back to a single page: get_discover(_limit) with no list of posts to skip.

do $do$
declare
  _def text := pg_get_functiondef('public.get_discover(integer, uuid[])'::regprocedure);
  _new text;
begin
  _new := replace(_def,
    'public.get_discover(_limit integer DEFAULT 30, _exclude uuid[] DEFAULT ''{}''::uuid[])',
    'public.get_discover(_limit integer DEFAULT 30)');
  if _new = _def then raise exception 'get_discover: signature not found'; end if;
  _def := _new;
  _new := replace(_def,
    $f$
      -- Already on screen (endless scroll): at most 5,000 ids are looked at.
      and not (p.id = any (coalesce(_exclude[1:5000], '{}'::uuid[])))$f$, '');
  if _new = _def then raise exception 'get_discover: base filter not found'; end if;
  drop function public.get_discover(integer, uuid[]);
  execute _new;
end $do$;

revoke all on function public.get_discover(integer) from public, anon, authenticated;
grant execute on function public.get_discover(integer) to authenticated, service_role;
