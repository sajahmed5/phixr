-- ============================================================================
-- 20261201100000_message_points_undo
--
-- Deleting a message takes back the points it earned, as deleting a comment does.
-- Points are recorded against the conversation, just after the message is sent: they belong
-- to the latest of the sender's messages there. What was earned still counts towards today's
-- shrinking rewards, so sending and deleting can't be used to earn again.
-- ============================================================================
create or replace function public.delete_message(_mid uuid)
returns void language plpgsql security definer set search_path to '' as $$
declare
  _me    uuid := auth.uid();
  _m     public.messages;
  _next  timestamptz;
  _award integer;
begin
  update public.messages set deleted_at = now(), body = null, media_url = null, shared_post_id = null
    where id = _mid and sender_id = _me and deleted_at is null
    returning * into _m;
  if not found then raise exception 'not_your_message'; end if;

  select min(m.created_at) into _next
  from public.messages m
  where m.conversation_id = _m.conversation_id and m.sender_id = _me and m.created_at > _m.created_at;

  select sum(l.delta) into _award
  from public.points_ledger l
  where l.user_id = _me
    and l.ref_type = 'conversation' and l.ref_id = _m.conversation_id
    and l.reason in ('message_new', 'message_reply')
    and l.created_at >= _m.created_at
    and l.created_at < least(coalesce(_next, 'infinity'), _m.created_at + interval '1 minute');
  if coalesce(_award, 0) > 0 then
    perform public._award_to(_me, -_award, 'message_undo', 'message', _mid);
  end if;
end $$;
