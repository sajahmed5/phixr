-- Rollback for 20261203180000_hidden_like_counts_in_search.
-- Search, Trending and tag pages send the real like count again.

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
  $f$    public._shown_like_count(p.user_id, p.like_count), p.skip_count, p.comment_count, p.created_at,$f$,
  $f$    p.like_count, p.skip_count, p.comment_count, p.created_at,$f$)
from unnest(array[
  'public.get_discover(integer)',
  'public.search_posts_local(text, integer, integer, text, boolean)',
  'public.search_posts_by_tag(text, integer, integer)',
  'public.search_posts(text, integer, integer, text)'
]::regprocedure[]) f;

drop function pg_temp._patch(regprocedure, text, text);
drop function if exists public._shown_like_count(uuid, integer);
