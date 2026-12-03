-- Report 137 (Saj, 3 December): "I want to keep scrolling until there are no more posts".
-- Trending on Discover stopped at 30 pictures. get_discover now takes the posts already
-- shown (_exclude) and returns the next ones, ranked the same way, until none are left.
-- Nothing repeats, and every post the viewer may see eventually comes up.
--
-- The old one-argument function is replaced (not overloaded, which would make a call with
-- one argument ambiguous). Its body is taken as it stands and edited, so earlier changes
-- to the ranking all carry over.

do $do$
declare
  _def text := pg_get_functiondef('public.get_discover(integer)'::regprocedure);
  _new text;
begin
  _new := replace(_def,
    'public.get_discover(_limit integer DEFAULT 30)',
    'public.get_discover(_limit integer DEFAULT 30, _exclude uuid[] DEFAULT ''{}''::uuid[])');
  if _new = _def then raise exception 'get_discover: signature not found'; end if;
  _def := _new;
  _new := replace(_def,
    $f$      and not p.sensitive and not public.is_muting(p.user_id)$f$,
    $f$      and not p.sensitive and not public.is_muting(p.user_id)
      -- Already on screen (endless scroll): at most 5,000 ids are looked at.
      and not (p.id = any (coalesce(_exclude[1:5000], '{}'::uuid[])))$f$);
  if _new = _def then raise exception 'get_discover: base filter not found'; end if;
  drop function public.get_discover(integer);
  execute _new;
end $do$;

revoke all on function public.get_discover(integer, uuid[]) from public, anon, authenticated;
grant execute on function public.get_discover(integer, uuid[]) to authenticated, service_role;
