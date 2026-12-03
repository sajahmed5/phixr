-- ============================================================================
-- 20261202100000_private_means_followers
--
-- A private account never has an "Everyone" post (Saj, 2 December 2026).
--
-- Found while testing an under-18 account: an account's privacy and each post's audience
-- were separate, so a private account (every under-18 starts private) could still post to
-- "Everyone". Those posts were readable by anyone signed in, and — because the deck,
-- search, Local, the map, tag pages and Trending all pick posts by the post's own setting —
-- an adult's private account's "Everyone" posts showed up in discovery for everyone.
--
-- Rather than change twenty readers, keep one rule true at the source:
--   * An "Everyone" post saved by a private account is stored as "Followers" (new posts,
--     edits, scheduled and video posts alike).
--   * When an account goes private, its "Everyone" posts become "Followers" at once, and
--     are remembered in posts_made_private, so going public again still offers to bring
--     them back (the existing set_all_my_posts_visibility('public')).
--   * Private accounts' existing "Everyone" posts are fixed the same way now.
-- Groups posts and ads are untouched.
-- ============================================================================

create function public.tg_posts_private_account()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.visibility = 'public'
     and exists (select 1 from public.profiles p where p.id = new.user_id and p.is_private) then
    new.visibility := 'private';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_posts_private_account() from public, anon, authenticated;

create trigger posts_private_account
  before insert or update of visibility on public.posts
  for each row execute function public.tg_posts_private_account();

-- Going private: "Everyone" posts become "Followers", remembered so they can come back.
create function public.tg_profiles_went_private()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare _ids uuid[];
begin
  -- Two statements, as in set_all_my_posts_visibility: posts_forget_made_private runs after
  -- the update and would wipe memory rows written in the same statement.
  with changed as (
    update public.posts set visibility = 'private', updated_at = now()
    where user_id = new.id and visibility = 'public'
    returning id)
  select array_agg(id) into _ids from changed;
  insert into public.posts_made_private (post_id)
  select unnest(_ids)
  on conflict do nothing;
  return null;
end;
$$;
revoke all on function public.tg_profiles_went_private() from public, anon, authenticated;

create trigger profiles_went_private
  after update of is_private on public.profiles
  for each row when (new.is_private and not old.is_private)
  execute function public.tg_profiles_went_private();

-- Private accounts' "Everyone" posts today (same two steps, so the memory survives).
drop table if exists _made_private;
create temp table _made_private as
  select po.id from public.posts po join public.profiles p on p.id = po.user_id
  where p.is_private and po.visibility = 'public';
update public.posts set visibility = 'private', updated_at = now()
where id in (select id from _made_private);
insert into public.posts_made_private (post_id)
select id from _made_private
on conflict do nothing;
drop table _made_private;
