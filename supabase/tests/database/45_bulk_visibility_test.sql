-- "Make all posts private" (offered when an account goes private) must move
-- posts only between public and private: secret-group posts and ad creatives
-- are never touched, and other users' posts never change.

begin;

create extension if not exists pgtap with schema extensions;

select plan(9);

-- ---------------------------------------------------------------------------
-- Fixtures: Alice with one post of each kind; Bob with a public post.
-- ---------------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'a1111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'vis-test-alice@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b2222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'vis-test-bob@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}');

insert into public.profiles (id, handle, display_name, date_of_birth) values
  ('a1111111-1111-1111-1111-111111111111', 'vis_alice', 'Vis Alice', '1990-01-01'),
  ('b2222222-2222-2222-2222-222222222222', 'vis_bob',   'Vis Bob',   '1990-01-01');

insert into public.posts (id, user_id, media_url, thumbnail_url, media_type,
                          caption, visibility, moderation_status) values
  ('d1000000-0000-0000-0000-000000000001', 'a1111111-1111-1111-1111-111111111111',
   'https://cdn.test/1.jpg', 'https://cdn.test/1_t.jpg', 'image', 'public one', 'public', 'approved'),
  ('d2000000-0000-0000-0000-000000000002', 'a1111111-1111-1111-1111-111111111111',
   'https://cdn.test/2.jpg', 'https://cdn.test/2_t.jpg', 'image', 'group one', 'groups', 'approved'),
  ('d3000000-0000-0000-0000-000000000003', 'a1111111-1111-1111-1111-111111111111',
   'https://cdn.test/3.jpg', 'https://cdn.test/3_t.jpg', 'image', 'ad one', 'ad', 'approved'),
  ('d4000000-0000-0000-0000-000000000004', 'b2222222-2222-2222-2222-222222222222',
   'https://cdn.test/4.jpg', 'https://cdn.test/4_t.jpg', 'image', 'bobs public', 'public', 'approved');

insert into public.audience_groups (id, owner_id, name)
values ('e1000000-0000-0000-0000-00000000000e',
        'a1111111-1111-1111-1111-111111111111', 'Inner circle');
insert into public.post_audience_groups (post_id, group_id)
values ('d2000000-0000-0000-0000-000000000002', 'e1000000-0000-0000-0000-00000000000e');

-- ---------------------------------------------------------------------------
-- As Alice: going private relabels only the public post.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"a1111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

select is(public.set_all_my_posts_visibility('private'), 1,
  'Going private relabels exactly one post (the public one)');
select throws_ok($$ select public.set_all_my_posts_visibility('groups') $$, 'P0001', null,
  'Only public and private are accepted');

reset role;
select is((select visibility from public.posts where id = 'd1000000-0000-0000-0000-000000000001'),
  'private', 'The public post is now private');
select is((select visibility from public.posts where id = 'd2000000-0000-0000-0000-000000000002'),
  'groups', 'The secret-group post keeps its group audience');
select is((select visibility from public.posts where id = 'd3000000-0000-0000-0000-000000000003'),
  'ad', 'The ad creative stays an ad');
select is((select visibility from public.posts where id = 'd4000000-0000-0000-0000-000000000004'),
  'public', 'Bob''s post is untouched');

-- ---------------------------------------------------------------------------
-- As Alice: going back to public relabels only the private post.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"a1111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

select is(public.set_all_my_posts_visibility('public'), 1,
  'Going public relabels exactly one post back');

reset role;
select is((select visibility from public.posts where id = 'd2000000-0000-0000-0000-000000000002'),
  'groups', 'The secret-group post still keeps its group audience');
select is((select visibility from public.posts where id = 'd3000000-0000-0000-0000-000000000003'),
  'ad', 'The ad creative is still an ad');

select * from finish();

rollback;
