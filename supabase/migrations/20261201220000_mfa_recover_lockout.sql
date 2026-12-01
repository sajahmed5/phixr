-- ============================================================================
-- 20261201220000_mfa_recover_lockout
--
-- Backup-code guesses are now rate limited (launch plan Phase 3, item 2).
-- mfa-recover (the lost-authenticator escape hatch) burns ~1s per wrong code,
-- but nothing stopped a patient attacker trying forever. Now:
--   - every failed guess is recorded in mfa_recover_attempts (locked down:
--     RLS on, zero client access, explicit service_role grants only);
--   - 5 failures within 15 minutes lock that user out for 1 hour;
--   - crossing the threshold sends the user a security notification
--     ('backup_code_attempts'), delivered like the new-login alert: no
--     preference toggle, exempt from quiet hours and the daily push cap.
--
-- The edge function calls the two definer functions below; pgTAP tests the
-- lockout logic directly (supabase/tests/database/55_mfa_lockout_test.sql).
-- ============================================================================

create table public.mfa_recover_attempts (
  id           uuid        not null default gen_random_uuid() primary key,
  user_id      uuid        not null references auth.users (id) on delete cascade,
  attempted_at timestamptz not null default now()
);
create index mfa_recover_attempts_user_time
  on public.mfa_recover_attempts (user_id, attempted_at desc);

alter table public.mfa_recover_attempts enable row level security;
revoke all on table public.mfa_recover_attempts from public, anon, authenticated;
-- Explicit, so the edge function works whether or not the environment has
-- Supabase's broad default grants (a fresh local stack does not).
grant select, insert, delete on table public.mfa_recover_attempts to service_role;

-- The new security notification type.
alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in (
    'new_follower','follow_request','follow_accepted',
    'comment','reply','comment_reaction','reach_milestone','moderation',
    'message','mention','like','report_update',
    'partnership_request','partnership_update',
    'schedule_update','collab_invite','collab_update','team_invite',
    'new_login','creator_digest','video_update','backup_code_attempts'));

-- When is this user locked out? The lock starts at any failure that is the
-- 5th (or later) within a 15-minute window, and lasts 1 hour. Null = not
-- locked. Service-role only: the client never needs to ask.
create function public.mfa_recover_locked_until(_user uuid)
returns timestamptz
language sql stable security definer set search_path = ''
as $$
  select max(a.attempted_at) + interval '1 hour'
  from public.mfa_recover_attempts a
  where a.user_id = _user
    and a.attempted_at > now() - interval '1 hour'
    and (select count(*) from public.mfa_recover_attempts b
         where b.user_id = _user
           and b.attempted_at > a.attempted_at - interval '15 minutes'
           and b.attempted_at <= a.attempted_at) >= 5;
$$;

-- Record one failed guess. Returns the lock expiry when this failure crossed
-- the threshold (and sends the security notification exactly once, at the
-- crossing), else null.
create function public.mfa_recover_note_failure(_user uuid)
returns timestamptz
language plpgsql security definer set search_path = ''
as $$
declare _recent integer; _locked timestamptz;
begin
  insert into public.mfa_recover_attempts (user_id) values (_user);

  select count(*) into _recent
  from public.mfa_recover_attempts
  where user_id = _user and attempted_at > now() - interval '15 minutes';

  if _recent = 5 then
    insert into public.notifications (user_id, type, payload)
    values (_user, 'backup_code_attempts',
            jsonb_build_object('failures', _recent, 'window_minutes', 15));
  end if;

  select public.mfa_recover_locked_until(_user) into _locked;
  return case when _locked > now() then _locked end;
end;
$$;

revoke all on function public.mfa_recover_locked_until(uuid),
              public.mfa_recover_note_failure(uuid)
  from public, anon, authenticated;
grant execute on function public.mfa_recover_locked_until(uuid),
                          public.mfa_recover_note_failure(uuid)
  to service_role;
