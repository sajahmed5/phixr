-- Phixr's own record of who has confirmed their email. A new account waits until it
-- logs in through an email link sent after the wait began; Supabase marking the address
-- confirmed by itself doesn't count. A changed address waits again. Each "still waiting"
-- has a matching "now confirmed", so a broken fixture can't pass silently.

begin;

create extension if not exists pgtap with schema extensions;

select plan(14);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'e0a11111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'Own-New@test.local', 'x', null, now(), now(), '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'e0b22222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'own-old@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}');

create function pg_temp.login(_uid uuid, _method text, _at timestamptz) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', _uid, 'role', 'authenticated',
    'amr', json_build_array(json_build_object('method', _method, 'timestamp', extract(epoch from _at)::bigint))
  )::text, true);
$$;

-- Who starts waiting.
select ok(not public.email_confirmed('e0a11111-1111-1111-1111-111111111111'), 'A new account waits for its email to be confirmed');
select ok(public.email_confirmed('e0b22222-2222-2222-2222-222222222222'), 'An account made already confirmed doesn''t wait');

-- Supabase confirming the address by itself (what "Confirm email" off does) doesn't count.
update auth.users set email_confirmed_at = now() where id = 'e0a11111-1111-1111-1111-111111111111';
select ok(not public.email_confirmed('e0a11111-1111-1111-1111-111111111111'), 'Supabase marking it confirmed doesn''t end the wait');

-- Only a login from an email link ends it.
select pg_temp.login('e0a11111-1111-1111-1111-111111111111', 'password', now());
set local role authenticated;
select is(public.confirm_my_email(), false, 'A password login can''t confirm the email');
reset role;
select ok(not public.email_confirmed('e0a11111-1111-1111-1111-111111111111'), '...and it still waits');

select pg_temp.login('e0a11111-1111-1111-1111-111111111111', 'magiclink', now());
set local role authenticated;
select is(public.confirm_my_email(), true, 'A login from the email link confirms it');
reset role;
select ok(public.email_confirmed('e0a11111-1111-1111-1111-111111111111'), '...and it no longer waits');

-- A new address waits again, and an old link can't confirm it.
update auth.users set email = 'own-new-2@test.local' where id = 'e0a11111-1111-1111-1111-111111111111';
select ok(not public.email_confirmed('e0a11111-1111-1111-1111-111111111111'), 'Changing the email starts a new wait');
select pg_temp.login('e0a11111-1111-1111-1111-111111111111', 'magiclink', now() - interval '1 hour');
set local role authenticated;
select is(public.confirm_my_email(), false, 'A link login from before the change can''t confirm the new address');
reset role;
select pg_temp.login('e0a11111-1111-1111-1111-111111111111', 'otp', now());
set local role authenticated;
select is(public.confirm_my_email(), true, 'A fresh link login confirms the new address');
reset role;
select ok(public.email_confirmed('e0a11111-1111-1111-1111-111111111111'), '...and it no longer waits');

-- Who can reach what.
select ok(not has_function_privilege('anon', 'public.confirm_my_email()', 'execute'), 'Visitors can''t call confirm_my_email');
select ok(has_function_privilege('authenticated', 'public.confirm_my_email()', 'execute'), 'Signed-in people can');
select ok((select relrowsecurity from pg_class where oid = 'public.email_checks'::regclass)
          and not has_table_privilege('authenticated', 'public.email_checks', 'select'),
  'The record is locked: row level security on, and signed-in people can''t read it');

select * from finish();

rollback;
