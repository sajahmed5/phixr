-- Rollback for 20261202070000_own_email_check.
-- email_confirmed() goes back to asking Supabase. Switch Supabase's "Confirm email" back
-- ON before running this: with it off, Supabase treats every address as confirmed, so
-- nothing would wait for a confirmed email any more.

drop trigger if exists email_check_new on auth.users;
drop trigger if exists email_check_changed on auth.users;
drop function if exists public.tg_email_check_start();
drop function if exists public.confirm_my_email();

create or replace function public.email_confirmed(_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  -- An account with no email (none today) has nothing to confirm.
  select coalesce((select u.email_confirmed_at is not null or coalesce(u.email, '') = ''
                   from auth.users u where u.id = _uid), true);
$$;
revoke all on function public.email_confirmed(uuid) from public, anon, authenticated;

drop table if exists public.email_checks;
