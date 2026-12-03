-- Saj, 3 December: like counts on the pictures under "Find people to follow" (bottom left).
-- Those pictures are read straight from posts (so post privacy rules apply), which gives
-- the raw like count. likes_hidden_for says which of the given people chose "Hide my like
-- counts", so the app leaves the number off their pictures - the same rule Search and
-- Trending follow on the server (_shown_like_count). Your own count is never hidden from you.
-- It reveals only that one setting, which anyone can already tell from a missing number.

create or replace function public.likes_hidden_for(_users uuid[])
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select w.user_id
  from public.user_wellbeing w
  where w.user_id = any (coalesce(_users[1:500], '{}'::uuid[]))
    and w.hide_like_counts_mine
    and w.user_id is distinct from auth.uid();
$$;

revoke all on function public.likes_hidden_for(uuid[]) from public, anon, authenticated;
grant execute on function public.likes_hidden_for(uuid[]) to authenticated, service_role;
