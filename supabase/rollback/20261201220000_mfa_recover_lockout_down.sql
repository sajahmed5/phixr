-- Rollback for 20261201220000_mfa_recover_lockout.
-- Removes the lockout table and functions and takes the notification type
-- back out of the check constraint (deleting any notifications of that type
-- first, or the constraint cannot be re-added).

drop function if exists public.mfa_recover_note_failure(uuid);
drop function if exists public.mfa_recover_locked_until(uuid);
drop table if exists public.mfa_recover_attempts;

delete from public.notifications where type = 'backup_code_attempts';
alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in (
    'new_follower','follow_request','follow_accepted',
    'comment','reply','comment_reaction','reach_milestone','moderation',
    'message','mention','like','report_update',
    'partnership_request','partnership_update',
    'schedule_update','collab_invite','collab_update','team_invite',
    'new_login','creator_digest','video_update'));
