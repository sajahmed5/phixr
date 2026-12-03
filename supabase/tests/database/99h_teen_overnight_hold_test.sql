-- Overnight hold (20261202150000_teen_overnight_hold): an under-18's pushes wait during
-- the night in their own time zone; adults aren't affected; only real time zones are kept;
-- and the push function can use both night checks.

begin;

create extension if not exists pgtap with schema extensions;

select plan(11);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('f9b10000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'toh-' || n || '@test.local', 'x', now(), now(), now(),
       '{"provider":"email"}', '{}'
  from unnest(array['01','09']) as n;
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('f9b10000-0000-0000-0000-000000000001', 'toh_teen',  'Teen',  (now() - interval '15 years 2 months')::date, 'TH'),
  ('f9b10000-0000-0000-0000-000000000009', 'toh_adult', 'Adult', '1990-01-01', 'TH');

create function pg_temp.be(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'f9b10000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true)
$$;
grant execute on function pg_temp.be(text) to authenticated;

-- The window itself, including one that crosses midnight.
select ok(public._in_window(23 * 60, 22 * 60, 7 * 60), '11pm is inside 10pm-7am');
select ok(public._in_window(3 * 60, 22 * 60, 7 * 60), '3am is inside 10pm-7am');
select ok(not public._in_window(12 * 60, 22 * 60, 7 * 60), 'Control: noon is outside');

-- Time zones from the phone: only real ones are kept.
select pg_temp.be('01');
set local role authenticated;
select public.set_my_timezone('Mars/Olympus_Mons');
select public.set_my_timezone('Asia/Bangkok');
reset role;
select is((select timezone from public.account_country_checks where user_id = 'f9b10000-0000-0000-0000-000000000001'),
  'Asia/Bangkok', 'A real time zone is kept (a made-up one was ignored)');
select is(public._local_minutes('f9b10000-0000-0000-0000-000000000001'),
  (extract(hour from now() at time zone 'Asia/Bangkok') * 60 + extract(minute from now() at time zone 'Asia/Bangkok'))::integer,
  'Local time is worked out in that zone');

-- Make "night" the hour it is now in Bangkok, so the test doesn't depend on the clock.
update public.platform_settings set value = to_jsonb(extract(hour from now() at time zone 'Asia/Bangkok')::integer)
 where key = 'teen_quiet_start_hour';
update public.platform_settings set value = to_jsonb(((extract(hour from now() at time zone 'Asia/Bangkok')::integer + 1) % 24))
 where key = 'teen_quiet_end_hour';
select ok(public._in_teen_night('f9b10000-0000-0000-0000-000000000001'), 'A teen''s pushes are held during their night');
select ok(not public._in_teen_night('f9b10000-0000-0000-0000-000000000009'), 'Control: an adult''s aren''t');
update public.platform_settings set value = to_jsonb(((extract(hour from now() at time zone 'Asia/Bangkok')::integer + 2) % 24))
 where key = 'teen_quiet_start_hour';
update public.platform_settings set value = to_jsonb(((extract(hour from now() at time zone 'Asia/Bangkok')::integer + 3) % 24))
 where key = 'teen_quiet_end_hour';
select ok(not public._in_teen_night('f9b10000-0000-0000-0000-000000000001'), 'Control: and not during their day');

-- Who can ask.
select ok(has_function_privilege('service_role', 'public._in_teen_night(uuid)', 'execute')
          and has_function_privilege('service_role', 'public._in_quiet_hours(uuid)', 'execute'),
  'The push function can check both night rules');
select ok(not has_function_privilege('authenticated', 'public._in_teen_night(uuid)', 'execute'),
  'Signed-in users can''t');
select ok(not has_function_privilege('anon', 'public.set_my_timezone(text)', 'execute'),
  'Visitors can''t set a time zone');

select * from finish();
rollback;
