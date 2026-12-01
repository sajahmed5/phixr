-- Backup-code guess limiting (launch plan Phase 3): 5 failures within
-- 15 minutes lock recovery for 1 hour and notify the user once; stale
-- failures don't count; the attempts table is sealed off from clients.

begin;

create extension if not exists pgtap with schema extensions;

select plan(14);

-- ---------------------------------------------------------------------------
-- Fixtures.
-- ---------------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'a1111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'mfa-test-alice@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b2222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'mfa-test-stale@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}');

insert into public.profiles (id, handle, display_name, date_of_birth) values
  ('a1111111-1111-1111-1111-111111111111', 'mfa_alice', 'Mfa Alice', '1990-01-01'),
  ('b2222222-2222-2222-2222-222222222222', 'mfa_stale', 'Mfa Stale', '1990-01-01');

-- ---------------------------------------------------------------------------
-- The lockout logic.
-- ---------------------------------------------------------------------------
select is(public.mfa_recover_locked_until('a1111111-1111-1111-1111-111111111111'),
  null, 'No failures: not locked');

select is(public.mfa_recover_note_failure('a1111111-1111-1111-1111-111111111111'),
  null, '1st failure does not lock');
select is(public.mfa_recover_note_failure('a1111111-1111-1111-1111-111111111111'),
  null, '2nd failure does not lock');
select is(public.mfa_recover_note_failure('a1111111-1111-1111-1111-111111111111'),
  null, '3rd failure does not lock');
select is(public.mfa_recover_note_failure('a1111111-1111-1111-1111-111111111111'),
  null, '4th failure does not lock');
select is(public.mfa_recover_locked_until('a1111111-1111-1111-1111-111111111111'),
  null, 'Still not locked after 4 failures');

select ok(public.mfa_recover_note_failure('a1111111-1111-1111-1111-111111111111')
            between now() + interval '59 minutes' and now() + interval '61 minutes',
  '5th failure locks for about an hour');
select ok(public.mfa_recover_locked_until('a1111111-1111-1111-1111-111111111111') > now(),
  'And the user now reads as locked');

select is((select count(*)::int from public.notifications
           where user_id = 'a1111111-1111-1111-1111-111111111111'
             and type = 'backup_code_attempts'), 1,
  'Exactly one security notification was sent at the crossing');

-- A burst whose hour-long lock has already expired does not lock any more.
insert into public.mfa_recover_attempts (user_id, attempted_at)
select 'b2222222-2222-2222-2222-222222222222', now() - interval '70 minutes'
from generate_series(1, 5);
select is(public.mfa_recover_locked_until('b2222222-2222-2222-2222-222222222222'),
  null, 'A five-failure burst from 70 minutes ago no longer locks');

-- Five SLOW failures (20 minutes apart — never 5 inside 15 minutes) never lock.
delete from public.mfa_recover_attempts
 where user_id = 'b2222222-2222-2222-2222-222222222222';
insert into public.mfa_recover_attempts (user_id, attempted_at)
select 'b2222222-2222-2222-2222-222222222222', now() - (n * interval '20 minutes')
from generate_series(0, 4) n;
select is(public.mfa_recover_locked_until('b2222222-2222-2222-2222-222222222222'),
  null, 'Five failures spread 20 minutes apart never lock');

-- A successful recovery clears the slate (what the edge function does).
delete from public.mfa_recover_attempts
 where user_id = 'a1111111-1111-1111-1111-111111111111';
select is(public.mfa_recover_locked_until('a1111111-1111-1111-1111-111111111111'),
  null, 'Clearing the attempts unlocks');

-- ---------------------------------------------------------------------------
-- Clients can touch none of it.
-- ---------------------------------------------------------------------------
create function pg_temp.reads_nothing(_sql text) returns boolean
language plpgsql as $helper$
declare _n bigint;
begin
  execute 'select count(*) from (' || _sql || ') q' into _n;
  return _n = 0;
exception when insufficient_privilege then
  return true;
end $helper$;
grant execute on function pg_temp.reads_nothing(text) to authenticated, anon;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"a1111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

select ok(pg_temp.reads_nothing('select 1 from public.mfa_recover_attempts'),
  'The attempts table gives clients nothing, even their own rows');
select throws_ok($$ select public.mfa_recover_note_failure('a1111111-1111-1111-1111-111111111111') $$,
  '42501', null,
  'Clients cannot call the lockout functions');

select * from finish();

rollback;
