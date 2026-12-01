-- Impression boosts (build 8): boosts are bought as impression targets.
-- Money/points-relevant, so every rule gets a positive control:
--   * cost = ceil(impressions / 1000 × boost_points_per_1k), ledger-deducted;
--   * bounds (1000..boost_max_impressions) and the minor gate hold;
--   * the deck stops serving a boost at its target, the views ingest ends it,
--     and cancelling refunds the unserved share;
--   * the IAP twin stores the target and stays replay-protected.

begin;

create extension if not exists pgtap with schema extensions;

select plan(17);

-- ---------------------------------------------------------------------------
-- Fixtures: Alice (adult, 10,000 points) boosts; Bob (adult) swipes; Mia is 16.
-- ---------------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'a1111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'ib-test-alice@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b2222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'ib-test-bob@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'c3333333-3333-3333-3333-333333333333',
   'authenticated', 'authenticated', 'ib-test-mia@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}');

insert into public.profiles (id, handle, display_name, date_of_birth, account_type) values
  ('a1111111-1111-1111-1111-111111111111', 'ib_alice', 'IB Alice', '1990-01-01', 'business'),
  ('b2222222-2222-2222-2222-222222222222', 'ib_bob',   'IB Bob',   '2003-06-15', 'personal'),
  ('c3333333-3333-3333-3333-333333333333', 'ib_mia',   'IB Mia',   '2010-01-01', 'personal');

insert into public.points_ledger (user_id, delta, reason)
values ('a1111111-1111-1111-1111-111111111111', 10000, 'seed_activity');

insert into public.posts (id, user_id, media_url, thumbnail_url, media_type,
                          caption, visibility, moderation_status) values
  ('d1000000-0000-0000-0000-000000000001', 'a1111111-1111-1111-1111-111111111111',
   'https://cdn.test/one.jpg', 'https://cdn.test/one_t.jpg', 'image',
   'post one', 'public', 'approved'),
  ('d2000000-0000-0000-0000-000000000002', 'a1111111-1111-1111-1111-111111111111',
   'https://cdn.test/two.jpg', 'https://cdn.test/two_t.jpg', 'image',
   'post two', 'public', 'approved'),
  ('d3000000-0000-0000-0000-000000000003', 'a1111111-1111-1111-1111-111111111111',
   'https://cdn.test/three.jpg', 'https://cdn.test/three_t.jpg', 'image',
   'post three', 'public', 'approved');

-- ---------------------------------------------------------------------------
-- As Alice: buying a 2,000-impression boost costs 200 points.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"a1111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

select ok(
  public.create_boost('d1000000-0000-0000-0000-000000000001', 2000) is not null,
  'Alice buys a 2,000-impression boost with points');
select ok((select points_balance = 9800 from public.get_my_profile()),
  'The boost cost 200 points (ceil(2000/1000 x 100)), taken through the ledger');
select ok((select target_impressions = 2000 and status = 'active' and days = 30
           from public.boosts
           where post_id = 'd1000000-0000-0000-0000-000000000001'),
  'The boost stores its target and the 30-day time backstop');

select throws_ok(
  $$ select public.create_boost('d2000000-0000-0000-0000-000000000002', 500) $$,
  'P0001', 'create_boost: impressions must be between 1000 and 50000',
  'Fewer than 1,000 impressions is refused');
select throws_ok(
  $$ select public.create_boost('d2000000-0000-0000-0000-000000000002', 60000) $$,
  'P0001', 'create_boost: impressions must be between 1000 and 50000',
  'More than boost_max_impressions is refused');

-- ---------------------------------------------------------------------------
-- As Bob: the deck serves the boost only while it is under target.
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"b2222222-2222-2222-2222-222222222222","role":"authenticated"}', true);

select isnt_empty($$ select 1 from public.get_deck(100, '{}') where is_boosted $$,
  'Under target, the boost serves to an adult viewer (control)');

