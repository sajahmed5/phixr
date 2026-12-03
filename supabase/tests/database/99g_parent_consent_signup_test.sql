-- Parent-consent sign-up (20261202140000_parent_consent_signup): below a country's parent
-- age an account waits — invisible and unable to act — until a parent agrees; the parent
-- can pause it later; unanswered waiting accounts go after 14 days; India takes consent
-- only from a parent's own Phixr account and doesn't learn interests from behaviour.
-- A 15-year-old in Thailand (no such law) is the control throughout.

begin;

create extension if not exists pgtap with schema extensions;

select plan(24);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('f9a10000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'pcs-' || n || '@test.local', 'x', now(), now(), now(),
       '{"provider":"email"}', '{}'
  from unnest(array['01','02','03','04','05','09']) as n;

create function pg_temp.uid(_n text) returns uuid language sql as $$
  select ('f9a10000-0000-0000-0000-0000000000' || _n)::uuid;
$$;
create function pg_temp.be(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'f9a10000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true)
$$;
create function pg_temp.status(_n text) returns text language sql as $$
  select account_status from public.profiles where id = ('f9a10000-0000-0000-0000-0000000000' || _n)::uuid;
$$;
grant execute on function pg_temp.uid(text), pg_temp.be(text), pg_temp.status(text) to authenticated;
grant select, insert on public.follows, public.posts to authenticated;  -- the local stack lacks these grants

-- Fia: 15, Florida. Tia: 15, Thailand. Indi: 15, India. Pat: an adult (a parent). Old: 15, Florida, made 15 days ago.
insert into public.profiles (id, handle, display_name, date_of_birth, country, us_state) values
  (pg_temp.uid('01'), 'pcs_fia',  'Fia',  (now() - interval '15 years 2 months')::date, 'US', 'FL'),
  (pg_temp.uid('02'), 'pcs_tia',  'Tia',  (now() - interval '15 years 2 months')::date, 'TH', null),
  (pg_temp.uid('03'), 'pcs_indi', 'Indi', (now() - interval '15 years 2 months')::date, 'IN', null),
  (pg_temp.uid('09'), 'pcs_pat',  'Pat',  '1985-01-01', 'US', 'FL');
insert into public.profiles (id, handle, display_name, date_of_birth, country, us_state, created_at) values
  (pg_temp.uid('04'), 'pcs_old',  'Old',  (now() - interval '15 years 2 months')::date, 'US', 'FL', now() - interval '15 days');

-- ---------------------------------------------------------------------------
-- Sign-up
select is(pg_temp.status('01'), 'awaiting_parent', 'A 15-year-old in Florida waits for a parent');
select is(pg_temp.status('02'), 'active', 'Control: a 15-year-old in Thailand is active straight away');
select is(pg_temp.status('03'), 'awaiting_parent', 'A 15-year-old in India waits for a parent');
select throws_like($$ insert into public.profiles (id, handle, display_name, date_of_birth, country, us_state)
                      values (pg_temp.uid('05'), 'pcs_kid', 'Kid', (now() - interval '13 years 2 months')::date, 'US', 'FL') $$,
  '%at least 14%', 'A 13-year-old in Florida can''t join at all');

-- ---------------------------------------------------------------------------
-- Waiting: can't act, can't be seen
select pg_temp.be('01');
set local role authenticated;
select ok((public.my_join_status() ->> 'waiting')::boolean, 'The waiting screen knows');
select throws_like($$ insert into public.posts (user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status)
                      values (pg_temp.uid('01'), 'https://cdn.test/p.jpg', 'https://cdn.test/p_t.jpg', 'image', '', 'private', 'approved') $$,
  '%awaiting_parent%', 'A waiting account can''t post');
select throws_like($$ insert into public.follows (follower_id, followee_id, status) values (pg_temp.uid('01'), pg_temp.uid('09'), 'pending') $$,
  '%awaiting_parent%', '...or follow');
reset role;
select pg_temp.be('02');
set local role authenticated;
select lives_ok($$ insert into public.follows (follower_id, followee_id, status) values (pg_temp.uid('02'), pg_temp.uid('09'), 'pending') $$,
  'Control: an active teen can follow');
reset role;
select pg_temp.be('09');
set local role authenticated;
select is_empty($$ select 1 from public.get_profile_overview('pcs_fia') $$, 'Nobody can see a waiting account');
reset role;

-- ---------------------------------------------------------------------------
-- A parent agrees from their Phixr account
select pg_temp.be('01');
set local role authenticated;
create temp table req as select public.request_parent_approval('pcs_pat', 'join') as id;
reset role;
grant select on req to authenticated;
select ok(exists (select 1 from public.notifications where user_id = pg_temp.uid('09') and type = 'parent_request'
                    and payload->>'purpose' = 'join'), 'The parent gets an alert saying it''s for an account');
select pg_temp.be('09');
set local role authenticated;
select is((select purpose from public.get_parent_request((select id from req))), 'join', 'The parent sees what it''s for');
select is(public.respond_parent_request((select id from req), true, 'mother', true), 'approved', 'The parent agrees');
reset role;
select is(pg_temp.status('01'), 'active', '...and the account is active');
select ok((select is_private from public.profiles where id = pg_temp.uid('01')), '...and still private');

-- The parent pauses it later.
select pg_temp.be('09');
set local role authenticated;
select ok(public.withdraw_parent_approval((select id from req)), 'The parent pauses the account');
reset role;
select is(pg_temp.status('01'), 'awaiting_parent', '...and it''s waiting again');

-- ---------------------------------------------------------------------------
-- India: consent only from a parent's own Phixr account
select throws_like($$ select public.parent_email_request(pg_temp.uid('03'), 'mum@example.com', 'h-in', 'join') $$,
  '%their own Phixr account%', 'In India a parent can''t agree by email');
select lives_ok($$ select public.parent_email_request(pg_temp.uid('01'), 'mum@example.com', 'h-fl', 'join') $$,
  'Control: in Florida they can');
select pg_temp.be('03');
set local role authenticated;
create temp table req_in as select public.request_parent_approval('pcs_pat', 'join') as id;
reset role;
grant select on req_in to authenticated;
select pg_temp.be('09');
set local role authenticated;
select is(public.respond_parent_request((select id from req_in), true, 'father', true), 'approved',
  'In India a parent agrees from their Phixr account');
reset role;

-- No tracking in India: a like doesn't teach interests. Thailand is the control.
insert into public.tags (id, name) values ('f9a1aaaa-0000-0000-0000-000000000001', 'pcs-tag');
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status)
values ('f9a1dddd-0000-0000-0000-000000000001', pg_temp.uid('09'), 'https://cdn.test/p.jpg', 'https://cdn.test/p_t.jpg',
        'image', '', 'public', 'approved');
insert into public.post_tags (post_id, tag_id, source)
values ('f9a1dddd-0000-0000-0000-000000000001', 'f9a1aaaa-0000-0000-0000-000000000001', 'user');
select pg_temp.be('03');
set local role authenticated;
select public.record_swipe('f9a1dddd-0000-0000-0000-000000000001', 'right');
reset role;
select ok(not exists (select 1 from public.user_tags where user_id = pg_temp.uid('03')),
  'In India a teen''s like doesn''t teach Phixr their interests');
select pg_temp.be('02');
set local role authenticated;
select public.record_swipe('f9a1dddd-0000-0000-0000-000000000001', 'right');
reset role;
select ok(exists (select 1 from public.user_tags where user_id = pg_temp.uid('02')),
  'Control: in Thailand it does');

-- ---------------------------------------------------------------------------
-- Nobody agreed in 14 days: the account goes. A paused one stays for its parent.
select ok(public.expire_waiting_accounts() >= 1, 'Unanswered waiting accounts are deleted after 14 days');
select ok(not exists (select 1 from public.profiles where id = pg_temp.uid('04')), '...this one is gone');
update public.profiles set created_at = now() - interval '20 days' where id = pg_temp.uid('01');
select public.expire_waiting_accounts();
select ok(exists (select 1 from public.profiles where id = pg_temp.uid('01')),
  'Control: an account a parent approved and then paused is kept');

select * from finish();
rollback;
