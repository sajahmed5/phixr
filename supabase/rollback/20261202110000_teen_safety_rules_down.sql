-- Rollback for 20261202110000_teen_safety_rules.
-- Puts back the old under-18 rules: teens suggested to teens, adults can request to follow
-- teens, adults see a public teen's profile and posts, share links show teens, teens get
-- message requests, and teen posts can carry an area. Needs an app version without the
-- invite-to-follow button.
-- Not undone (data): adults' follow requests to teens that were cancelled, teens' message
-- requests that were turned down, and areas removed from teens' posts.

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

-- 6. Location
drop trigger posts_minor_location on public.posts;
drop function public.tg_posts_minor_location();

-- 5. Messages
create or replace function public.tg_members_age_gate()
returns trigger language plpgsql security definer set search_path to ''
as $$
declare _band text := (select age_band from public.profiles where id = new.user_id);
begin
  if exists (
    select 1 from public.conversation_members cm
    join public.profiles p on p.id = cm.user_id
    where cm.conversation_id = new.conversation_id
      and cm.user_id <> new.user_id
      and p.age_band is distinct from _band
  ) then
    raise exception 'age_gate: minors can only message users in the same age band';
  end if;
  return new;
end $$;

-- 4. Share links
select pg_temp._patch('public.get_public_post(uuid)'::regprocedure,
  $f$and pr.account_status = 'active' and pr.age_band is distinct from 'minor'$f$,
  $f$and pr.account_status = 'active'$f$);
select pg_temp._patch('public.get_public_profile(text)'::regprocedure,
  $f$and pr.is_private = false and pr.age_band is distinct from 'minor'$f$,
  $f$and pr.is_private = false$f$);
select pg_temp._patch('public.get_public_profile_posts(text, integer)'::regprocedure,
  $f$and pr.is_private = false and pr.age_band is distinct from 'minor'$f$,
  $f$and pr.is_private = false$f$);

-- 3. Adult view
drop function public.get_profile_overview(text);
create function public.get_profile_overview(_handle text)
 returns table(id uuid, handle text, display_name text, bio text, avatar_url text, is_private boolean,
               follower_count integer, following_count integer, post_count integer, is_self boolean,
               follow_status text, is_blocked boolean, is_muting boolean, locked boolean,
               cover_url text, cover_color text, cover_position smallint, verified boolean)
 language sql stable security definer set search_path to ''
as $$
  with resolved as (
    select coalesce(
      (select pr.id from public.profiles pr where pr.handle = _handle),
      (select h.user_id from public.handle_history h where h.handle = _handle)
    ) as id
  ),
  p as (select * from public.profiles where id = (select id from resolved))
  select p.id, p.handle, p.display_name, p.bio, p.avatar_url, p.is_private,
    (select count(*)::int from public.follows f where f.followee_id = p.id and f.status = 'accepted'),
    (select count(*)::int from public.follows f where f.follower_id = p.id and f.status = 'accepted'),
    (select count(*)::int from public.posts po
     where po.user_id = p.id and po.moderation_status <> 'removed'
       and (p.id = auth.uid()
            or (po.moderation_status = 'approved'
                and (po.visibility = 'public'
                     or (po.visibility = 'private' and (p.is_private or public.is_accepted_follower_of(p.id)))
                     or (po.visibility = 'groups' and public.is_accepted_follower_of(p.id)
                         and public.viewer_in_post_groups(po.id)))))),
    (p.id = auth.uid()) as is_self,
    (select f.status from public.follows f where f.follower_id = auth.uid() and f.followee_id = p.id) as follow_status,
    public.is_blocked_with(p.id) as is_blocked,
    public.is_muting(p.id) as is_muting,
    (p.is_private and p.id <> auth.uid()
       and not exists (select 1 from public.follows f where f.follower_id = auth.uid() and f.followee_id = p.id and f.status = 'accepted')) as locked,
    p.cover_url, p.cover_color, p.cover_position, coalesce(p.verified, false)
  from p where p.id = auth.uid() or p.account_status = 'active';
$$;
revoke all on function public.get_profile_overview(text) from public, anon, authenticated;
grant execute on function public.get_profile_overview(text) to authenticated;

select pg_temp._patch('public.can_see_stories(uuid, uuid)'::regprocedure,
  $f$(select not is_private and (age_band is distinct from 'minor' or public.is_minor(_viewer))
       from public.profiles where id = _owner)$f$,
  $f$(select not is_private from public.profiles where id = _owner)$f$);

alter policy posts_select on public.posts using (
  (user_id = auth.uid()) or (
    (moderation_status = 'approved') and (not is_blocked_with(user_id)) and is_active_account(user_id)
    and ((not sensitive) or (not viewer_is_minor()))
    and ((visibility = any (array['public', 'ad']))
         or ((visibility = 'private') and is_accepted_follower_of(user_id))
         or ((visibility = 'groups') and is_accepted_follower_of(user_id) and viewer_in_post_groups(id)))));
drop function public._teen_shielded_from(uuid);

-- 2. Follows
drop function public.respond_to_follow_invite(uuid, boolean);
drop function public.cancel_follow_invite(uuid);
drop function public.invite_to_follow(uuid);
delete from public.notifications where type = 'follow_invite';
alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type = any (array[
  'new_follower', 'follow_request', 'follow_accepted', 'comment', 'reply', 'comment_reaction',
  'reach_milestone', 'moderation', 'message', 'mention', 'like', 'report_update',
  'partnership_request', 'partnership_update', 'schedule_update', 'collab_invite', 'collab_update',
  'team_invite', 'new_login', 'creator_digest', 'video_update', 'backup_code_attempts']));
drop trigger follows_adult_to_minor on public.follows;
drop function public.tg_follows_adult_to_minor();
drop table public.follow_invites;

-- 1. Suggestions
select pg_temp._patch('public.get_suggested_accounts(integer)'::regprocedure,
  $f$(p.age_band = 'adult' and not public.is_minor(auth.uid()))$f$,
  $f$(p.age_band = 'adult' or public.is_minor(auth.uid()))$f$);
select pg_temp._patch('public.recommended_accounts(integer)'::regprocedure,
  $f$(pr.age_band = 'adult' and not public.is_minor(auth.uid()))$f$,
  $f$(pr.age_band = 'adult' or public.is_minor(auth.uid()))$f$);
select pg_temp._patch('public.people_to_follow(integer, uuid[])'::regprocedure,
  $f$(pr.age_band = 'adult' and not me.minor)$f$,
  $f$(pr.age_band = 'adult' or me.minor)$f$);

drop function public._follow_each_other(uuid, uuid);
drop function pg_temp._patch(regprocedure, text, text);
