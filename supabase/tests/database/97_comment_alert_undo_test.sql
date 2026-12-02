-- Deleting your own comment takes back the alert it sent: the whole alert when it was
-- the only one, one off the count when others commented too. Your own comment on your
-- own post never sent one, so deleting it leaves other people's alerts alone.

begin;

create extension if not exists pgtap with schema extensions;

select plan(9);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'ca111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'cau-alice@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'cb222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'cau-bob@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'cc333333-3333-3333-3333-333333333333',
   'authenticated', 'authenticated', 'cau-carol@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}');
insert into public.profiles (id, handle, display_name, date_of_birth) values
  ('ca111111-1111-1111-1111-111111111111', 'cau_alice', 'Alice', '1990-01-01'),
  ('cb222222-2222-2222-2222-222222222222', 'cau_bob', 'Bob', '1990-01-01'),
  ('cc333333-3333-3333-3333-333333333333', 'cau_carol', 'Carol', '1990-01-01');
-- Three of Alice's posts, one per case, because alerts about the same post merge.
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status)
values
  ('cd000000-0000-0000-0000-000000000001', 'ca111111-1111-1111-1111-111111111111',
   'https://cdn.test/1.jpg', 'https://cdn.test/1_t.jpg', 'image', '', 'public', 'approved'),
  ('cd000000-0000-0000-0000-000000000002', 'ca111111-1111-1111-1111-111111111111',
   'https://cdn.test/2.jpg', 'https://cdn.test/2_t.jpg', 'image', '', 'public', 'approved'),
  ('cd000000-0000-0000-0000-000000000003', 'ca111111-1111-1111-1111-111111111111',
   'https://cdn.test/3.jpg', 'https://cdn.test/3_t.jpg', 'image', '', 'public', 'approved');

create function pg_temp.alerts(_user uuid, _type text, _post uuid) returns integer language sql as $$
  select coalesce(sum(count), 0)::integer from public.notifications
  where user_id = _user and type = _type and post_id = _post
$$;
create function pg_temp.as_user(_uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
$$;

-- 1. Bob is the only commenter on post 1.
insert into public.comments (id, post_id, user_id, body) values
  ('ce000000-0000-0000-0000-000000000001', 'cd000000-0000-0000-0000-000000000001', 'cb222222-2222-2222-2222-222222222222', 'nice');
select is(pg_temp.alerts('ca111111-1111-1111-1111-111111111111', 'comment', 'cd000000-0000-0000-0000-000000000001'), 1,
  'Alice is told about Bob''s comment');
select pg_temp.as_user('cb222222-2222-2222-2222-222222222222');
set local role authenticated;
select public.delete_comment('ce000000-0000-0000-0000-000000000001');
reset role;
select is(pg_temp.alerts('ca111111-1111-1111-1111-111111111111', 'comment', 'cd000000-0000-0000-0000-000000000001'), 0,
  'Bob deletes it, and Alice''s alert goes');

-- 2. Bob and Carol both comment on post 2: one merged alert with a count of 2.
insert into public.comments (id, post_id, user_id, body) values
  ('ce000000-0000-0000-0000-000000000002', 'cd000000-0000-0000-0000-000000000002', 'cb222222-2222-2222-2222-222222222222', 'hi'),
  ('ce000000-0000-0000-0000-000000000003', 'cd000000-0000-0000-0000-000000000002', 'cc333333-3333-3333-3333-333333333333', 'hello');
select is(pg_temp.alerts('ca111111-1111-1111-1111-111111111111', 'comment', 'cd000000-0000-0000-0000-000000000002'), 2,
  'Two comments, counted in one alert');
select pg_temp.as_user('cb222222-2222-2222-2222-222222222222');
set local role authenticated;
select public.delete_comment('ce000000-0000-0000-0000-000000000002');
reset role;
select is(pg_temp.alerts('ca111111-1111-1111-1111-111111111111', 'comment', 'cd000000-0000-0000-0000-000000000002'), 1,
  'Bob deletes his: the alert stays for Carol''s, counted once');

-- 3. Alice comments on her own post 2: no alert was sent, so deleting it takes none.
insert into public.comments (id, post_id, user_id, body) values
  ('ce000000-0000-0000-0000-000000000004', 'cd000000-0000-0000-0000-000000000002', 'ca111111-1111-1111-1111-111111111111', 'thanks');
select pg_temp.as_user('ca111111-1111-1111-1111-111111111111');
set local role authenticated;
select public.delete_comment('ce000000-0000-0000-0000-000000000004');
reset role;
select is(pg_temp.alerts('ca111111-1111-1111-1111-111111111111', 'comment', 'cd000000-0000-0000-0000-000000000002'), 1,
  'Deleting your own comment on your own post leaves Carol''s alert alone');

-- 4. A reply: Carol replies to Bob's comment on post 3; Bob is told, then Carol deletes it.
insert into public.comments (id, post_id, user_id, body) values
  ('ce000000-0000-0000-0000-000000000005', 'cd000000-0000-0000-0000-000000000003', 'cb222222-2222-2222-2222-222222222222', 'first');
insert into public.comments (id, post_id, user_id, parent_comment_id, body) values
  ('ce000000-0000-0000-0000-000000000006', 'cd000000-0000-0000-0000-000000000003', 'cc333333-3333-3333-3333-333333333333',
   'ce000000-0000-0000-0000-000000000005', 'agreed');
select is(pg_temp.alerts('cb222222-2222-2222-2222-222222222222', 'reply', 'cd000000-0000-0000-0000-000000000003'), 1,
  'Bob is told about Carol''s reply');
select pg_temp.as_user('cc333333-3333-3333-3333-333333333333');
set local role authenticated;
select public.delete_comment('ce000000-0000-0000-0000-000000000006');
reset role;
select is(pg_temp.alerts('cb222222-2222-2222-2222-222222222222', 'reply', 'cd000000-0000-0000-0000-000000000003'), 0,
  'Carol deletes the reply, and Bob''s alert goes');

-- 5. A comment with replies is kept as "[deleted]": its mention alerts still go.
insert into public.comments (id, post_id, user_id, body) values
  ('ce000000-0000-0000-0000-000000000007', 'cd000000-0000-0000-0000-000000000003', 'cb222222-2222-2222-2222-222222222222', 'look @cau_carol');
insert into public.comments (id, post_id, user_id, parent_comment_id, body) values
  ('ce000000-0000-0000-0000-000000000008', 'cd000000-0000-0000-0000-000000000003', 'ca111111-1111-1111-1111-111111111111',
   'ce000000-0000-0000-0000-000000000007', 'ha');
select is(pg_temp.alerts('cc333333-3333-3333-3333-333333333333', 'mention', 'cd000000-0000-0000-0000-000000000003'), 1,
  'Carol is told she was tagged');
select pg_temp.as_user('cb222222-2222-2222-2222-222222222222');
set local role authenticated;
select public.delete_comment('ce000000-0000-0000-0000-000000000007');
reset role;
select is(pg_temp.alerts('cc333333-3333-3333-3333-333333333333', 'mention', 'cd000000-0000-0000-0000-000000000003'), 0,
  'Bob deletes it (kept as [deleted] for the reply), and the tag alert goes');

select * from finish();

rollback;
