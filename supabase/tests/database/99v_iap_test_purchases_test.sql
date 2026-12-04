-- 20261204110000_iap_test_purchases: the switch that decides whether free test purchases
-- (TestFlight sandbox, Google licence testers) count. The server reads it; the app must
-- not be able to see or change it.

begin;

create extension if not exists pgtap with schema extensions;

select plan(3);

select ok(exists (select 1 from public.platform_settings where key = 'iap_allow_test_purchases'),
  'The test-purchase switch exists (without it, test purchases are refused)');
select ok(not (select client_visible from public.platform_settings where key = 'iap_allow_test_purchases'),
  'It is not sent to the app');

select set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
set local role authenticated;
select throws_ok($$ update public.platform_settings set value = '1' where key = 'iap_allow_test_purchases' $$,
  '42501', null, 'A signed-in user cannot turn test purchases on');
reset role;

select * from finish();
rollback;
