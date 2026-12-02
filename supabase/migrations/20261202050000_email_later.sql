-- 20261202050000_email_later (built 1 December as 20261201170000; renumbered 2 December
-- so it comes after everything already live).
--
-- People can come in before confirming their email. Until they do, they can look around,
-- like, follow and write their name and bio. Posting, stories, comments, messages, photos on
-- the profile, promoting, and asking for a business approval or a tick wait for the link.
--
-- Enforced here, whatever the app does. Nobody is affected today: every account with a
-- profile is confirmed, and new ones only arrive unconfirmed once the sign-in setting
-- "Allow unverified email sign in" is on.

create function public.email_confirmed(_uid uuid)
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
-- For the storage rules below. It only ever says yes or no about the person asking.
create function public.my_email_confirmed()
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select public.email_confirmed(auth.uid());
$$;
revoke all on function public.my_email_confirmed() from public, anon, authenticated;
grant execute on function public.my_email_confirmed() to authenticated;

create function public.tg_confirm_email()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if not public.email_confirmed((to_jsonb(new) ->> tg_argv[0])::uuid) then
    raise exception 'confirm_email' using hint = 'Confirm your email first.';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_confirm_email() from public, anon, authenticated;

create trigger a_confirm_email before insert on public.posts
  for each row execute function public.tg_confirm_email('user_id');
create trigger a_confirm_email before insert on public.stories
  for each row execute function public.tg_confirm_email('user_id');
create trigger a_confirm_email before insert on public.comments
  for each row execute function public.tg_confirm_email('user_id');
create trigger a_confirm_email before insert on public.messages
  for each row execute function public.tg_confirm_email('sender_id');
create trigger a_confirm_email before insert on public.boosts
  for each row execute function public.tg_confirm_email('owner_id');
create trigger a_confirm_email before insert on public.business_places
  for each row execute function public.tg_confirm_email('business_id');
create trigger a_confirm_email before insert on public.business_venues
  for each row execute function public.tg_confirm_email('business_id');
create trigger a_confirm_email before update of status on public.business_applications
  for each row when (new.status = 'submitted' and old.status is distinct from 'submitted')
  execute function public.tg_confirm_email('business_id');
create trigger a_confirm_email before update of status on public.tick_requests
  for each row when (new.status = 'submitted' and old.status is distinct from 'submitted')
  execute function public.tg_confirm_email('user_id');
create trigger a_confirm_email before insert or update of scheduled_at on public.post_drafts
  for each row when (new.scheduled_at is not null)
  execute function public.tg_confirm_email('user_id');
create trigger a_confirm_email_new before insert on public.profiles
  for each row when (new.avatar_url is not null or new.cover_url is not null)
  execute function public.tg_confirm_email('id');
create trigger a_confirm_email before update of avatar_url, cover_url on public.profiles
  for each row when ((new.avatar_url is distinct from old.avatar_url and new.avatar_url is not null)
                  or (new.cover_url is distinct from old.cover_url and new.cover_url is not null))
  execute function public.tg_confirm_email('id');

-- Files too, except a bug report's screenshot.
create policy objects_confirm_email on storage.objects
  as restrictive for insert to authenticated
  with check (bucket_id = 'feedback' or public.my_email_confirmed());

-- Putting a mistyped address right before it's confirmed: 5 tries a day.
create table public.email_fixes (
  user_id uuid not null references auth.users(id) on delete cascade,
  at      timestamptz not null default now()
);
create index email_fixes_user on public.email_fixes (user_id, at);
alter table public.email_fixes enable row level security;
revoke all on public.email_fixes from public, anon, authenticated;

create function public.claim_email_fix()
returns boolean
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _n   int;
begin
  if _uid is null or public.email_confirmed(_uid) then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('email_fix:' || _uid::text, 0));
  delete from public.email_fixes where user_id = _uid and at < now() - interval '1 day';
  select count(*) into _n from public.email_fixes where user_id = _uid;
  if _n >= 5 then return false; end if;
  insert into public.email_fixes (user_id) values (_uid);
  return true;
end;
$$;
revoke all on function public.claim_email_fix() from public, anon, authenticated;
grant execute on function public.claim_email_fix() to authenticated;
