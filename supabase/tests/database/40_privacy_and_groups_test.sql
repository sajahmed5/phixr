-- Phase 2 security tests: private posts and secret audience groups.
-- Covers: private posts invisible to non-followers; group posts invisible to
-- followers outside the group; group posts never in the deck, search or public
-- links; group membership hidden even from members.

begin;

create extension if not exists pgtap with schema extensions;

select plan(20);

-- ---------------------------------------------------------------------------
-- Fixtures: Alice (private account) with a private post, a secret-group post
-- and a public post; Bob starts as a stranger.
-- ---------------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'a1111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'grp-test-alice@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b2222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'grp-test-bob@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}');

insert into public.profiles (id, handle, display_name, date_of_birth, is_private) values
  ('a1111111-1111-1111-1111-111111111111', 'grp_alice', 'Grp Alice', '1990-01-01', true),
  ('b2222222-2222-2222-2222-222222222222', 'grp_bob',   'Grp Bob',   '1990-01-01', false);

insert into public.posts (id, user_id, media_url, thumbnail_url, media_type,
                          caption, visibility, moderation_status) values
  ('d1000000-0000-0000-0000-000000000001', 'a1111111-1111-1111-1111-111111111111',
   'https://cdn.test/1.jpg', 'https://cdn.test/1_t.jpg', 'image',
   'zebra sunrise just for followers', 'private', 'approved'),
  ('d2000000-0000-0000-0000-000000000002', 'a1111111-1111-1111-1111-111111111111',
   'https://cdn.test/2.jpg', 'https://cdn.test/2_t.jpg', 'image',
   'kumquat festival for the inner circle', 'groups', 'approved'),
  ('d3000000-0000-0000-0000-000000000003', 'a1111111-1111-1111-1111-111111111111',
   'https://cdn.test/3.jpg', 'https://cdn.test/3_t.jpg', 'image',
   'walrus parade for everyone', 'public', 'approved');

insert into public.audience_groups (id, owner_id, name)
values ('e1000000-0000-0000-0000-00000000000e',
        'a1111111-1111-1111-1111-111111111111', 'Inner circle');
insert into public.post_audience_groups (post_id, group_id)
values ('d2000000-0000-0000-0000-000000000002', 'e1000000-0000-0000-0000-00000000000e');

-- ---------------------------------------------------------------------------
-- As Bob, a stranger: nothing non-public is visible.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"b2222222-2222-2222-2222-222222222222","role":"authenticated"}', true);

select ok((select not public.can_view_post('d1000000-0000-0000-0000-000000000001')),
  'Stranger cannot view the private post');
select is_empty($$ select 1 from public.search_posts('zebra') $$,
  'Stranger cannot find the private post in search');
select ok((select not public.can_view_post('d2000000-0000-0000-0000-000000000002')),
  'Stranger cannot view the group post');
select is_empty($$ select 1 from public.search_posts('kumquat') $$,
  'Stranger cannot find the group post in search');

-- Bob becomes an accepted follower (fixture, as postgres).
reset role;
insert into public.follows (follower_id, followee_id, status)
values ('b2222222-2222-2222-2222-222222222222',
        'a1111111-1111-1111-1111-111111111111', 'accepted');

-- ---------------------------------------------------------------------------
-- As Bob, a follower but NOT a group member.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"b2222222-2222-2222-2222-222222222222","role":"authenticated"}', true);

select ok((select public.can_view_post('d1000000-0000-0000-0000-000000000001')),
  'Follower CAN view the private post (control)');
select isnt_empty($$ select 1 from public.search_posts('zebra') $$,
  'Follower CAN find the private post in search (control)');
select ok((select not public.can_view_post('d2000000-0000-0000-0000-000000000002')),
  'Follower outside the group cannot view the group post');
select is_empty($$ select 1 from public.search_posts('kumquat') $$,
  'Follower outside the group cannot find the group post in search');
select throws_ok($$ insert into public.audience_group_members (group_id, member_id)
                    values ('e1000000-0000-0000-0000-00000000000e',
                            'b2222222-2222-2222-2222-222222222222') $$, '42501', null,
  'Bob cannot add himself to the group');

-- Alice puts Bob in the group (fixture), and goes public so her public post
-- can serve as the deck control.
reset role;
insert into public.audience_group_members (group_id, member_id)
values ('e1000000-0000-0000-0000-00000000000e', 'b2222222-2222-2222-2222-222222222222');
update public.profiles set is_private = false
 where id = 'a1111111-1111-1111-1111-111111111111';
-- While her account was private, her "Everyone" post was stored as Followers-only
-- (20261202100000_private_means_followers); now she's public it can be Everyone again.
update public.posts set visibility = 'public'
 where id = 'd3000000-0000-0000-0000-000000000003';

-- ---------------------------------------------------------------------------
-- As Bob, follower AND group member.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"b2222222-2222-2222-2222-222222222222","role":"authenticated"}', true);

select ok((select public.can_view_post('d2000000-0000-0000-0000-000000000002')),
  'Group member CAN view the group post (control)');
select is_empty($$ select 1 from public.audience_groups $$,
  'Member cannot see the group itself (membership stays hidden)');
select is_empty($$ select 1 from public.audience_group_members $$,
  'Member cannot see the member list, not even their own row');
select is_empty($$ select 1 from public.get_deck(500, '{}')
                   where id in ('d1000000-0000-0000-0000-000000000001',
                                'd2000000-0000-0000-0000-000000000002') $$,
  'Private and group posts never appear in the deck, even for a member');
select isnt_empty($$ select 1 from public.get_deck(500, '{}') $$,
  'The deck itself works for Bob (control)');

-- ---------------------------------------------------------------------------
-- As Alice, the owner: she sees her group and members (controls).
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"a1111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

select isnt_empty($$ select 1 from public.audience_groups $$,
  'Owner sees her group (control)');
select isnt_empty($$ select 1 from public.audience_group_members $$,
  'Owner sees the member list (control)');

-- ---------------------------------------------------------------------------
-- As anon: public links never expose private or group posts.
-- ---------------------------------------------------------------------------
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select is_empty($$ select 1 from public.get_public_post('d1000000-0000-0000-0000-000000000001') $$,
  'Public link refuses the private post');
select is_empty($$ select 1 from public.get_public_post('d2000000-0000-0000-0000-000000000002') $$,
  'Public link refuses the group post');
select isnt_empty($$ select 1 from public.get_public_post('d3000000-0000-0000-0000-000000000003') $$,
  'Public link serves the public post (control)');
select ok((select count(*) = 1 from public.get_public_profile_posts('grp_alice', 50)),
  'Public profile posts show only the public post');

select * from finish();

rollback;
