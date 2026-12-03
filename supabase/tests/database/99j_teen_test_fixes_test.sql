-- Fixes from the iPhone country tests (20261203100000_teen_test_fixes). Each check has a
-- control showing the normal case still works.

begin;

create extension if not exists pgtap with schema extensions;

select plan(9);

grant select, insert, update on public.follows, public.posts, public.post_likes, public.profiles
  to authenticated;  -- the local stack lacks these grants

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('e9a10000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'ttf-' || n || '@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'
  from unnest(array['01','02','03','04']) n;
-- UK teen (16), UK adult, UK adult 2, Thai teen (16).
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('e9a10000-0000-0000-0000-000000000001', 'ttf_teen', 'Teen', (now() - interval '16 years 2 months')::date, 'GB'),
  ('e9a10000-0000-0000-0000-000000000002', 'ttf_adult', 'Adult', '1990-01-01', 'GB'),
  ('e9a10000-0000-0000-0000-000000000003', 'ttf_adult2', 'Adult Two', '1990-01-01', 'GB'),
  ('e9a10000-0000-0000-0000-000000000004', 'ttf_thai', 'Thai', (now() - interval '16 years 2 months')::date, 'TH');
update public.profiles set is_private = false where handle in ('ttf_teen', 'ttf_thai');
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status) values
  ('e9ad0000-0000-0000-0000-000000000001', 'e9a10000-0000-0000-0000-000000000002', 'https://c/p.jpg', 'https://c/t.jpg', 'image', 'one', 'public', 'approved'),
  ('e9ad0000-0000-0000-0000-000000000002', 'e9a10000-0000-0000-0000-000000000002', 'https://c/p.jpg', 'https://c/t.jpg', 'image', 'two', 'public', 'approved'),
  ('e9ad0000-0000-0000-0000-000000000003', 'e9a10000-0000-0000-0000-000000000002', 'https://c/p.jpg', 'https://c/t.jpg', 'image', 'sensitive', 'public', 'approved');
update public.posts set sensitive = true where id = 'e9ad0000-0000-0000-0000-000000000003';
-- The adult follows the teen (the teen invited them) and adult 2; the teen follows the adult.
insert into public.follow_invites (inviter_id, invitee_id)
values ('e9a10000-0000-0000-0000-000000000001', 'e9a10000-0000-0000-0000-000000000002');
insert into public.follows (follower_id, followee_id, status) values
  ('e9a10000-0000-0000-0000-000000000002', 'e9a10000-0000-0000-0000-000000000001', 'accepted'),
  ('e9a10000-0000-0000-0000-000000000002', 'e9a10000-0000-0000-0000-000000000003', 'accepted'),
  ('e9a10000-0000-0000-0000-000000000001', 'e9a10000-0000-0000-0000-000000000002', 'accepted');

create function pg_temp.be(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'e9a10000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true)
$$;
grant execute on function pg_temp.be(text) to authenticated;

-- 1. Like alerts never name an under-18 -------------------------------------------------
insert into public.post_likes (post_id, user_id) values
  ('e9ad0000-0000-0000-0000-000000000001', 'e9a10000-0000-0000-0000-000000000001'),
  ('e9ad0000-0000-0000-0000-000000000002', 'e9a10000-0000-0000-0000-000000000003');
update public.like_notification_queue set created_at = now() - interval '1 day'
 where post_id in ('e9ad0000-0000-0000-0000-000000000001', 'e9ad0000-0000-0000-0000-000000000002');
select public.flush_like_notifications();
select ok(exists (select 1 from public.notifications where post_id = 'e9ad0000-0000-0000-0000-000000000001'
                    and type = 'like' and actor_id is null),
  'A like from an under-18 makes an alert that names nobody');
select ok(exists (select 1 from public.notifications where post_id = 'e9ad0000-0000-0000-0000-000000000002'
                    and type = 'like' and actor_id = 'e9a10000-0000-0000-0000-000000000003'),
  'Control: a like from an adult names them');

-- 2. The message list only offers people you could message --------------------------------
select pg_temp.be('02');
set local role authenticated;
select ok(not exists (select 1 from public.messageable_follows() where handle = 'ttf_teen'),
  'An adult''s message list doesn''t offer a teen they follow');
select ok(exists (select 1 from public.messageable_follows() where handle = 'ttf_adult2'),
  'Control: it offers an adult they follow');

-- 3. can_share and the post count ---------------------------------------------------------
select ok(not (select can_share from public.get_profile_overview('ttf_teen')),
  'A UK teen''s profile can''t be shared, even by a friend');
select ok((select can_share from public.get_profile_overview('ttf_thai')),
  'Control: a public Thai teen''s can (Thailand has no adults-can''t-see rule)');
select is((select post_count from public.get_profile_overview('ttf_adult2')), 0,
  'Control: post count still works');
reset role;
select pg_temp.be('01');
set local role authenticated;
select is((select post_count from public.get_profile_overview('ttf_adult')), 2,
  'A teen''s post count of an adult leaves out the sensitive post');
reset role;
select pg_temp.be('03');
set local role authenticated;
select is((select post_count from public.get_profile_overview('ttf_adult')), 3,
  'Control: an adult''s count includes it');
reset role;

select * from finish();
rollback;
