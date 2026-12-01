-- ============================================================================
-- 20261201210000_bulk_visibility_only_public
--
-- "Make all posts private" (the offer shown when an account goes private)
-- flipped EVERY post that wasn't already private:
--   - secret audience-group posts became followers-only — WIDER than the
--     group they were restricted to (a privacy regression), and
--   - ad creatives (visibility 'ad') were pulled out of the ads system,
--     silently killing the running ad.
--
-- Now each direction only moves posts between 'public' and 'private':
--   'private'  relabels only the user's PUBLIC posts;
--   'public'   relabels only the user's PRIVATE posts.
-- Group posts and ad creatives are never touched. Saj, 1 December 2026.
-- ============================================================================

create or replace function public.set_all_my_posts_visibility(_visibility text)
returns integer
language plpgsql security definer set search_path to ''
as $$
declare _n integer;
begin
  if _visibility not in ('public', 'private') then raise exception 'bad_visibility'; end if;
  update public.posts
  set visibility = _visibility, updated_at = now()
  where user_id = auth.uid()
    and visibility = case _visibility when 'private' then 'public' else 'private' end;
  get diagnostics _n = row_count;
  return _n;
end $$;
