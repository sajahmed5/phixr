-- ============================================================================
-- 20261130300000_two_step
--
-- Two-step login is checked on the server: once it's on, a session that signed in
-- with the password alone can't read or change anything until the code is entered.
-- ============================================================================
create function public.two_step_ok()
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or not exists (select 1 from auth.mfa_factors f
                     where f.user_id = auth.uid() and f.status = 'verified');
$$;
revoke all on function public.two_step_ok() from public;
grant execute on function public.two_step_ok() to anon, authenticated, service_role;

-- Runs before every request to the database address (tables and functions).
create function public.check_two_step()
returns void
language plpgsql
stable
security definer
set search_path to ''
as $$
begin
  if coalesce(auth.role(), '') = 'authenticated' and not public.two_step_ok() then
    raise sqlstate 'PT403' using message = 'two_step_required';
  end if;
end;
$$;
revoke all on function public.check_two_step() from public;
grant execute on function public.check_two_step() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'public.check_two_step';

-- Live message updates and file access don't go through that check.
create policy messages_two_step on public.messages as restrictive for all to authenticated
  using ((select public.two_step_ok()));
create policy conversation_members_two_step on public.conversation_members as restrictive for all to authenticated
  using ((select public.two_step_ok()));
create policy objects_two_step on storage.objects as restrictive for all to authenticated
  using ((select public.two_step_ok()));

notify pgrst, 'reload config';
