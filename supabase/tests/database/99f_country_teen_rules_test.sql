-- Teen rules by country (20261202130000_country_teen_rules): the strictest of home country,
-- last-seen connection and the connection right now applies, so a trip or a VPN can only
-- add rules; and joining ages count a country's parent-consent age.

begin;

create extension if not exists pgtap with schema extensions;

select plan(10);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('f9f10000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'ctr-' || n || '@test.local', 'x', now(), now(), now(),
       '{"provider":"email"}', '{}'
  from unnest(array['01','02','03','09']) as n;

create function pg_temp.seen(_country text) returns void language sql as $$
  select set_config('request.headers', json_build_object('cf-ipcountry', _country)::text, true)
$$;
create function pg_temp.be(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'f9f10000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true)
$$;
grant execute on function pg_temp.seen(text), pg_temp.be(text) to authenticated;

select pg_temp.seen('TH');
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('f9f10000-0000-0000-0000-000000000001', 'ctr_thai',  'Thai teen',  (now() - interval '16 years 2 months')::date, 'TH'),
  ('f9f10000-0000-0000-0000-000000000002', 'ctr_brit',  'UK teen',    (now() - interval '16 years 2 months')::date, 'TH'),
  ('f9f10000-0000-0000-0000-000000000003', 'ctr_moved', 'Moved teen', (now() - interval '16 years 2 months')::date, 'TH'),
  ('f9f10000-0000-0000-0000-000000000009', 'ctr_adult', 'Adult',      '1990-01-01', 'TH');
update public.profiles set country = 'GB' where handle = 'ctr_brit';

-- The person's own view, by where they're connecting from now.
select pg_temp.be('01');
set local role authenticated;
select pg_temp.seen('TH');
select is(public.my_teen_rules() ->> 'no_suggestions', 'false', 'A Thai teen in Thailand: no UK extras');
select pg_temp.seen('GB');
select is(public.my_teen_rules() ->> 'no_suggestions', 'true', 'The same teen connecting from the UK gets the UK''s rules');
reset role;

select pg_temp.be('02');
set local role authenticated;
select pg_temp.seen('TH');
select is(public.my_teen_rules() ->> 'no_suggestions', 'true', 'A UK teen on holiday in Thailand keeps the UK''s rules');
reset role;

select pg_temp.be('09');
set local role authenticated;
select is(public.my_teen_rules(), '{}'::jsonb, 'Adults have no teen switches');
reset role;

-- Others acting on a teen use her last-seen connection too.
insert into public.account_country_checks (user_id, internet) values ('f9f10000-0000-0000-0000-000000000003', 'GB');
select pg_temp.seen('TH');
grant select, insert on public.follows to authenticated;  -- the local stack lacks this grant
select pg_temp.be('09');
set local role authenticated;
select throws_like($$ insert into public.follows (follower_id, followee_id, status)
                      values ('f9f10000-0000-0000-0000-000000000009', 'f9f10000-0000-0000-0000-000000000003', 'pending') $$,
  '%adults can''t follow under-18s%', 'A teen last seen in the UK gets the UK''s follow rule');
select lives_ok($$ insert into public.follows (follower_id, followee_id, status)
                   values ('f9f10000-0000-0000-0000-000000000009', 'f9f10000-0000-0000-0000-000000000001', 'pending') $$,
  'Control: a Thai teen only seen in Thailand can get a follow request');
reset role;

-- Joining ages.
select is(public._min_age('TH'), 13, 'Thailand: 13');
select is(public._min_age('GB'), 16, 'UK: 16');
select is(public._min_age('US', 'FL'), 14, 'Florida: 14 (younger can''t join at all; 14-15 need a parent)');
select is(public._min_age('US', 'CA'), 13, 'Control: California: 13');

select * from finish();
rollback;
