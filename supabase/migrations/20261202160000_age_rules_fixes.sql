-- ============================================================================
-- 20261202160000_age_rules_fixes
--
-- Fixes from the age-rules review (docs/review-age-rules-2026-12-02.md), agreed with
-- Saj on 2 December 2026:
--   1. Mentions: an under-18 is only alerted to an adult's @mention if they follow that
--      adult, and never about a sensitive post.
--   2. Likes, deck swipes, comments and comment reactions need the same visibility as
--      reading the post — no more acting on a hidden teen post by its ID.
--   3. Under-18s can't change their country once it's set, so their rules can't be
--      loosened (a VPN only ever adds rules). Staff can still change it.
--   4. A waiting-for-parent account also can't swipe, like, react, invite, add highlights
--      or links, join chats, or change its name, handle or bio.
--   5. The Following deck no longer gives under-18s sensitive posts.
--   6. The likers list never shows under-18s (owners still see who liked their posts).
--   7. Teens in search: adults who aren't accepted followers don't see their follower count.
--   8. _teen_rule is no longer callable by signed-in users.
--   9. Test accounts (staff-only list): for these, only the home country counts, so the
--      team can test other countries' rules from the UK without a VPN.
-- ============================================================================

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

-- 1. Mentions ------------------------------------------------------------------
select pg_temp._patch('public.notify_mentions(text, uuid, uuid, uuid)'::regprocedure,
  $f$    if _uid is not null then
      if _vis = 'private'$f$,
  $f$    if _uid is not null then
      -- An under-18 hears only from adults they follow, and never about a sensitive post.
      if public.is_minor(_uid) and (
           (not public.is_minor(_actor) and not exists (
              select 1 from public.follows f
              where f.follower_id = _uid and f.followee_id = _actor and f.status = 'accepted'))
           or exists (select 1 from public.posts sp where sp.id = _post_id and sp.sensitive)) then
        continue;
      end if;
      if _vis = 'private'$f$);

-- 2. Acting on a post needs being able to see it ------------------------------------------
-- Mirrors the posts_select policy for the signed-in person.
create function public._can_view_post(_post uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (
    select 1 from public.posts p
     where p.id = _post
       and (p.user_id = auth.uid() or (
             p.moderation_status = 'approved'
         and not public.is_blocked_with(p.user_id)
         and public.is_active_account(p.user_id)
         and (not p.sensitive or not public.viewer_is_minor())
         and not public._teen_shielded_from(p.user_id)
         and (p.visibility in ('public', 'ad')
              or (p.visibility = 'private' and public.is_accepted_follower_of(p.user_id))
              or (p.visibility = 'groups' and public.is_accepted_follower_of(p.user_id)
                  and public.viewer_in_post_groups(p.id))))));
$$;
revoke all on function public._can_view_post(uuid) from public, anon, authenticated;

create function public.tg_must_see_post()
returns trigger language plpgsql security definer set search_path to ''
as $$
declare _post uuid;
begin
  if auth.uid() is null then return new; end if;  -- the system itself
  if tg_table_name = 'comment_reactions' then
    select c.post_id into _post from public.comments c where c.id = new.comment_id;
  else
    _post := new.post_id;
  end if;
  if _post is not null and not public._can_view_post(_post) then
    raise exception 'post_not_available' using hint = 'This post isn''t available.';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_must_see_post() from public, anon, authenticated;
create trigger a_must_see_post before insert on public.swipes
  for each row execute function public.tg_must_see_post();
create trigger a_must_see_post before insert on public.post_likes
  for each row execute function public.tg_must_see_post();
create trigger a_must_see_post before insert on public.comments
  for each row execute function public.tg_must_see_post();
create trigger a_must_see_post before insert on public.comment_reactions
  for each row execute function public.tg_must_see_post();

-- 3. Under-18s keep their country ---------------------------------------------------------
select pg_temp._patch('public.set_my_country(text, text, text)'::regprocedure,
  $f$  if _was is null then
    _how := 'first';
  else
$f$,
  $f$  if _was is null then
    _how := 'first';
  else
    if public.is_minor(_uid) then
      raise exception $m$country: under-18s can't change their country — contact support if you've moved$m$;
    end if;
$f$);

-- 4. Waiting-for-parent accounts can't act ------------------------------------------------
create trigger a_awaiting_parent before insert on public.swipes
  for each row execute function public.tg_not_awaiting_parent('user_id');
create trigger a_awaiting_parent before insert on public.post_likes
  for each row execute function public.tg_not_awaiting_parent('user_id');
create trigger a_awaiting_parent before insert on public.comment_reactions
  for each row execute function public.tg_not_awaiting_parent('user_id');
create trigger a_awaiting_parent before insert on public.story_highlights
  for each row execute function public.tg_not_awaiting_parent('user_id');
create trigger a_awaiting_parent before insert on public.profile_links
  for each row execute function public.tg_not_awaiting_parent('user_id');
create trigger a_awaiting_parent before insert on public.follow_invites
  for each row execute function public.tg_not_awaiting_parent('inviter_id');
create trigger a_awaiting_parent before insert on public.conversation_members
  for each row execute function public.tg_not_awaiting_parent('user_id');
create trigger a_awaiting_parent_text before update of display_name, handle, bio on public.profiles
  for each row when (new.display_name is distinct from old.display_name
                     or new.handle is distinct from old.handle or new.bio is distinct from old.bio)
  execute function public.tg_not_awaiting_parent('id');

-- 5. Following deck: no sensitive posts for under-18s -------------------------------------
select pg_temp._patch('public.get_following_deck(integer, uuid[])'::regprocedure,
  $f$    where p.moderation_status = 'approved' and p.visibility in ('public', 'private')$f$,
  $f$    where p.moderation_status = 'approved' and p.visibility in ('public', 'private')
      and (not p.sensitive or not public.viewer_is_minor())$f$);

-- 6. Likers list: owners see who liked, never under-18s -----------------------------------
select pg_temp._patch('public.get_post_likers(uuid, timestamp with time zone, integer)'::regprocedure,
  $f$  where pr.hide_likes = false$f$,
  $f$  where pr.hide_likes = false
    and pr.age_band is distinct from 'minor'$f$);

-- 7. Search: no follower count for a shielded teen ----------------------------------------
select pg_temp._patch('public.search_accounts(text, integer, integer)'::regprocedure,
  $f$    (select count(*)::int from public.follows f where f.followee_id = pr.id and f.status = 'accepted'),$f$,
  $f$    case when public._teen_shielded_from(pr.id) then null else
      (select count(*)::int from public.follows f where f.followee_id = pr.id and f.status = 'accepted') end,$f$);

-- 8. Nobody outside the database asks _teen_rule ------------------------------------------
revoke execute on function public._teen_rule(uuid, text) from authenticated;

-- 9. Test accounts: only the home country counts ------------------------------------------
create table public.test_accounts (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  note    text not null default '',
  added_at timestamptz not null default now()
);
alter table public.test_accounts enable row level security;
revoke all on public.test_accounts from public, anon, authenticated;

create or replace function public._rule_countries(_user uuid)
returns text[] language sql stable security definer set search_path to ''
as $$
  select array_remove(array[
           p.country,
           case when p.country = 'US' and p.us_state is not null then 'US-' || p.us_state end,
           case when t.user_id is null then k.internet end,
           case when t.user_id is null and _user = auth.uid() then public._seen_country() end], null)
    from public.profiles p
    left join public.account_country_checks k on k.user_id = p.id
    left join public.test_accounts t on t.user_id = p.id
   where p.id = _user;
$$;

drop function pg_temp._patch(regprocedure, text, text);
