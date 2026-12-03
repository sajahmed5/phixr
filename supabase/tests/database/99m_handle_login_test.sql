-- Username sign-in (20261203130000_handle_login): the email lookup and the wrong-try
-- counter are server-only, and the limits stop guessing. Each limit has a control showing
-- the try just below it is still allowed.

begin;

create extension if not exists pgtap with schema extensions;

select plan(17);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values ('00000000-0000-0000-0000-000000000000', 'e9b10000-0000-0000-0000-000000000001',
        'authenticated', 'authenticated', 'hl-one@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}');
insert into public.profiles (id, handle, display_name, date_of_birth, country)
values ('e9b10000-0000-0000-0000-000000000001', 'hl_one', 'One', '1990-01-01', 'GB');

-- 1. Nobody in the app can use any of it --------------------------------------------------
select ok(not has_function_privilege('anon', 'public.email_for_handle(text)', 'execute'),
  'Signed-out people cannot turn a username into an email');
select ok(not has_function_privilege('authenticated', 'public.email_for_handle(text)', 'execute'),
  'Signed-in people cannot turn a username into an email');
select ok(not has_function_privilege('anon', 'public.record_handle_login_attempt(text, text, text)', 'execute')
      and not has_function_privilege('authenticated', 'public.record_handle_login_attempt(text, text, text)', 'execute')
      and not has_function_privilege('anon', 'public.handle_login_allowed(text, text, text)', 'execute')
      and not has_function_privilege('authenticated', 'public.handle_login_allowed(text, text, text)', 'execute'),
  'The app cannot read or reset the wrong-try counter');
select ok(not has_table_privilege('anon', 'public.handle_login_attempts', 'select')
      and not has_table_privilege('authenticated', 'public.handle_login_attempts', 'select')
      and not has_table_privilege('authenticated', 'public.handle_login_attempts', 'delete'),
  'The wrong-try table is closed to the app');
select ok((select relrowsecurity from pg_class where oid = 'public.handle_login_attempts'::regclass),
  'The wrong-try table has row level security on');
select ok(has_function_privilege('service_role', 'public.email_for_handle(text)', 'execute'),
  'Control: the server function can look the email up');

-- 2. The lookup ----------------------------------------------------------------------------
select is(public.email_for_handle('HL_One '), 'hl-one@test.local',
  'A username finds its email, whatever the capitals or spaces');
select is(public.email_for_handle('nobody_here'), null, 'An unknown username finds nothing');

-- 3. Sign-in limit: 5 wrong passwords per username in 15 minutes ---------------------------
select public.record_handle_login_attempt('hl_one', '10.0.0.1', 'sign_in') from generate_series(1, 4);
select ok(public.handle_login_allowed('hl_one', '10.0.0.1', 'sign_in'), 'Control: 4 wrong tries can still try');
select public.record_handle_login_attempt('hl_one', '10.0.0.1', 'sign_in');
select ok(not public.handle_login_allowed('hl_one', '10.0.0.1', 'sign_in'), 'After 5 wrong tries the username waits');
select ok(not public.handle_login_allowed('HL_ONE', '10.9.9.9', 'sign_in'),
  'A different address or capitals do not get round the username limit');
update public.handle_login_attempts set at = now() - interval '16 minutes' where handle = 'hl_one';
select ok(public.handle_login_allowed('hl_one', '10.0.0.1', 'sign_in'), 'Fifteen minutes later it can try again');

-- 4. Sign-in limit: 20 wrong tries from one address in 15 minutes ---------------------------
select public.record_handle_login_attempt('guess_' || n, '10.0.0.2', 'sign_in') from generate_series(1, 19) n;
select ok(public.handle_login_allowed('someone_new', '10.0.0.2', 'sign_in'), 'Control: 19 wrong tries from one address can still try');
select public.record_handle_login_attempt('guess_20', '10.0.0.2', 'sign_in');
select ok(not public.handle_login_allowed('someone_new', '10.0.0.2', 'sign_in'),
  'After 20 wrong tries across usernames, that address waits');

-- 5. Reset limit: 3 emails per username an hour --------------------------------------------
select public.record_handle_login_attempt('hl_one', '10.0.0.3', 'reset') from generate_series(1, 2);
select ok(public.handle_login_allowed('hl_one', '10.0.0.3', 'reset'), 'Control: a third reset email is allowed');
select public.record_handle_login_attempt('hl_one', '10.0.0.3', 'reset');
select ok(not public.handle_login_allowed('hl_one', '10.0.0.3', 'reset'), 'A fourth reset email within the hour is not');

-- 6. Anything else is refused --------------------------------------------------------------
select ok(not public.handle_login_allowed('hl_one', '10.0.0.4', 'other'), 'An unknown kind of try is refused');

select * from finish();
rollback;
