-- ============================================================================
-- 20261130290000_privacy_fixes
--
-- Update 1 of the review of 30 November 2026. Replaces the staged
-- 20261201200000_profiles_column_privacy, which was never applied.
-- ============================================================================

-- Small edits to long functions: refuses if the text isn't there exactly once.
-- A pg_temp.patch from an earlier migration may survive when migrations run in
-- one session (the Supabase CLI does); drop it so this create cannot collide.
drop function if exists pg_temp.patch(regprocedure, text, text);
drop function if exists pg_temp.patch(regprocedure, text, text, integer);
create function pg_temp.patch(_fn regprocedure, _was text, _now text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn);
begin
  if (length(_def) - length(replace(_def, _was, ''))) / length(_was) <> 1 then
    raise exception 'patch %: text not found exactly once', _fn;
  end if;
  execute replace(_def, _was, _now);
end $$;

-- ---------------------------------------------------------------------------
-- 1. Profiles: others can read only what a profile shows. Your own full row
--    comes from get_my_profile(). Date of birth, age group, search spot,
--    points, consent and terms dates are no longer readable.
-- ---------------------------------------------------------------------------
revoke select, delete, truncate on public.profiles from authenticated, anon;
grant select (id, handle, display_name, bio, avatar_url, is_private, verified, account_type, category, created_at)
  on public.profiles to authenticated;
-- Only for the signed-out media policy; the row policy shows signed-out people nothing.
grant select (id, account_status) on public.profiles to anon;

-- Policies that read hidden columns, or asked about anyone's age.
create function public.viewer_is_minor()
returns boolean language sql stable security definer set search_path to ''
as $$ select public.is_minor(auth.uid()); $$;
revoke all on function public.viewer_is_minor() from public, anon;
grant execute on function public.viewer_is_minor() to authenticated, service_role;

