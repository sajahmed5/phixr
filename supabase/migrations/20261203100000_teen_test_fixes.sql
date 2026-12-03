-- ============================================================================
-- 20261203100000_teen_test_fixes
--
-- Fixes for what the iPhone country tests found (2–3 December 2026):
--   1. "X liked your post" never names an under-18 (the likers list already didn't).
--      Existing alerts that named one now say "Someone liked your post".
--   2. messageable_follows(): the people you follow whom you could actually message, so
--      the new-message and share lists stop offering teens to adults (and adults to teens).
--   3. get_profile_overview gains can_share (would a share link open?) so the app hides
--      "Share profile" for a UK teen, and its post count leaves out sensitive posts when
--      an under-18 is looking (the grid already did).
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

-- 1. Like alerts never name an under-18 --------------------------------------------------
select pg_temp._patch('public.flush_like_notifications()'::regprocedure,
  $f$      and pr.hide_likes = false
$f$,
  $f$      and pr.hide_likes = false
      and pr.age_band is distinct from 'minor'
$f$);

update public.notifications n
   set actor_id = null, payload = '{}'::jsonb
  from public.profiles pr
 where n.type = 'like' and pr.id = n.actor_id and pr.age_band = 'minor';

-- 2. Who you could message, out of the people you follow ---------------------------------
create function public.messageable_follows()
returns table (id uuid, handle text, display_name text, avatar_url text)
language sql stable security definer set search_path to ''
as $$
  select pr.id, pr.handle, pr.display_name, pr.avatar_url
    from public.follows f
    join public.profiles pr on pr.id = f.followee_id
   where f.follower_id = auth.uid() and f.status = 'accepted'
     and pr.account_status = 'active'
     and public.can_dm(auth.uid(), pr.id);
$$;
revoke all on function public.messageable_follows() from public, anon, authenticated;
grant execute on function public.messageable_follows() to authenticated;

-- 3. Profile overview: can_share, and no sensitive posts in a teen's count ----------------
drop function public.get_profile_overview(text);
create function public.get_profile_overview(_handle text)
 RETURNS TABLE(id uuid, handle text, display_name text, bio text, avatar_url text, is_private boolean, follower_count integer, following_count integer, post_count integer, is_self boolean, follow_status text, is_blocked boolean, is_muting boolean, locked boolean, cover_url text, cover_color text, cover_position smallint, verified boolean, shielded boolean, can_invite boolean, invite_pending boolean, can_share boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with resolved as (
    select coalesce(
      (select pr.id from public.profiles pr where pr.handle = _handle),
      (select h.user_id from public.handle_history h where h.handle = _handle)
    ) as id
  ),
  p as (select pr.*, public._teen_shielded_from(pr.id) as shield
          from public.profiles pr where pr.id = (select id from resolved))
  select p.id, p.handle, p.display_name,
    case when p.shield then null else p.bio end,
    p.avatar_url, (p.is_private or p.shield),
    case when p.shield then null else
      (select count(*)::int from public.follows f where f.followee_id = p.id and f.status = 'accepted') end,
    case when p.shield then null else
      (select count(*)::int from public.follows f where f.follower_id = p.id and f.status = 'accepted') end,
    case when p.shield then null else
      (select count(*)::int from public.posts po
       where po.user_id = p.id and po.moderation_status <> 'removed'
         and (p.id = auth.uid()
              or (po.moderation_status = 'approved'
                  and (not po.sensitive or not public.viewer_is_minor())
                  and (po.visibility = 'public'
                       or (po.visibility = 'private' and (p.is_private or public.is_accepted_follower_of(p.id)))
                       or (po.visibility = 'groups' and public.is_accepted_follower_of(p.id)
                           and public.viewer_in_post_groups(po.id)))))) end,
    (p.id = auth.uid()) as is_self,
    (select f.status from public.follows f where f.follower_id = auth.uid() and f.followee_id = p.id) as follow_status,
    public.is_blocked_with(p.id) as is_blocked,
    public.is_muting(p.id) as is_muting,
    (p.shield or (p.is_private and p.id <> auth.uid()
       and not exists (select 1 from public.follows f where f.follower_id = auth.uid() and f.followee_id = p.id and f.status = 'accepted'))) as locked,
    p.cover_url, p.cover_color, p.cover_position, coalesce(p.verified, false),
    p.shield,
    (p.id <> auth.uid() and public.is_minor(auth.uid()) and p.age_band is distinct from 'minor'
       and public._teen_rule(auth.uid(), 'follow_invite_only')
       and not exists (select 1 from public.follows f
                       where f.follower_id = p.id and f.followee_id = auth.uid() and f.status = 'accepted')),
    exists (select 1 from public.follow_invites i where i.inviter_id = auth.uid() and i.invitee_id = p.id),
    -- Would a share link to this profile open? (get_public_profile refuses these.)
    (not p.is_private and (p.age_band is distinct from 'minor'
                           or not public._teen_rule(p.id, 'public_teens_only')))
  from p where p.id = auth.uid() or p.account_status = 'active';
$function$;
revoke all on function public.get_profile_overview(text) from public, anon, authenticated;
grant execute on function public.get_profile_overview(text) to authenticated;

drop function pg_temp._patch(regprocedure, text, text);
