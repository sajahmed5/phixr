-- ============================================================================
-- 20261130180000_other_session_count
--
-- Saj, 2026-11-30: Sign out asks "this device or all devices?" when you're signed
-- in elsewhere. Returns how many OTHER live sessions the caller has — a number
-- only, for the caller only. 0 when the token carries no session id (then the
-- app just offers this device).
-- ============================================================================

create or replace function public.my_other_session_count()
returns integer
language sql
stable
security definer
set search_path to ''
as $$
  select count(*)::integer
  from auth.sessions s
  where s.user_id = auth.uid()
    and s.id::text <> (auth.jwt() ->> 'session_id')
    and (s.not_after is null or s.not_after > now());
$$;

revoke all on function public.my_other_session_count() from public, anon;
grant execute on function public.my_other_session_count() to authenticated;
