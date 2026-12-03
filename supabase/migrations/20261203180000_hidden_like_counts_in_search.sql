-- Search, Trending and tag pages respect "Hide my like counts".
--
-- Home and Following already send no like count for a post whose owner chose to hide
-- their like counts (wellbeing: hide_like_counts_mine). Search, Trending and tag pages
-- sent the real number. Grid tiles now show like counts (Saj, 3 December), so these lists
-- must hide them too. You still see your own. Counts used for ranking are unchanged.

create function public._shown_like_count(_owner uuid, _count integer)
returns integer
language sql
stable
security definer
set search_path to ''
as $$
  select case
    when _owner = auth.uid() then _count
    when exists (select 1 from public.user_wellbeing w
                 where w.user_id = _owner and w.hide_like_counts_mine) then null
    else _count end;
$$;
revoke all on function public._shown_like_count(uuid, integer) from public, anon, authenticated;

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

select pg_temp._patch(f,
  $f$    p.like_count, p.skip_count, p.comment_count, p.created_at,$f$,
  $f$    public._shown_like_count(p.user_id, p.like_count), p.skip_count, p.comment_count, p.created_at,$f$)
from unnest(array[
  'public.get_discover(integer)',
  'public.search_posts_local(text, integer, integer, text, boolean)',
  'public.search_posts_by_tag(text, integer, integer)',
  'public.search_posts(text, integer, integer, text)'
]::regprocedure[]) f;

drop function pg_temp._patch(regprocedure, text, text);
