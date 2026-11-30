-- ============================================================================
-- 20261130240000_account_ticks
--
-- The orange tick, for many accounts at once. The app asks by handle (every list
-- it shows has one) and gets back only the accounts that have a tick:
--   { "handle": "company" | "person" }
-- The rule itself stays in account_tick (20261130220000). Same reach as profiles:
-- nothing about someone you've blocked, or who has blocked you.
-- ============================================================================

create function public.account_ticks(_handles text[])
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(jsonb_object_agg(t.handle, t.tick), '{}'::jsonb)
  from (
    select p.handle, public.account_tick(p.id) as tick
    from public.profiles p
    where p.handle = any(_handles[1:100])
      -- Cheap test first: most accounts have neither.
      and (p.account_type = 'business' or p.verified)
      and not public.is_blocked_with(p.id)
  ) t
  where t.tick is not null;
$$;

revoke all on function public.account_ticks(text[]) from public, anon;
grant execute on function public.account_ticks(text[]) to authenticated, service_role;
