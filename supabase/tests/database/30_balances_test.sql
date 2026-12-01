-- Phase 2 security tests: money-like columns cannot be forged from the client.
-- Covers: points balance, points ledger writes, ad account balance/status.

begin;

create extension if not exists pgtap with schema extensions;

select plan(12);

-- ---------------------------------------------------------------------------
-- Fixtures.
-- ---------------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'a1111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'bal-test-alice@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b2222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'bal-test-bob@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}');

insert into public.profiles (id, handle, display_name, date_of_birth, account_type) values
  ('a1111111-1111-1111-1111-111111111111', 'bal_alice', 'Bal Alice', '1990-01-01', 'business'),
  ('b2222222-2222-2222-2222-222222222222', 'bal_bob',   'Bal Bob',   '1990-01-01', 'personal');

-- 50 points via the ledger (the trigger maintains the balance).
insert into public.points_ledger (user_id, delta, reason)
values ('a1111111-1111-1111-1111-111111111111', 50, 'seed_activity');

-- An active, funded ad account for Alice.
insert into public.ad_accounts (user_id, business_name)
values ('a1111111-1111-1111-1111-111111111111', 'Alice Ltd');
update public.ad_accounts set status = 'active', balance_pence = 1000
 where user_id = 'a1111111-1111-1111-1111-111111111111';

-- ---------------------------------------------------------------------------
-- As Alice: she cannot touch her own balances, even as the owner.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"a1111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

select ok((select points_balance = 50 from public.get_my_profile()),
  'The ledger trigger set Alice''s balance to 50 and she can read it');

select throws_ok($$ update public.profiles set points_balance = 999999
                    where id = 'a1111111-1111-1111-1111-111111111111' $$, '42501', null,
  'Alice cannot write her own points balance');
select throws_ok($$ update public.profiles set points_lifetime = 999999
                    where id = 'a1111111-1111-1111-1111-111111111111' $$, '42501', null,
  'Alice cannot write her own lifetime points');
select throws_ok($$ insert into public.points_ledger (user_id, delta, reason)
                    values ('a1111111-1111-1111-1111-111111111111', 1000, 'seed_activity') $$,
  '42501', null,
  'Alice cannot mint ledger rows');
select throws_ok($$ update public.points_ledger set delta = 1000 $$, '42501', null,
  'Alice cannot rewrite ledger rows');
select throws_ok($$ delete from public.points_ledger $$, '42501', null,
  'Alice cannot delete ledger rows');

select isnt_empty($$ select 1 from public.ad_accounts $$,
  'Alice can see her own ad account');
select throws_ok($$ update public.ad_accounts set balance_pence = 999999
                    where user_id = 'a1111111-1111-1111-1111-111111111111' $$, '42501', null,
  'Alice cannot write her ad account balance');
select throws_ok($$ update public.ad_accounts set status = 'active'
                    where user_id = 'a1111111-1111-1111-1111-111111111111' $$, '42501', null,
  'Alice cannot write her ad account status');
select lives_ok($$ update public.ad_accounts set business_name = 'Alice Limited'
                   where user_id = 'a1111111-1111-1111-1111-111111111111' $$,
  'Alice CAN update plain details like the business name (control)');

-- ---------------------------------------------------------------------------
-- As Bob: Alice's ad account is invisible and untouchable.
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"b2222222-2222-2222-2222-222222222222","role":"authenticated"}', true);

select is_empty($$ select 1 from public.ad_accounts $$,
  'Bob cannot see Alice''s ad account');

-- Bob's update silently matches zero rows; prove nothing changed.
update public.ad_accounts set business_name = 'HACKED'
 where user_id = 'a1111111-1111-1111-1111-111111111111';
reset role;
select ok((select business_name = 'Alice Limited' from public.ad_accounts
           where user_id = 'a1111111-1111-1111-1111-111111111111'),
  'Bob''s update of Alice''s ad account changed nothing');

select * from finish();

rollback;
