-- Rollback for 20261202020000_bring_posts_back.
-- Forgets which posts went private with their account. Needs an app version that doesn't
-- offer them back.

do $$
declare _def text := pg_get_functiondef('public.get_creator_overview()'::regprocedure); _new text;
begin
  _new := replace(_def, '
                               and l.reason not in (''boost_refund'', ''adjustment'')', '');
  if _new = _def or _new ~ 'boost_refund' then raise exception 'get_creator_overview: not undone'; end if;
  execute _new;
end $$;

CREATE OR REPLACE FUNCTION public.set_all_my_posts_visibility(_visibility text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare _n integer;
begin
  if _visibility not in ('public', 'private') then raise exception 'bad_visibility'; end if;
  update public.posts
  set visibility = _visibility, updated_at = now()
  where user_id = auth.uid()
    and visibility = case _visibility when 'private' then 'public' else 'private' end;
  get diagnostics _n = row_count;
  return _n;
end $function$;

drop function public.my_posts_made_private();
drop trigger posts_forget_made_private on public.posts;
drop function public.tg_posts_forget_made_private();
drop table public.posts_made_private;
