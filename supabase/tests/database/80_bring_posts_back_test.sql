-- Going private then public brings back only the posts that went private with the account.
-- Refunded points aren't points earned.

begin;

create extension if not exists pgtap with schema extensions;

select plan(14);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'a9111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'back-alice@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b9222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'back-bob@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}');
insert into public.profiles (id, handle, display_name, date_of_birth) values
  ('a9111111-1111-1111-1111-111111111111', 'back_alice', 'Back Alice', '1990-01-01'),
  ('b9222222-2222-2222-2222-222222222222', 'back_bob',   'Back Bob',   '1990-01-01');
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status)
select v.id::uuid, v.owner::uuid, 'https://cdn.test/x.jpg', 'https://cdn.test/x_t.jpg', 'image', '', v.vis, 'approved'
from (values
  ('d9000000-0000-0000-0000-000000000001', 'a9111111-1111-1111-1111-111111111111', 'public'),
  ('d9000000-0000-0000-0000-000000000002', 'a9111111-1111-1111-1111-111111111111', 'public'),
  ('d9000000-0000-0000-0000-000000000003', 'a9111111-1111-1111-1111-111111111111', 'private'),
  ('d9000000-0000-0000-0000-000000000004', 'a9111111-1111-1111-1111-111111111111', 'groups'),
  ('d9000000-0000-0000-0000-000000000005', 'b9222222-2222-2222-2222-222222222222', 'public')) v(id, owner, vis);

create function pg_temp.vis(_n int) returns text language sql as $$
  select visibility from public.posts where id = ('d9000000-0000-0000-0000-00000000000' || _n)::uuid
$$;

select set_config('request.jwt.claims',
  '{"sub":"a9111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

select is(public.my_posts_made_private(), 0, 'Nothing to bring back to begin with');
select is(public.set_all_my_posts_visibility('public'), 0, 'So nothing is, and a private post stays private');
select is(pg_temp.vis(3), 'private', 'The post made private by hand');
select is(public.set_all_my_posts_visibility('private'), 2, 'Two public posts go private');
select is(public.my_posts_made_private(), 2, 'Both are remembered');
select is(public.set_all_my_posts_visibility('public'), 2, 'Both come back');
select is(pg_temp.vis(3), 'private', 'The one made private by hand doesn''t');
select is(pg_temp.vis(4), 'groups', 'Nor does the group post');
select is(public.my_posts_made_private(), 0, 'And they''re forgotten');

-- Changed by hand in between: the person's own choice now.
select public.set_all_my_posts_visibility('private');
update public.posts set visibility = 'public' where id = 'd9000000-0000-0000-0000-000000000001';
update public.posts set visibility = 'private' where id = 'd9000000-0000-0000-0000-000000000001';
select is(public.set_all_my_posts_visibility('public'), 1, 'A post set private by hand since is left alone');

set local role authenticated;
select throws_ok('select * from public.posts_made_private', '42501', null, 'The list isn''t readable');
select set_config('request.jwt.claims',
  '{"sub":"b9222222-2222-2222-2222-222222222222","role":"authenticated"}', true);
select is(public.my_posts_made_private(), 0, 'Somebody else''s posts aren''t mine to bring back');
reset role;

-- Analytics.
select public._award_to('b9222222-2222-2222-2222-222222222222', 5, 'active_day');
select public._award_to('b9222222-2222-2222-2222-222222222222', 99, 'boost_refund');
select public._award_to('b9222222-2222-2222-2222-222222222222', 50, 'adjustment');
insert into public.post_daily_stats (post_id, day, views)
values ('d9000000-0000-0000-0000-000000000005', (now() at time zone 'Europe/London')::date, 1);
select is((public.get_creator_overview() -> 'week' ->> 'points_earned')::int, 5,
  'Refunds and adjustments aren''t points earned this week');
select is((public.get_creator_overview() -> 'month' ->> 'points_earned')::int, 5, 'Nor this month');

select * from finish();

rollback;
