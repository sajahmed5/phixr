-- ============================================================================
-- 20261202110000_teen_safety_rules
--
-- Under-18 safety rules agreed with Saj on 2 December 2026, following Ofcom's
-- Illegal Content Code ICU F1 ("safety defaults for child users"):
--
--   1. People suggestions: an under-18 is never suggested to anyone, and an
--      under-18 is shown no people suggestions at all (ICU F1.2).
--   2. Adults can't follow or request to follow an under-18. The teen can invite
--      an adult to follow them instead; the adult accepts (ICU F1.5: the child
--      starts or confirms every connection). Adults' waiting requests to
--      under-18s are cancelled; follows a teen already accepted stay.
--   3. An adult who isn't an accepted follower sees a teen as private: photo,
--      name and handle only — no bio, counts or posts — and can't read the
--      teen's posts or stories even if the teen is public.
--   4. Share links (the website's post and profile pages) never show an
--      under-18 or their posts: those pages can't tell an adult from a teen.
--   5. Messages: an under-18 can only be put in a chat by someone they follow
--      and who follows them back (ICU F1.4). No message requests for teens;
--      teens' waiting requests from non-friends are turned down.
--   6. Location: an under-18's posts carry no place or area (ICU F1.6).
--
-- Connection lists (ICU F1.3) already show nobody but yourself; that's pinned by
-- the test for this migration rather than changed here.
-- ============================================================================

-- Small helper: do these two accept-follow each other?
create function public._follow_each_other(_a uuid, _b uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (select 1 from public.follows f
                 where f.follower_id = _a and f.followee_id = _b and f.status = 'accepted')
     and exists (select 1 from public.follows f
                 where f.follower_id = _b and f.followee_id = _a and f.status = 'accepted');
$$;
revoke all on function public._follow_each_other(uuid, uuid) from public, anon, authenticated;

-- Patch one fragment of an existing function, failing loudly if it isn't there.
drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

-- ---------------------------------------------------------------------------
-- 1. People suggestions
-- ---------------------------------------------------------------------------
select pg_temp._patch('public.get_suggested_accounts(integer)'::regprocedure,
  $f$(p.age_band = 'adult' or public.is_minor(auth.uid()))$f$,
  $f$(p.age_band = 'adult' and not public.is_minor(auth.uid()))$f$);
select pg_temp._patch('public.recommended_accounts(integer)'::regprocedure,
  $f$(pr.age_band = 'adult' or public.is_minor(auth.uid()))$f$,
  $f$(pr.age_band = 'adult' and not public.is_minor(auth.uid()))$f$);
select pg_temp._patch('public.people_to_follow(integer, uuid[])'::regprocedure,
  $f$(pr.age_band = 'adult' or me.minor)$f$,
  $f$(pr.age_band = 'adult' and not me.minor)$f$);

-- ---------------------------------------------------------------------------
-- 2. Adults can't follow under-18s; the teen invites instead
-- ---------------------------------------------------------------------------
create table public.follow_invites (
  inviter_id uuid not null references public.profiles(id) on delete cascade,  -- the under-18
  invitee_id uuid not null references public.profiles(id) on delete cascade,  -- the adult
  created_at timestamptz not null default now(),
  primary key (inviter_id, invitee_id)
);
alter table public.follow_invites enable row level security;
create policy follow_invites_select on public.follow_invites for select to authenticated
  using (inviter_id = auth.uid() or invitee_id = auth.uid());
revoke all on public.follow_invites from public, anon, authenticated;
grant select on public.follow_invites to authenticated;

create function public.tg_follows_adult_to_minor()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if public.is_minor(new.followee_id) and not public.is_minor(new.follower_id)
     and not exists (select 1 from public.follow_invites i
                     where i.inviter_id = new.followee_id and i.invitee_id = new.follower_id) then
    raise exception 'teen_follow: adults can''t follow under-18s';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_follows_adult_to_minor() from public, anon, authenticated;
create trigger follows_adult_to_minor
  before insert on public.follows
  for each row execute function public.tg_follows_adult_to_minor();

alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type = any (array[
  'new_follower', 'follow_request', 'follow_accepted', 'comment', 'reply', 'comment_reaction',
  'reach_milestone', 'moderation', 'message', 'mention', 'like', 'report_update',
  'partnership_request', 'partnership_update', 'schedule_update', 'collab_invite', 'collab_update',
  'team_invite', 'new_login', 'creator_digest', 'video_update', 'backup_code_attempts',
  'follow_invite']));

-- A teen invites an adult to follow them. Returns 'sent', or 'following' if they already do.
create function public.invite_to_follow(_user uuid)
returns text language plpgsql security definer set search_path to ''
as $$
declare _me uuid := auth.uid();
begin
  if _me is null or _user is null or _user = _me then raise exception 'bad_request'; end if;
  if not public.is_minor(_me) then raise exception 'follow_invite: only under-18s send invites'; end if;
  if public.is_minor(_user) then raise exception 'follow_invite: send a follow request instead'; end if;
  if not exists (select 1 from public.profiles p where p.id = _user and p.account_status = 'active')
     or exists (select 1 from public.blocks b
                where (b.blocker_id = _me and b.blocked_id = _user)
                   or (b.blocker_id = _user and b.blocked_id = _me)) then
    raise exception 'not_allowed';
  end if;
  if exists (select 1 from public.follows f
             where f.follower_id = _user and f.followee_id = _me and f.status = 'accepted') then
    return 'following';
  end if;
  insert into public.follow_invites (inviter_id, invitee_id) values (_me, _user)
  on conflict do nothing;
  if found then
    insert into public.notifications (user_id, type, actor_id) values (_user, 'follow_invite', _me);
  end if;
  return 'sent';
end;
$$;
revoke all on function public.invite_to_follow(uuid) from public, anon, authenticated;
grant execute on function public.invite_to_follow(uuid) to authenticated;

-- The teen takes an invite back.
create function public.cancel_follow_invite(_user uuid)
returns void language sql security definer set search_path to ''
as $$
  delete from public.notifications n
   where n.user_id = _user and n.type = 'follow_invite' and n.actor_id = auth.uid();
  delete from public.follow_invites i where i.inviter_id = auth.uid() and i.invitee_id = _user;
$$;
revoke all on function public.cancel_follow_invite(uuid) from public, anon, authenticated;
grant execute on function public.cancel_follow_invite(uuid) to authenticated;

-- The adult accepts (they now follow the teen) or declines. Returns false if there's no invite.
create function public.respond_to_follow_invite(_inviter uuid, _accept boolean)
returns boolean language plpgsql security definer set search_path to ''
as $$
declare _me uuid := auth.uid();
begin
  if not exists (select 1 from public.follow_invites i
                 where i.inviter_id = _inviter and i.invitee_id = _me) then
    return false;
  end if;
  if _accept then
    insert into public.follows (follower_id, followee_id, status)
    values (_me, _inviter, 'accepted')
    on conflict (follower_id, followee_id) do update set status = 'accepted';
  end if;
  delete from public.follow_invites i where i.inviter_id = _inviter and i.invitee_id = _me;
  delete from public.notifications n
   where n.user_id = _me and n.type = 'follow_invite' and n.actor_id = _inviter;
  return true;
end;
$$;
revoke all on function public.respond_to_follow_invite(uuid, boolean) from public, anon, authenticated;
grant execute on function public.respond_to_follow_invite(uuid, boolean) to authenticated;

-- Adults' waiting follow requests to under-18s are cancelled, with their alerts.
delete from public.notifications n
 where n.type = 'follow_request'
   and public.is_minor(n.user_id) and not public.is_minor(n.actor_id)
   and exists (select 1 from public.follows f
               where f.follower_id = n.actor_id and f.followee_id = n.user_id and f.status = 'pending');
delete from public.follows f
 where f.status = 'pending' and public.is_minor(f.followee_id) and not public.is_minor(f.follower_id);

-- ---------------------------------------------------------------------------
-- 3. What an adult sees of an under-18
-- ---------------------------------------------------------------------------
-- Is the viewer an adult looking at an under-18 they aren't an accepted follower of?
create function public._teen_shielded_from(_owner uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select auth.uid() is distinct from _owner
     and public.is_minor(_owner)
     and not public.is_minor(auth.uid())
     and not exists (select 1 from public.follows f
                     where f.follower_id = auth.uid() and f.followee_id = _owner
                       and f.status = 'accepted');
$$;
revoke all on function public._teen_shielded_from(uuid) from public, anon, authenticated;
grant execute on function public._teen_shielded_from(uuid) to authenticated;  -- used by posts_select

alter policy posts_select on public.posts using (
  (user_id = auth.uid()) or (
    (moderation_status = 'approved') and (not is_blocked_with(user_id)) and is_active_account(user_id)
    and ((not sensitive) or (not viewer_is_minor()))
    and (not public._teen_shielded_from(user_id))
    and ((visibility = any (array['public', 'ad']))
         or ((visibility = 'private') and is_accepted_follower_of(user_id))
         or ((visibility = 'groups') and is_accepted_follower_of(user_id) and viewer_in_post_groups(id)))));

select pg_temp._patch('public.can_see_stories(uuid, uuid)'::regprocedure,
  $f$(select not is_private from public.profiles where id = _owner)$f$,
  $f$(select not is_private and (age_band is distinct from 'minor' or public.is_minor(_viewer))
       from public.profiles where id = _owner)$f$);

-- The profile screen: shielded teens show only photo, name and handle. Three new columns:
-- shielded (hide everything else, no Follow button), can_invite (an under-18 is looking at an
-- adult who doesn't follow them yet) and invite_pending (they've already invited them).
drop function public.get_profile_overview(text);
create function public.get_profile_overview(_handle text)
 returns table(id uuid, handle text, display_name text, bio text, avatar_url text, is_private boolean,
               follower_count integer, following_count integer, post_count integer, is_self boolean,
               follow_status text, is_blocked boolean, is_muting boolean, locked boolean,
               cover_url text, cover_color text, cover_position smallint, verified boolean,
               shielded boolean, can_invite boolean, invite_pending boolean)
 language sql stable security definer set search_path to ''
as $$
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
       and not exists (select 1 from public.follows f
                       where f.follower_id = p.id and f.followee_id = auth.uid() and f.status = 'accepted')),
    exists (select 1 from public.follow_invites i where i.inviter_id = auth.uid() and i.invitee_id = p.id)
  from p where p.id = auth.uid() or p.account_status = 'active';
$$;
revoke all on function public.get_profile_overview(text) from public, anon, authenticated;
grant execute on function public.get_profile_overview(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Share links never show an under-18
-- ---------------------------------------------------------------------------
select pg_temp._patch('public.get_public_post(uuid)'::regprocedure,
  $f$and pr.account_status = 'active'$f$,
  $f$and pr.account_status = 'active' and pr.age_band is distinct from 'minor'$f$);
select pg_temp._patch('public.get_public_profile(text)'::regprocedure,
  $f$and pr.is_private = false$f$,
  $f$and pr.is_private = false and pr.age_band is distinct from 'minor'$f$);
select pg_temp._patch('public.get_public_profile_posts(text, integer)'::regprocedure,
  $f$and pr.is_private = false$f$,
  $f$and pr.is_private = false and pr.age_band is distinct from 'minor'$f$);

-- ---------------------------------------------------------------------------
-- 5. Messages: an under-18 is only put in a chat by a friend (they follow each other)
-- ---------------------------------------------------------------------------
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
  -- Someone else adding an under-18 (a new chat or a group) must be their friend.
  if _band = 'minor' and auth.uid() is not null and auth.uid() <> new.user_id
     and not public._follow_each_other(auth.uid(), new.user_id) then
    raise exception 'teen_messages: you can message under-18s once you follow each other';
  end if;
  return new;
end $$;

-- Teens' waiting message requests from people who aren't their friends are turned down.
update public.message_requests r set status = 'rejected'
 where r.status = 'pending' and public.is_minor(r.recipient_id)
   and not exists (
     select 1 from public.conversation_members m
      where m.conversation_id = r.conversation_id and m.user_id <> r.recipient_id
        and public._follow_each_other(m.user_id, r.recipient_id));

-- ---------------------------------------------------------------------------
-- 6. No place or area on an under-18's posts
-- ---------------------------------------------------------------------------
create function public.tg_posts_minor_location()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if (new.location_cell is not null or new.location_label is not null or new.location_fine is not null)
     and public.is_minor(new.user_id) then
    new.location_cell := null;
    new.location_label := null;
    new.location_fine := null;
  end if;
  return new;
end;
$$;
revoke all on function public.tg_posts_minor_location() from public, anon, authenticated;
create trigger posts_minor_location
  before insert or update of location_cell, location_label, location_fine on public.posts
  for each row execute function public.tg_posts_minor_location();

update public.posts po set location_cell = null, location_label = null, location_fine = null
 where (po.location_cell is not null or po.location_label is not null or po.location_fine is not null)
   and public.is_minor(po.user_id);

drop function pg_temp._patch(regprocedure, text, text);
