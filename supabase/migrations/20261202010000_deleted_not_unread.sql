-- ============================================================================
-- 20261202010000_deleted_not_unread
--
-- A message deleted by its sender still counted as unread for the other person: the chat
-- stayed bold, with a dot and a number on Messages, for a message nobody can read. Only the
-- newest message that hasn't been deleted can be unread now, and Mark as unread goes back
-- to that one too. Found by test 220, 1 December 2026.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_conversations()
 RETURNS TABLE(id uuid, type text, name text, avatar_url text, other_id uuid, other_handle text, other_display_name text, other_avatar_url text, member_count integer, last_body text, last_media boolean, last_shared boolean, last_sender_id uuid, last_at timestamp with time zone, unread boolean, muted boolean, is_request boolean, archived boolean, pinned boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with mine as (
    select m.conversation_id, m.last_read_at, m.muted, m.archived, m.pinned
    from public.conversation_members m where m.user_id = auth.uid()
  ),
  last_msg as (
    select distinct on (msg.conversation_id) msg.conversation_id, msg.body_enc, msg.media_url,
           msg.shared_post_id, msg.sender_id, msg.created_at, msg.deleted_at
    from public.messages msg
    join mine on mine.conversation_id = msg.conversation_id
    order by msg.conversation_id, msg.created_at desc
  ),
  -- The newest one that hasn't been deleted: only that can be unread.
  last_live as (
    select distinct on (msg.conversation_id) msg.conversation_id, msg.sender_id, msg.created_at
    from public.messages msg
    join mine on mine.conversation_id = msg.conversation_id
    where msg.deleted_at is null
    order by msg.conversation_id, msg.created_at desc
  )
  select c.id, c.type, c.name, c.avatar_url,
    o.id, o.handle, o.display_name, o.avatar_url,
    (select count(*)::int from public.conversation_members m where m.conversation_id = c.id),
    case when lm.deleted_at is not null then '[deleted]' else public._dec(lm.body_enc) end,
    (lm.media_url is not null), (lm.shared_post_id is not null),
    lm.sender_id, coalesce(lm.created_at, c.created_at),
    (ll.created_at is not null and ll.created_at > mine.last_read_at and ll.sender_id <> auth.uid()),
    mine.muted,
    exists (select 1 from public.message_requests r
            where r.conversation_id = c.id and r.recipient_id = auth.uid() and r.status = 'pending'),
    mine.archived,
    mine.pinned
  from public.conversations c
  join mine on mine.conversation_id = c.id
  left join last_msg lm on lm.conversation_id = c.id
  left join last_live ll on ll.conversation_id = c.id
  left join lateral (
    select p.id, p.handle, p.display_name, p.avatar_url
    from public.conversation_members m2 join public.profiles p on p.id = m2.user_id
    where m2.conversation_id = c.id and m2.user_id <> auth.uid() and c.type = 'direct'
    limit 1
  ) o on true
  order by mine.pinned desc, coalesce(lm.created_at, c.created_at) desc;
$function$;

CREATE OR REPLACE FUNCTION public.mark_conversation_unread(_cid uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  update public.conversation_members m
  set last_read_at = coalesce(
    (select max(msg.created_at) from public.messages msg where msg.conversation_id = _cid and msg.deleted_at is null) - interval '1 second',
    m.last_read_at
  )
  where m.conversation_id = _cid and m.user_id = auth.uid();
end $function$;
