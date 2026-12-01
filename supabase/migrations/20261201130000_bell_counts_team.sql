-- The bell's number also counts word from the Phixr team (decisions, replies to your
-- business), team invites and scheduled posts that need you. Otherwise as it was.
create or replace function public.unread_notification_count()
returns integer
language sql
stable
security definer
set search_path to ''
as $$
  select count(*)::int
  from public.notifications n
  where n.user_id = auth.uid()
    and n.read_at is null
    and n.type in ('follow_request', 'comment', 'reply', 'mention', 'moderation', 'team_invite', 'schedule_update');
$$;
