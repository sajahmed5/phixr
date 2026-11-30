-- ============================================================================
-- 20261130090000_profile_cover
--
-- Report #106 (Saj, 2026-11-29/30): profile redesign "like the reference" —
-- a cover (banner) behind a centred avatar. A cover is either:
--   * a photo in the public avatars bucket, in the owner's own folder
--     (<uid>/cover_<ts>.jpg — the check pins it to their folder), with a
--     vertical framing position 0–100 (where the photo is anchored), or
--   * a plain colour (#RRGGBB),
--   * or nothing (the app shows Phixr orange).
-- Covers are as public as the avatar: everyone who can open the profile sees it.
-- get_profile_overview returns the cover and the verified flag (shown as a tick).
-- ============================================================================

alter table public.profiles
  add column if not exists cover_url text,
  add column if not exists cover_color text,
  add column if not exists cover_position smallint not null default 50;

alter table public.profiles
  drop constraint if exists profiles_cover_url_own_folder,
  add constraint profiles_cover_url_own_folder check (
    cover_url is null
    or cover_url ~ ('^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/avatars/'
                    || id::text || '/cover_[0-9]+\.jpg$')),
  drop constraint if exists profiles_cover_color_hex,
  add constraint profiles_cover_color_hex check (cover_color is null or cover_color ~ '^#[0-9A-Fa-f]{6}$'),
  drop constraint if exists profiles_cover_position_range,
  add constraint profiles_cover_position_range check (cover_position between 0 and 100);

-- profiles uses column-level UPDATE grants; the owner may set their own cover.
grant update (cover_url, cover_color, cover_position) on public.profiles to authenticated;

-- Same as before plus cover_url, cover_color, cover_position, verified.
drop function if exists public.get_profile_overview(text);
create function public.get_profile_overview(_handle text)
 returns table(id uuid, handle text, display_name text, bio text, avatar_url text, is_private boolean,
   follower_count integer, following_count integer, post_count integer, is_self boolean,
   follow_status text, is_blocked boolean, is_muting boolean, locked boolean,
   cover_url text, cover_color text, cover_position smallint, verified boolean)
 language sql
 stable security definer
 set search_path to ''
as $function$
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
            or po.visibility in ('public', 'private')
            or (po.visibility = 'groups' and public.viewer_in_post_groups(po.id)))),
    (p.id = auth.uid()) as is_self,
    (select f.status from public.follows f where f.follower_id = auth.uid() and f.followee_id = p.id) as follow_status,
    public.is_blocked_with(p.id) as is_blocked,
    public.is_muting(p.id) as is_muting,
    (p.is_private and p.id <> auth.uid()
       and not exists (select 1 from public.follows f where f.follower_id = auth.uid() and f.followee_id = p.id and f.status = 'accepted')) as locked,
    p.cover_url, p.cover_color, p.cover_position, coalesce(p.verified, false)
  from p;
$function$;

revoke all on function public.get_profile_overview(text) from public, anon;
grant execute on function public.get_profile_overview(text) to authenticated, service_role;
