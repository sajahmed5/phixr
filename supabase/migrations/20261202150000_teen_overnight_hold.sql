-- ============================================================================
-- 20261202150000_teen_overnight_hold
--
-- Part of the Phixr standard for under-18s everywhere (agreed 2 December 2026): their
-- push notifications are held overnight — 10pm to 7am in their own time
-- (platform settings teen_quiet_start_hour / teen_quiet_end_hour), like Instagram's
-- sleep mode. Alerts still land in the bell; only the phone buzz waits. Security alerts
-- (new login, backup-code attempts) always come through. It also covers the UK's planned
-- midnight-6am notification curfew for 16-17s.
--
-- Local time needs a time zone: the app now sends the phone's (an IANA name such as
-- 'Asia/Bangkok'), kept with the other country signals. Without one, UK time is used, as
-- before. Everyone's own quiet hours (Settings → Wellbeing) now use their local time too.
-- ============================================================================

alter table public.account_country_checks add column timezone text;

-- The app reports the phone's time zone (only real zone names are kept).
create function public.set_my_timezone(_tz text)
returns void language plpgsql security definer set search_path to ''
as $$
begin
  if auth.uid() is null or _tz is null
     or not exists (select 1 from pg_catalog.pg_timezone_names where name = _tz) then
    return;
  end if;
  insert into public.account_country_checks as k (user_id, timezone) values (auth.uid(), _tz)
  on conflict (user_id) do update set timezone = excluded.timezone, updated_at = now()
   where k.timezone is distinct from excluded.timezone;
end;
$$;
revoke all on function public.set_my_timezone(text) from public, anon, authenticated;
grant execute on function public.set_my_timezone(text) to authenticated;

-- Minutes past midnight, now, where this person is.
create function public._local_minutes(_uid uuid)
returns integer language sql stable security definer set search_path to ''
as $$
  select (extract(hour from l.t) * 60 + extract(minute from l.t))::integer
    from (select now() at time zone coalesce(
            (select k.timezone from public.account_country_checks k where k.user_id = _uid),
            'Europe/London') as t) l;
$$;
revoke all on function public._local_minutes(uuid) from public, anon, authenticated;

-- Is _now inside the window [_start, _end) (minutes past midnight; may wrap past midnight)?
create function public._in_window(_now integer, _start integer, _end integer)
returns boolean language sql immutable set search_path to ''
as $$
  select case
    when _start is null or _end is null or _start = _end then false
    when _start < _end then _now >= _start and _now < _end
    else _now >= _start or _now < _end
  end;
$$;
revoke all on function public._in_window(integer, integer, integer) from public, anon, authenticated;

-- Everyone's own quiet hours, now in their local time.
create or replace function public._in_quiet_hours(_uid uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select coalesce((
    select public._in_window(public._local_minutes(_uid), w.quiet_start_min, w.quiet_end_min)
      from public.user_wellbeing w where w.user_id = _uid), false);
$$;

-- An under-18's night: pushes wait until morning.
create function public._in_teen_night(_uid uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select public.is_minor(_uid) and public._in_window(
           public._local_minutes(_uid),
           (public.setting_numeric('teen_quiet_start_hour', 22) * 60)::integer,
           (public.setting_numeric('teen_quiet_end_hour', 7) * 60)::integer);
$$;
revoke all on function public._in_teen_night(uuid) from public, anon, authenticated;
grant execute on function public._in_teen_night(uuid) to service_role;

-- send-push (service role) calls _in_quiet_hours. Live already allows it; a database built
-- from these migrations alone didn't, so say so explicitly.
grant execute on function public._in_quiet_hours(uuid) to service_role;
