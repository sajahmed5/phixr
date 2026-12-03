-- Rollback for 20261202150000_teen_overnight_hold.
-- Teens' pushes are no longer held overnight, quiet hours go back to UK time, and stored
-- time zones are dropped. Needs a send-push that doesn't call _in_teen_night and an app
-- that doesn't call set_my_timezone.

revoke execute on function public._in_quiet_hours(uuid) from service_role;
drop function public._in_teen_night(uuid);
create or replace function public._in_quiet_hours(_uid uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select coalesce((
    select case
             when w.quiet_start_min is null or w.quiet_end_min is null then false
             when w.quiet_start_min = w.quiet_end_min then false
             when w.quiet_start_min < w.quiet_end_min
               then m.now_min >= w.quiet_start_min and m.now_min < w.quiet_end_min
             else m.now_min >= w.quiet_start_min or m.now_min < w.quiet_end_min
           end
    from public.user_wellbeing w,
         lateral (select (extract(hour from (now() at time zone 'Europe/London')) * 60
                        + extract(minute from (now() at time zone 'Europe/London')))::integer as now_min) m
    where w.user_id = _uid
  ), false);
$$;
drop function public._in_window(integer, integer, integer);
drop function public._local_minutes(uuid);
drop function public.set_my_timezone(text);
alter table public.account_country_checks drop column timezone;
