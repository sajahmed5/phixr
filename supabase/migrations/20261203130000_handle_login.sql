-- Sign in with a username as well as an email (Saj, 3 December 2026).
--
-- The handle-login server function looks the account's email up itself and signs in on
-- the server, so a username never turns into an email address on anyone's phone. Because
-- every one of those sign-ins reaches Supabase from the server, Supabase's own per-person
-- limits can't tell people apart — so we count wrong tries here and stop guessing:
--   * sign in: 5 wrong passwords per username, or 20 per internet address, in 15 minutes
--   * reset:   3 reset emails per username, or 10 per internet address, in an hour
-- Nothing here is open to the app: only the server function (service role) can use it.

create table public.handle_login_attempts (
  id bigint generated always as identity primary key,
  handle text not null,
  ip text not null,
  kind text not null check (kind in ('sign_in', 'reset')),
  at timestamptz not null default now()
);
alter table public.handle_login_attempts enable row level security;
revoke all on public.handle_login_attempts from public, anon, authenticated;
create index handle_login_attempts_handle on public.handle_login_attempts (handle, kind, at);
create index handle_login_attempts_ip on public.handle_login_attempts (ip, kind, at);

-- The email behind a username. Server only.
create function public.email_for_handle(_handle text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select u.email
    from public.profiles p
    join auth.users u on u.id = p.id
   where p.handle = lower(btrim(_handle))
   limit 1;
$$;

-- May this username / address try again right now?
create function public.handle_login_allowed(_handle text, _ip text, _kind text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case _kind
    when 'sign_in' then
      (select count(*) from public.handle_login_attempts
        where handle = lower(btrim(_handle)) and kind = 'sign_in' and at > now() - interval '15 minutes') < 5
      and (select count(*) from public.handle_login_attempts
        where ip = coalesce(nullif(_ip, ''), 'unknown') and kind = 'sign_in' and at > now() - interval '15 minutes') < 20
    when 'reset' then
      (select count(*) from public.handle_login_attempts
        where handle = lower(btrim(_handle)) and kind = 'reset' and at > now() - interval '1 hour') < 3
      and (select count(*) from public.handle_login_attempts
        where ip = coalesce(nullif(_ip, ''), 'unknown') and kind = 'reset' and at > now() - interval '1 hour') < 10
    else false
  end;
$$;

-- Note a wrong password (sign_in) or a reset request (reset). Old rows tidy themselves away.
create function public.record_handle_login_attempt(_handle text, _ip text, _kind text)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.handle_login_attempts where at < now() - interval '1 day';
  insert into public.handle_login_attempts (handle, ip, kind)
  values (lower(btrim(_handle)), coalesce(nullif(_ip, ''), 'unknown'), _kind);
$$;

revoke all on function public.email_for_handle(text) from public, anon, authenticated;
revoke all on function public.handle_login_allowed(text, text, text) from public, anon, authenticated;
revoke all on function public.record_handle_login_attempt(text, text, text) from public, anon, authenticated;
grant execute on function public.email_for_handle(text) to service_role;
grant execute on function public.handle_login_allowed(text, text, text) to service_role;
grant execute on function public.record_handle_login_attempt(text, text, text) to service_role;