reset role;
update public.boosts set served_impressions = 2000
 where post_id = 'd1000000-0000-0000-0000-000000000001';
set local role authenticated;

select is_empty($$ select 1 from public.get_deck(100, '{}') where is_boosted $$,
  'At target, the deck stops serving the boost even while it is still active');

reset role;
update public.boosts set served_impressions = 1999
 where post_id = 'd1000000-0000-0000-0000-000000000001';
set local role authenticated;

select isnt_empty($$ select 1 from public.get_deck(100, '{}') where is_boosted $$,
  'One impression under target, it serves again (the gate is the counter)');

-- Bob's real tracked view lands the 2,000th impression: the ingest both
-- counts it and ends the boost.
select is(public.record_view_events(jsonb_build_array(jsonb_build_object(
         'id', 'f1000000-0000-0000-0000-0000000000f1',
         'post_id', 'd1000000-0000-0000-0000-000000000001',
         'direction', 'left', 'dwell_ms', 3000))), 1,
  'Bob''s view on the boosted post is recorded');
-- (Checked as postgres: RLS hides Alice's boost row from Bob.)
reset role;
select ok((select served_impressions = 2000 and status = 'ended'
           from public.boosts
           where post_id = 'd1000000-0000-0000-0000-000000000001'),
  'Reaching the target through real views ends the boost at ingest');

-- ---------------------------------------------------------------------------
-- As Alice: cancelling refunds the unserved share, floor-rounded.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"a1111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

-- 1,000 impressions → 100 points. Balance: 9800 - 100 = 9700.
select ok(
  public.create_boost('d2000000-0000-0000-0000-000000000002', 1000) is not null,
  'Alice boosts a second post with 1,000 impressions');

reset role;
update public.boosts set served_impressions = 250
 where post_id = 'd2000000-0000-0000-0000-000000000002';
set local role authenticated;

select lives_ok(
  $$ select public.cancel_boost((select id from public.boosts
       where post_id = 'd2000000-0000-0000-0000-000000000002')) $$,
  'Alice cancels it after a quarter has served');
select ok((select points_balance = 9775 from public.get_my_profile()),
  'The refund is the unserved share: floor(100 x 750/1000) = 75 points back');

select ok((select bool_and(target_impressions in (1000, 2000))
           from public.get_my_boosts(10)),
  'get_my_boosts reports each boost''s impression target');

-- ---------------------------------------------------------------------------
-- As Mia (16): boosts stay closed to minors.
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"c3333333-3333-3333-3333-333333333333","role":"authenticated"}', true);
select throws_ok(
  $$ select public.create_boost('d1000000-0000-0000-0000-000000000001', 1000) $$,
  'P0001', 'create_boost: not available for under-18 accounts',
  'A minor cannot buy an impression boost');

-- ---------------------------------------------------------------------------
-- The IAP twin (service-role path): stores the target, refuses replays.
-- ---------------------------------------------------------------------------
reset role;
-- Its own statement first: a row inserted by the function mid-statement is
-- not visible to that same statement's snapshot.
create temp table _iap_created as
  select public.create_boost_from_iap(
    'a1111111-1111-1111-1111-111111111111', 'd3000000-0000-0000-0000-000000000003',
    5000, '{}', null, '{}', 'apple', 'apple:ib-test-txn-1', 'phixr.boost.standard') as id;
select ok(
  (select b.target_impressions = 5000 and b.points_cost = 0 and b.provider = 'apple'
   from public.boosts b
   where b.id = (select id from _iap_created)),
  'A store purchase creates an impression boost with no points charge');
select throws_ok(
  $$ select public.create_boost_from_iap(
       'a1111111-1111-1111-1111-111111111111', 'd2000000-0000-0000-0000-000000000002',
       5000, '{}', null, '{}', 'apple', 'apple:ib-test-txn-1', 'phixr.boost.standard') $$,
  'P0001', 'create_boost_from_iap: transaction already redeemed',
  'The same store transaction cannot buy a second boost');

select * from finish();
rollback;
