-- Rollback for 20261203100000_teen_test_fixes.
-- Like alerts can name under-18s again, messageable_follows goes, and get_profile_overview
-- loses can_share and counts sensitive posts for teens again. (Alerts already cleaned up
-- stay cleaned up.)

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

drop function public.get_profile_overview(text);
create function public.get_profile_overview(_handle text)
 RETURNS TABLE(id uuid, handle text, display_name text, bio text, avatar_url text, is_private boolean, follower_count integer, following_count integer, post_count integer, is_self boolean, follow_status text, is_blocked boolean, is_muting boolean, locked boolean, cover_url text, cover_color text, cover_position smallint, verified boolean, shielded boolean, can_invite boolean, invite_pending boolean)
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
    exists (select 1 from public.follow_invites i where i.inviter_id = auth.uid() and i.invitee_id = p.id)
  from p where p.id = auth.uid() or p.account_status = 'active';
$function$;
revoke all on function public.get_profile_overview(text) from public, anon, authenticated;
grant execute on function public.get_profile_overview(text) to authenticated;

drop function public.messageable_follows();

select pg_temp._patch('public.flush_like_notifications()'::regprocedure,
  $f$      and pr.hide_likes = false
      and pr.age_band is distinct from 'minor'
$f$,
  $f$      and pr.hide_likes = false
$f$);

drop function pg_temp._patch(regprocedure, text, text);
