-- Parent approval (20261202120000_parent_approval): an under-16 can't go public without a
-- parent's approval — by the parent's own Phixr account or by the email link — and the
-- parent can withdraw it. 16- and 17-year-olds are the positive control throughout.

begin;

create extension if not exists pgtap with schema extensions;

select plan(31);

-- Uma: 14. Sid: 17. Pat: adult (Uma's parent). Ann: another adult.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('f9e00000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'tpa-' || n || '@test.local', 'x', now(), now(), now(),
       '{"provider":"email"}', '{}'
  from unnest(array['01','02','11','12']) as n;
insert into public.profiles (id, handle, display_name, date_of_birth) values
  ('f9e00000-0000-0000-0000-000000000001', 'tpa_uma', 'Uma', (now() - interval '14 years 2 months')::date),
  ('f9e00000-0000-0000-0000-000000000002', 'tpa_sid', 'Sid', (now() - interval '17 years 2 months')::date),
  ('f9e00000-0000-0000-0000-000000000011', 'tpa_pat', 'Pat', '1985-01-01'),
  ('f9e00000-0000-0000-0000-000000000012', 'tpa_ann', 'Ann', '1985-01-01');

-- Parent approval is switched on per country (20261202130000_country_teen_rules). No country
-- needs it yet, so this test turns it on for one, inside the test only.
update public.country_rules set parent_public_below = 16 where code = 'NZ';
update public.profiles set country = 'NZ' where handle like 'tpa\_%';

create function pg_temp.uid(_n text) returns uuid language sql as $$
  select ('f9e00000-0000-0000-0000-0000000000' || _n)::uuid;
$$;
create function pg_temp.as_user(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'f9e00000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.uma_public() returns boolean language sql as $$
  select not is_private from public.profiles where id = 'f9e00000-0000-0000-0000-000000000001';
$$;
grant execute on function pg_temp.uid(text), pg_temp.as_user(text), pg_temp.uma_public() to authenticated;

-- ---------------------------------------------------------------------------
-- The rule
select ok(not pg_temp.uma_public(), 'An under-16 starts private');
select throws_like($$ update public.profiles set is_private = false where id = pg_temp.uid('01') $$,
  '%parent_approval_needed%', 'An under-16 can''t go public without a parent');
select lives_ok($$ update public.profiles set is_private = false where id = pg_temp.uid('02') $$,
  'Control: a 17-year-old can go public themselves');

select pg_temp.as_user('01');
set local role authenticated;
select ok((select under_16 and status is null from public.my_parent_approval()), 'Settings knows she''s under 16 with no request yet');
reset role;
select pg_temp.as_user('02');
set local role authenticated;
select ok(not (select under_16 from public.my_parent_approval()), 'Control: a 17-year-old doesn''t need a parent');
select throws_like($$ select public.request_parent_approval('tpa_pat') $$, '%isn''t needed%',
  '...and can''t ask one');
reset role;

-- ---------------------------------------------------------------------------
-- A parent with a Phixr account
select pg_temp.as_user('01');
set local role authenticated;
select throws_like($$ select public.request_parent_approval('tpa_sid') $$, '%18 or over%',
  'An under-18 can''t be the parent');
create temp table req as select public.request_parent_approval('@tpa_pat') as id;
select ok((select id from req) is not null, 'She asks her parent''s account');
select is((select status from public.my_parent_approval()), 'pending', '...and sees it waiting');
reset role;
select ok(exists (select 1 from public.notifications where user_id = pg_temp.uid('11') and type = 'parent_request'),
  'The parent gets an alert');
grant select on req to authenticated;

select pg_temp.as_user('12');
set local role authenticated;
select is_empty($$ select 1 from public.get_parent_request((select id from req)) $$,
  'Another adult can''t see the request');
select throws_like($$ select public.respond_parent_request((select id from req), true, 'mother', true) $$,
  '%not found%', '...or answer it');
reset role;

select pg_temp.as_user('11');
set local role authenticated;
select is((select child_handle from public.get_parent_request((select id from req))), 'tpa_uma',
  'The parent sees who''s asking');
select throws_like($$ select public.respond_parent_request((select id from req), true, 'mother', false) $$,
  '%confirm%', 'Approving needs "I''m their parent or guardian"');
select throws_like($$ select public.respond_parent_request((select id from req), true, 'uncle-ish', true) $$,
  '%how you''re related%', '...and how they''re related');
select is(public.respond_parent_request((select id from req), true, 'mother', true), 'approved', 'The parent approves');
reset role;
select ok(pg_temp.uma_public(), '...and her account is public');
select ok(exists (select 1 from public.notifications where user_id = pg_temp.uid('01')
                    and type = 'parent_update' and payload->>'outcome' = 'approved'), '...and she''s told');

update public.profiles set is_private = true where id = pg_temp.uid('01');
select lives_ok($$ update public.profiles set is_private = false where id = pg_temp.uid('01') $$,
  'With approval she can go private and public again herself');

select pg_temp.as_user('11');
set local role authenticated;
select ok(public.withdraw_parent_approval((select id from req)), 'The parent withdraws');
reset role;
select ok(not pg_temp.uma_public(), '...and her account is private again');
select throws_like($$ update public.profiles set is_private = false where id = pg_temp.uid('01') $$,
  '%parent_approval_needed%', '...and she can''t go public');

-- ---------------------------------------------------------------------------
-- A parent by email (the Edge Function's calls, as the service role)
select ok(not has_function_privilege('authenticated', 'public.parent_email_decide(text, boolean, text, text, text, date, boolean)', 'execute')
          and not has_function_privilege('anon', 'public.parent_email_decide(text, boolean, text, text, text, date, boolean)', 'execute'),
  'Only the server can decide an email approval');
select throws_like($$ select public.parent_email_request(pg_temp.uid('01'), 'TPA-02@test.local', 'h0') $$,
  '%parent''s own email%', 'An under-18''s email can''t be the parent''s');
select lives_ok($$ select public.parent_email_request(pg_temp.uid('01'), 'Mum@Example.com', 'h1') $$,
  'She asks by email');
select throws_like($$ select public.parent_email_decide('h1', true, 'Mum', 'mother', 'other@example.com', '1985-01-01', true) $$,
  '%this link was sent to%', 'The parent must give the email the link went to');
select throws_like($$ select public.parent_email_decide('h1', true, 'Mum', 'mother', 'mum@example.com', (now() - interval '15 years')::date, true) $$,
  '%18 or over%', '...and a date of birth showing 18 or over');
select is(public.parent_email_decide('h1', true, 'Mum', 'mother', 'mum@example.com', '1985-01-01', true), 'approved',
  'With name, relationship, email and date of birth, the parent approves');
select ok(pg_temp.uma_public(), '...and her account is public');
select ok(public.parent_email_withdraw('h1') and not pg_temp.uma_public(),
  'The same link withdraws it, and she''s private again');

-- Control: the same 14-year-old in a country that doesn't ask for a parent can go public.
update public.profiles set country = 'TH' where id = pg_temp.uid('01');
select lives_ok($$ update public.profiles set is_private = false where id = pg_temp.uid('01') $$,
  'Where the country doesn''t ask for a parent, she can go public herself');

select * from finish();
rollback;
