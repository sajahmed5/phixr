-- Rollback for 20261202160000_age_rules_fixes.
-- Puts back the gaps the age-rules review found (mentions, acting on hidden posts, teens
-- changing country, waiting accounts acting, sensitive posts in Following, teen likers,
-- teen follower counts in search) and removes the test-accounts list.

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

create or replace function public._rule_countries(_user uuid)
returns text[] language sql stable security definer set search_path to ''
as $$
  select array_remove(array[
           p.country,
           case when p.country = 'US' and p.us_state is not null then 'US-' || p.us_state end,
           k.internet,
           case when _user = auth.uid() then public._seen_country() end], null)
    from public.profiles p
    left join public.account_country_checks k on k.user_id = p.id
   where p.id = _user;
$$;
drop table public.test_accounts;

grant execute on function public._teen_rule(uuid, text) to authenticated;

select pg_temp._patch('public.search_accounts(text, integer, integer)'::regprocedure,
  $f$    case when public._teen_shielded_from(pr.id) then null else
      (select count(*)::int from public.follows f where f.followee_id = pr.id and f.status = 'accepted') end,$f$,
  $f$    (select count(*)::int from public.follows f where f.followee_id = pr.id and f.status = 'accepted'),$f$);
select pg_temp._patch('public.get_post_likers(uuid, timestamp with time zone, integer)'::regprocedure,
  $f$  where pr.hide_likes = false
    and pr.age_band is distinct from 'minor'$f$,
  $f$  where pr.hide_likes = false$f$);
select pg_temp._patch('public.get_following_deck(integer, uuid[])'::regprocedure,
  $f$    where p.moderation_status = 'approved' and p.visibility in ('public', 'private')
      and (not p.sensitive or not public.viewer_is_minor())$f$,
  $f$    where p.moderation_status = 'approved' and p.visibility in ('public', 'private')$f$);

drop trigger a_awaiting_parent_text on public.profiles;
drop trigger a_awaiting_parent on public.conversation_members;
drop trigger a_awaiting_parent on public.follow_invites;
drop trigger a_awaiting_parent on public.profile_links;
drop trigger a_awaiting_parent on public.story_highlights;
drop trigger a_awaiting_parent on public.comment_reactions;
drop trigger a_awaiting_parent on public.post_likes;
drop trigger a_awaiting_parent on public.swipes;

select pg_temp._patch('public.set_my_country(text, text, text)'::regprocedure,
  $f$    if public.is_minor(_uid) then
      raise exception $m$country: under-18s can't change their country — contact support if you've moved$m$;
    end if;
$f$, '');

drop trigger a_must_see_post on public.comment_reactions;
drop trigger a_must_see_post on public.comments;
drop trigger a_must_see_post on public.post_likes;
drop trigger a_must_see_post on public.swipes;
drop function public.tg_must_see_post();
drop function public._can_view_post(uuid);

select pg_temp._patch('public.notify_mentions(text, uuid, uuid, uuid)'::regprocedure,
  $f$      -- An under-18 hears only from adults they follow, and never about a sensitive post.
      if public.is_minor(_uid) and (
           (not public.is_minor(_actor) and not exists (
              select 1 from public.follows f
              where f.follower_id = _uid and f.followee_id = _actor and f.status = 'accepted'))
           or exists (select 1 from public.posts sp where sp.id = _post_id and sp.sensitive)) then
        continue;
      end if;
$f$, '');

drop function pg_temp._patch(regprocedure, text, text);
