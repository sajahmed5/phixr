-- Country: the lowest age holds wherever someone says they live, their country is private,
-- location is never kept for under-18s, and only staff see what's on a company's record.

begin;

create extension if not exists pgtap with schema extensions;

select plan(34);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', u.id::uuid, 'authenticated', 'authenticated',
       u.email, 'x', now(), now(), now(), '{"provider":"email"}', '{}'
from (values ('a8111111-1111-1111-1111-111111111111', 'country-teen@test.local'),
             ('b8222222-2222-2222-2222-222222222222', 'country-adult@test.local'),
             ('c8333333-3333-3333-3333-333333333333', 'country-staff@test.local')) u(id, email);
insert into public.admin_users (user_id, role, display_name)
values ('c8333333-3333-3333-3333-333333333333', 'admin', 'Country Staff');

create function pg_temp.seen(_country text) returns void language sql as $$
  select set_config('request.headers', json_build_object('cf-ipcountry', _country)::text, true)
$$;
create function pg_temp.be(_id text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', _id, 'role', 'authenticated')::text, true)
$$;
-- Fifteen today, whenever the test runs.
create function pg_temp.join_at_15(_country text) returns text language sql as $$
  select format($f$insert into public.profiles (id, handle, display_name, date_of_birth, country)
    values ('a8111111-1111-1111-1111-111111111111', 'country_teen', 'Teen', %L, %L)$f$,
    (current_date - interval '15 years 30 days')::date, _country)
$$;

-- ---------------------------------------------------------------------------
-- The lowest age
-- ---------------------------------------------------------------------------
select is((select min_age from public.country_rules where code = 'AU'), 16::smallint, 'Australia is 16');
select is((select min_age from public.country_rules where code = 'GB'), 16::smallint, 'The UK is 16 (under-16 ban)');

select pg_temp.seen('GB');
select throws_ok(pg_temp.join_at_15('AU'), '23514', 'Account holders must be at least 16 years old',
  'Fifteen is too young for Australia');
select pg_temp.seen('AU');
select throws_ok(pg_temp.join_at_15('GB'), '23514', 'Account holders must be at least 16 years old',
  'Saying another country doesn''t get round the one they seem to be in');
select is(public.country_check('GB') ->> 'min_age', '16', 'The app is told the stricter age');
select throws_ok(pg_temp.join_at_15('ZZ'), null, null, 'An unknown country is refused');
select pg_temp.seen('TH');
select throws_ok($$insert into public.profiles (id, handle, display_name, date_of_birth, country, us_state)
  values ('a8111111-1111-1111-1111-111111111111', 'country_teen', 'Teen', '1990-01-01', 'GB', 'CA')$$,
  '23514', null, 'A US state only goes with the US');
select lives_ok(pg_temp.join_at_15('TH'), 'Fifteen can join in Thailand');
-- Old app versions don't send a country.
select lives_ok($$insert into public.profiles (id, handle, display_name, date_of_birth)
  values ('b8222222-2222-2222-2222-222222222222', 'country_adult', 'Adult', '1990-01-01')$$,
  'An account without a country can still be made');

-- ---------------------------------------------------------------------------
-- Private
-- ---------------------------------------------------------------------------
select pg_temp.be('a8111111-1111-1111-1111-111111111111');
set local role authenticated;
select throws_ok('select country from public.profiles', '42501', null, 'Nobody can read people''s countries');
select throws_ok($$update public.profiles set country = 'AU' where id = auth.uid()$$, '42501', null,
  'A country can''t be changed directly');
select throws_ok('select * from public.account_country_checks', '42501', null, 'The signs are for staff');
select throws_ok('select * from public.account_country_changes', '42501', null, 'So are the changes');
select throws_ok('select * from public.business_register_checks', '42501', null, 'So is what staff found');
select throws_ok('select * from public.place_presence', '42501', null, 'So is who was where');
select throws_ok('select * from public.country_rules', '42501', null, 'The rules aren''t listed');
select is((public.get_my_profile()).country, 'TH', 'You can read your own');

-- ---------------------------------------------------------------------------
-- The signs
-- ---------------------------------------------------------------------------
select lives_ok($$select public.note_my_country('GB', 'AU')$$, 'The signs are noted');
reset role;
select is((select gps from public.account_country_checks where user_id = 'a8111111-1111-1111-1111-111111111111'),
  null, 'Location is never kept for an under-18');
select is((select internet from public.account_country_checks where user_id = 'a8111111-1111-1111-1111-111111111111'),
  'TH', 'The connection''s country is');

select pg_temp.be('b8222222-2222-2222-2222-222222222222');
select public.set_my_country('GB');
select is(public.note_my_country('GB', 'AU') ->> 'ask', null, 'A trip isn''t asked about');
update public.account_country_checks set gps_since = now() - interval '15 days'
 where user_id = 'b8222222-2222-2222-2222-222222222222';
select is(public.note_my_country('GB', 'AU') ->> 'ask', 'AU', 'A fortnight away is');
select public.keep_my_country('AU');
select is(public.note_my_country('GB', 'AU') ->> 'ask', null, 'Once');

select throws_ok($$select public.set_my_country('US')$$, 'P0001', 'country: choose a state', 'The US needs a state');
select public.set_my_country('AU');
select public.set_my_country('US', 'CA');
select public.set_my_country('GB');
select throws_ok($$select public.set_my_country('AU')$$, 'P0001', 'country: changed too often',
  'Three changes a month');

-- ---------------------------------------------------------------------------
-- Companies
-- ---------------------------------------------------------------------------
update public.profiles set account_type = 'business' where id = 'b8222222-2222-2222-2222-222222222222';
select is(public.save_business_application('{"trading_name":"A","registered_name":"A Ltd","business_type":"x",
    "works":["online"],"country":"PK","company_number":" 00-12345/a "}') ->> 'company_number',
  '00-12345/A', 'Another country''s number is kept as it is');
select throws_ok($$select public.save_business_application('{"country":"GB"}')$$, '23514', null,
  'It isn''t a UK number');
-- A business application needs a live video before it's sent (20261203160000).
insert into public.proof_files (user_id, subject, subject_id, kind, path, numbers, status)
select business_id, 'company', id, 'video', business_id || '/country-test.mp4', '1 2 3 4 5', 'ready'
  from public.business_applications where business_id = 'b8222222-2222-2222-2222-222222222222';
select lives_ok($$select public.submit_business_application()$$, 'It can be sent');
select throws_ok($$select public.record_register_check(
    (select id from public.business_applications where business_id = 'b8222222-2222-2222-2222-222222222222'),
    'b8222222-2222-2222-2222-222222222222', 'match')$$, 'P0001', 'decide: not staff',
  'Only staff save what a register says');
select lives_ok($$select public.record_register_check(
    (select id from public.business_applications where business_id = 'b8222222-2222-2222-2222-222222222222'),
    'c8333333-3333-3333-3333-333333333333', 'match', 'seen')$$, 'Staff can');
select is((select count(*)::int from public.admin_audit_log where action = 'business_register_check'
           and target_user_id = 'b8222222-2222-2222-2222-222222222222'), 1, 'And it''s in the audit log');

-- ---------------------------------------------------------------------------
-- "I'm here now"
-- ---------------------------------------------------------------------------
insert into public.venues (id, provider, provider_place_id, name, lat, lon)
values ('d8000000-0000-0000-0000-000000000001', 'apple', 'country-test', 'Country Test', 53.4, -2.2);
insert into public.business_venues (business_id, venue_id)
values ('b8222222-2222-2222-2222-222222222222', 'd8000000-0000-0000-0000-000000000001');
select is(public.confirm_at_place('claim', 'd8000000-0000-0000-0000-000000000001', 53.5, -2.2), false,
  'Eleven kilometres away isn''t there');
select is(public.confirm_at_place('claim', 'd8000000-0000-0000-0000-000000000001', 53.4005, -2.2), true,
  'Fifty metres away is');
select throws_ok($$select public.confirm_at_place('claim', gen_random_uuid(), 53.4, -2.2)$$, 'P0001',
  'presence: not open', 'Only a place of yours that''s being checked');

select * from finish();

rollback;
