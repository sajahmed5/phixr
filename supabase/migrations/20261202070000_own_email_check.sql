-- ============================================================================
-- 20261202070000_own_email_check
--
-- Phixr keeps its own record of who has confirmed their email.
--
-- Supabase won't sign in an account whose email isn't confirmed (its "allow unverified
-- email sign in" setting is ignored), so new people couldn't get in before tapping the
-- link. The fix: Supabase lets everyone in ("Confirm email" switched off, which makes it
-- treat every address as confirmed), and this table says who really has confirmed.
-- Everything that waits for a confirmed email (20261202050000_email_later) asks
-- email_confirmed(), which now reads this table.
--
--   * A new account starts waiting. So does an account whose email changes.
--   * Accounts that were already confirmed, and accounts made already confirmed, don't.
--   * confirm_my_email() ends the wait, but only for a login that came from an email link
--     sent after the wait began (the login token says how it was made, and nobody can
--     forge it). Only someone who can open that inbox gets such a link.
--
-- Saj, 2 December 2026.
-- ============================================================================

create table public.email_checks (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  email         text not null,            -- the address waiting, in lower case
  waiting_since timestamptz not null default now(),
  confirmed_at  timestamptz
);
alter table public.email_checks enable row level security;
revoke all on public.email_checks from public, anon, authenticated;

-- Accounts already waiting for Supabase's link keep waiting, now for ours.
insert into public.email_checks (user_id, email)
select u.id, lower(u.email)
  from auth.users u
 where u.email_confirmed_at is null and coalesce(u.email, '') <> ''
on conflict (user_id) do nothing;

create function public.tg_email_check_start()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  -- On sign-up Supabase saves the account first and marks it confirmed a moment later
  -- (when "Confirm email" is off), so a new account always starts here unconfirmed.
  if tg_op = 'INSERT' and new.email_confirmed_at is not null then
    return null;
  end if;
  if coalesce(new.email, '') = '' then
    return null;
  end if;
  insert into public.email_checks (user_id, email)
  values (new.id, lower(new.email))
  on conflict (user_id) do update
    set email = excluded.email, waiting_since = now(), confirmed_at = null;
  return null;
end;
$$;
revoke all on function public.tg_email_check_start() from public, anon, authenticated;

create trigger email_check_new
  after insert on auth.users
  for each row execute function public.tg_email_check_start();
create trigger email_check_changed
  after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function public.tg_email_check_start();

-- Confirmed unless something is waiting.
create or replace function public.email_confirmed(_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select not exists (
    select 1 from public.email_checks c where c.user_id = _uid and c.confirmed_at is null
  );
$$;
revoke all on function public.email_confirmed(uuid) from public, anon, authenticated;

create function public.confirm_my_email()
returns boolean
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid   uuid := auth.uid();
  _since timestamptz;
begin
  if _uid is null then
    return false;
  end if;
  select c.waiting_since into _since
    from public.email_checks c where c.user_id = _uid and c.confirmed_at is null;
  if _since is null then
    return true;  -- nothing waiting
  end if;
  -- The login must have come from an email link sent since the wait began (a minute's
  -- slack: a changed address starts waiting in the same moment its link is used).
  if not exists (
    select 1 from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]'::jsonb)) a
     where a ->> 'method' in ('magiclink', 'otp', 'email/signup', 'email_change', 'recovery', 'invite')
       and (a ->> 'timestamp')::numeric >= extract(epoch from _since) - 60
  ) then
    return false;
  end if;
  update public.email_checks c
     set confirmed_at = now()
   where c.user_id = _uid and c.confirmed_at is null
     and c.email = (select lower(u.email) from auth.users u where u.id = _uid);
  return found;
end;
$$;
revoke all on function public.confirm_my_email() from public, anon, authenticated;
grant execute on function public.confirm_my_email() to authenticated;