create function public.follow_is_open(_who uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (select 1 from public.profiles p
    where p.id = _who and not p.is_private and not p.require_follow_approval);
$$;
revoke all on function public.follow_is_open(uuid) from public, anon;
grant execute on function public.follow_is_open(uuid) to authenticated, service_role;

create function public.is_active_account(_who uuid)
returns boolean language sql stable security definer set search_path to ''
as $$ select exists (select 1 from public.profiles p where p.id = _who and p.account_status = 'active'); $$;
revoke all on function public.is_active_account(uuid) from public, anon;
grant execute on function public.is_active_account(uuid) to authenticated, service_role;

alter policy follows_insert on public.follows
  with check (follower_id = auth.uid() and not public.is_blocked_with(followee_id)
              and (status = 'pending' or (status = 'accepted' and public.follow_is_open(followee_id))));

-- Posts by suspended and banned accounts are hidden too.
alter policy posts_select on public.posts
  using (user_id = auth.uid() or (
    not public.is_blocked_with(user_id)
    and public.is_active_account(user_id)
    and moderation_status <> 'removed'
    and (not sensitive or not public.viewer_is_minor())
    and ((visibility = 'public' and moderation_status = 'approved')
      or (visibility = 'ad' and moderation_status = 'approved')
      or (visibility = 'private' and public.is_accepted_follower_of(user_id))
      or (visibility = 'groups' and public.is_accepted_follower_of(user_id) and public.viewer_in_post_groups(id)))));

revoke execute on function public.is_minor(uuid) from public, anon, authenticated;
grant execute on function public.is_minor(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Teams: staff only reach a business account's messages while it is one.
-- ---------------------------------------------------------------------------
create or replace function public.has_team_role(_business uuid, _roles text[])
returns boolean language sql stable security definer set search_path to ''
as $$
  select _business = auth.uid()
      or exists (select 1 from public.team_members t
                 join public.profiles p on p.id = t.business_id and p.account_type = 'business'
                 where t.business_id = _business and t.member_id = auth.uid()
                   and t.status = 'accepted' and t.role = any (_roles));
$$;

create or replace function public.is_conversation_member(_cid uuid, _uid uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (select 1 from public.conversation_members m
                 where m.conversation_id = _cid
                   and (m.user_id = _uid
                        or exists (select 1 from public.team_members t
                                   join public.profiles p on p.id = t.business_id and p.account_type = 'business'
                                   where t.member_id = _uid and t.status = 'accepted'
                                     and t.role in ('admin','editor','moderator')
                                     and t.business_id = m.user_id)));
$$;

select pg_temp.patch('public.set_account_type(text)',
  'delete from public.business_venues where business_id = _uid;',
  'delete from public.business_venues where business_id = _uid;
    delete from public.team_members where business_id = _uid;
    update public.api_grants set revoked_at = now() where business_id = _uid and revoked_at is null;');

-- Invites go by handle only: an email address must not show whose account it is.
create or replace function public.invite_team_member(_business uuid, _who text, _role text)
returns void language plpgsql security definer set search_path to ''
as $$
declare
  _invitee uuid;
  _was text;
begin
  if _role not in ('admin', 'editor', 'analyst', 'moderator') then raise exception 'bad role'; end if;
  if not public.has_team_role(_business, array['admin']) then raise exception 'not authorised'; end if;
  perform public._require_business(_business, 'Teams');
  if position('@' in ltrim(btrim(_who), '@')) > 0 then
    raise exception 'Use their @handle, not their email.';
  end if;
  select pr.id into _invitee from public.profiles pr
  where pr.handle = lower(ltrim(btrim(_who), '@')) and pr.account_status = 'active'
    and not exists (select 1 from public.blocks b
      where (b.blocker_id in (_business, auth.uid()) and b.blocked_id = pr.id)
         or (b.blocker_id = pr.id and b.blocked_id in (_business, auth.uid())));
  if _invitee is null then raise exception 'No Phixr account found for that handle.'; end if;
  if _invitee = _business then raise exception 'That is the business account itself.'; end if;
  if public.is_minor(_invitee) then raise exception 'Team members must be over 18.'; end if;
  select t.status into _was from public.team_members t where t.business_id = _business and t.member_id = _invitee;
  if _was = 'accepted' then
    raise exception 'They’re already on your team. Remove them first to change their role.';
  end if;
  if (select count(*) from public.notifications n
      where n.actor_id = _business and n.type = 'team_invite' and n.created_at > now() - interval '1 day') >= 20 then
    raise exception 'Too many invites today. Try again tomorrow.';
  end if;

  insert into public.team_members (business_id, member_id, role, invited_by)
  values (_business, _invitee, _role, auth.uid())
  on conflict (business_id, member_id)
  do update set role = excluded.role where team_members.status = 'pending';

  insert into public.notifications (user_id, type, actor_id, payload)
  select _invitee, 'team_invite', _business,
         jsonb_build_object('business_handle', pr.handle, 'role', _role)
  from public.profiles pr where pr.id = _business;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Close-friends stories and highlights: only people who still follow.
--    Suspended accounts' stories go; muted people leave the row.
-- ---------------------------------------------------------------------------
create or replace function public.viewer_in_story_groups(_story_id uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (
    select 1 from public.story_audience_groups sg
    join public.stories s on s.id = sg.story_id
    join public.audience_group_members m on m.group_id = sg.group_id
    where sg.story_id = _story_id and m.member_id = auth.uid()
      and public.is_accepted_follower_of(s.user_id));
$$;

select pg_temp.patch('public.get_highlight_items(uuid)',
  'where m.group_id = any (i.group_ids) and m.member_id = auth.uid()',
  'where m.group_id = any (i.group_ids) and m.member_id = auth.uid()
              and public.is_accepted_follower_of(h.user_id) and public.can_see_stories(auth.uid(), h.user_id)');
select pg_temp.patch('public.can_read_shared_media(text)',
  'where m.group_id = any (i.group_ids) and m.member_id = auth.uid()',
  'where m.group_id = any (i.group_ids) and m.member_id = auth.uid()
                  and public.is_accepted_follower_of(h.user_id) and public.can_see_stories(auth.uid(), h.user_id)');
select pg_temp.patch('public.can_read_shared_media(text)',
  'and p.moderation_status <> ''removed''',
  'and p.moderation_status <> ''removed'' and (p.user_id = auth.uid() or public.is_active_account(p.user_id))');
select pg_temp.patch('public.can_read_media(text)',
  'and p.moderation_status <> ''removed''',
  'and p.moderation_status <> ''removed'' and public.is_active_account(p.user_id)');
select pg_temp.patch('public.can_see_stories(uuid, uuid)',
  'select _viewer = _owner or (',
  'select _viewer = _owner or (
    exists (select 1 from public.profiles op where op.id = _owner and op.account_status = ''active'') and');
select pg_temp.patch('public.get_stories_rail()',
  'where s.expires_at > now() and public.can_see_stories(auth.uid(), s.user_id)',
  'where s.expires_at > now() and public.can_see_stories(auth.uid(), s.user_id)
      and (s.user_id = auth.uid() or not public.is_muting(s.user_id))');
select pg_temp.patch('public.get_discover(integer)',
  'where pra.id = p.user_id', 'where pra.id = p.user_id and pra.account_status = ''active''');
select pg_temp.patch('public.get_discover(integer)',
  'and not p.sensitive', 'and not p.sensitive and not public.is_muting(p.user_id)');
select pg_temp.patch('public.get_profile_overview(text)',
  E'\n  from p;', E'\n  from p where p.id = auth.uid() or p.account_status = ''active'';');

-- ---------------------------------------------------------------------------
-- 4. Messages can't show what the reader isn't allowed to see.
-- ---------------------------------------------------------------------------
create function public.can_view_post(_post_id uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (select 1 from public.posts p where p.id = _post_id and (
    p.user_id = auth.uid() or (
      not public.is_blocked_with(p.user_id)
      and public.is_active_account(p.user_id)
      and p.moderation_status <> 'removed'
      and (not p.sensitive or not public.is_minor(auth.uid()))
      and ((p.visibility in ('public', 'ad') and p.moderation_status = 'approved')
        or (p.visibility = 'private' and public.is_accepted_follower_of(p.user_id))
        or (p.visibility = 'groups' and public.is_accepted_follower_of(p.user_id) and public.viewer_in_post_groups(p.id))))));
$$;
revoke all on function public.can_view_post(uuid) from public, anon;
grant execute on function public.can_view_post(uuid) to authenticated, service_role;

select pg_temp.patch('public.get_messages(uuid, integer, timestamp with time zone)',
  'left join public.posts shp on shp.id = msg.shared_post_id',
  'left join public.posts shp on shp.id = msg.shared_post_id and public.can_view_post(shp.id)');
select pg_temp.patch('public.send_message(uuid, text, text, uuid, uuid, uuid)',
  'select (type = ''group'') into _is_group',
  'if _media_url is not null and split_part(_media_url, ''/'', 1) <> _me::text then raise exception ''bad_media''; end if;
  if _shared_post_id is not null and not public.can_view_post(_shared_post_id) then raise exception ''not_allowed''; end if;
  if _reply_to_id is not null and not exists (
    select 1 from public.messages r where r.id = _reply_to_id and r.conversation_id = _cid) then
    _reply_to_id := null;
  end if;

  select (type = ''group'') into _is_group');

-- Reactions: an emoji, and not between people who have blocked each other.
create or replace function public.react_to_message(_message_id uuid, _emoji text)
returns void language plpgsql security definer set search_path to ''
as $$
declare _cid uuid; _sender uuid;
begin
  select conversation_id, sender_id into _cid, _sender from public.messages where id = _message_id;
  if _cid is null or not public.is_conversation_member(_cid, auth.uid()) then raise exception 'not_allowed'; end if;
  if _emoji is null or _emoji = '' then
    delete from public.message_reactions where message_id = _message_id and user_id = auth.uid();
    return;
  end if;
  if char_length(_emoji) > 16 or _emoji ~ '[[:alpha:][:space:]]' then raise exception 'not_allowed'; end if;
  if exists (select 1 from public.blocks b
             where (b.blocker_id = auth.uid() and b.blocked_id = _sender)
                or (b.blocker_id = _sender and b.blocked_id = auth.uid())) then
    raise exception 'not_allowed';
  end if;
  insert into public.message_reactions (message_id, user_id, emoji)
  values (_message_id, auth.uid(), _emoji)
  on conflict (message_id, user_id) do update set emoji = excluded.emoji, created_at = now();
end $$;

-- Staff replying as a business: the same checks and notification as anyone else.
select pg_temp.patch('public.send_message_as_business(uuid, uuid, text, uuid)',
  'begin
    insert into public.messages (conversation_id, sender_id, body, client_id)',
  'if exists (select 1 from public.conversation_members m
             where m.conversation_id = _cid and m.user_id <> _business
               and not public.can_dm(_business, m.user_id)) then
    raise exception ''not_allowed'';
  end if;
  if exists (select 1 from public.message_requests r
             where r.conversation_id = _cid and r.status = ''pending'' and r.recipient_id <> _business)
     and exists (select 1 from public.messages m where m.conversation_id = _cid and m.sender_id = _business) then
    raise exception ''request_pending'';
  end if;

  begin
    insert into public.messages (conversation_id, sender_id, body, client_id)');
select pg_temp.patch('public.send_message_as_business(uuid, uuid, text, uuid)',
  'insert into public.ads_activity_log',
  'update public.conversations set updated_at = now() where id = _cid;
  update public.conversation_members set last_read_at = now() where conversation_id = _cid and user_id = _business;
  perform public.enqueue_notification(m.user_id, ''message'', _business, null, null,
            jsonb_build_object(''conversation_id'', _cid))
  from public.conversation_members m
  where m.conversation_id = _cid and m.user_id <> _business and m.muted = false;

  insert into public.ads_activity_log');
