-- Rollback for 20261201210000_bulk_visibility_only_public.
-- Restores the previous definition, which flipped every post that wasn't
-- already at the requested visibility (including group posts and ad
-- creatives) — the behaviour the migration exists to remove.

create or replace function public.set_all_my_posts_visibility(_visibility text)
returns integer
language plpgsql security definer set search_path to ''
as $$
declare _n integer;
begin
  if _visibility not in ('public', 'private') then raise exception 'bad_visibility'; end if;
  update public.posts
  set visibility = _visibility, updated_at = now()
  where user_id = auth.uid() and visibility <> _visibility;
  get diagnostics _n = row_count;
  return _n;
end $$;
