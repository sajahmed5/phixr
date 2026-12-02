-- Rollback for 20261202120000_parent_approval.
-- Under-16s can go public again without a parent, and the parent approval records are
-- deleted. Accounts made private by this migration stay private. Needs an app version
-- without the "Ask a parent" screens and a parent-approval Edge Function that is removed
-- or disabled.

drop function public.parent_email_withdraw(text);
drop function public.parent_email_decide(text, boolean, text, text, text, date, boolean);
drop function public.parent_email_view(text);
drop function public.parent_email_cancel(uuid);
drop function public.parent_email_request(uuid, text, text);
drop function public.withdraw_parent_approval(uuid);
drop function public.my_teen_approvals();
drop function public.respond_parent_request(uuid, boolean, text, boolean);
drop function public.get_parent_request(uuid);
drop function public.cancel_parent_approval();
drop function public.request_parent_approval(text);
drop function public.my_parent_approval();
drop function public._parent_expire(uuid);
drop function public._parent_end(uuid, text);
drop function public._parent_approve(uuid);
drop trigger profiles_under16_public on public.profiles;
drop function public.tg_profiles_under16_public();

delete from public.notifications where type in ('parent_request', 'parent_update');
alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type = any (array[
  'new_follower', 'follow_request', 'follow_accepted', 'comment', 'reply', 'comment_reaction',
  'reach_milestone', 'moderation', 'message', 'mention', 'like', 'report_update',
  'partnership_request', 'partnership_update', 'schedule_update', 'collab_invite', 'collab_update',
  'team_invite', 'new_login', 'creator_digest', 'video_update', 'backup_code_attempts',
  'follow_invite']));

drop table public.parent_approvals;
drop function public._is_under_16(uuid);
