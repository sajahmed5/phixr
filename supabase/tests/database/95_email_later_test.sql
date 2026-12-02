-- Before confirming their email, people can look around, follow and write a name and bio,
-- but can't post, comment, add photos or send anything others see. Confirmed accounts
-- (and accounts with no email) are untouched. Each "can't" has a matching "can" so a
-- broken fixture can't pass silently.

begin;

create extension if not exists pgtap with schema extensions;

select plan(22);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'ec111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'confirmed@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'ec222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'unconfirmed@test.local', 'x', null, now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'ec333333-3333-3333-3333-333333333333',
   'authenticated', 'authenticated', null, 'x', null, now(), now(),
   '{"provider":"phone"}', '{}');
insert into public.profiles (id, handle, display_name, date_of_birth) values
  ('ec111111-1111-1111-1111-111111111111', 'el_confirmed', 'Confirmed', '1990-01-01'),
  ('ec222222-2222-2222-2222-222222222222', 'el_unconfirmed', 'Unconfirmed', '1990-01-01'),
  ('ec333333-3333-3333-3333-333333333333', 'el_noemail', 'No Email', '1990-01-01');

-- Who counts as confirmed.
select ok(public.email_confirmed('ec111111-1111-1111-1111-111111111111'), 'Confirmed account counts as confirmed');
select ok(not public.email_confirmed('ec222222-2222-2222-2222-222222222222'), 'Unconfirmed account does not');
select ok(public.email_confirmed('ec333333-3333-3333-3333-333333333333'), 'An account with no email has nothing to confirm');

-- Posts.
select throws_ok(
  $$ insert into public.posts (user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status)
     values ('ec222222-2222-2222-2222-222222222222', 'https://cdn.test/u.jpg', 'https://cdn.test/u_t.jpg',
             'image', '', 'public', 'approved') $$,
  'P0001', 'confirm_email', 'Unconfirmed account can''t post');
select lives_ok(
  $$ insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status)
     values ('ecd00000-0000-0000-0000-000000000001', 'ec111111-1111-1111-1111-111111111111',
             'https://cdn.test/c.jpg', 'https://cdn.test/c_t.jpg', 'image', '', 'public', 'approved') $$,
  'Confirmed account can post');
select lives_ok(
  $$ insert into public.posts (user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status)
     values ('ec333333-3333-3333-3333-333333333333', 'https://cdn.test/n.jpg', 'https://cdn.test/n_t.jpg',
             'image', '', 'public', 'approved') $$,
  'Account with no email can post');

-- Comments.
select throws_ok(
  $$ insert into public.comments (post_id, user_id, body)
     values ('ecd00000-0000-0000-0000-000000000001', 'ec222222-2222-2222-2222-222222222222', 'hi') $$,
  'P0001', 'confirm_email', 'Unconfirmed account can''t comment');
select lives_ok(
  $$ insert into public.comments (post_id, user_id, body)
     values ('ecd00000-0000-0000-0000-000000000001', 'ec111111-1111-1111-1111-111111111111', 'hi') $$,
  'Confirmed account can comment');

-- What an unconfirmed account CAN do.
select lives_ok(
  $$ insert into public.follows (follower_id, followee_id, status)
     values ('ec222222-2222-2222-2222-222222222222', 'ec111111-1111-1111-1111-111111111111', 'accepted') $$,
  'Unconfirmed account can follow');
select lives_ok(
  $$ update public.profiles set display_name = 'New Name', bio = 'hello'
     where id = 'ec222222-2222-2222-2222-222222222222' $$,
  'Unconfirmed account can change name and bio');

-- Profile and cover photos.
select throws_ok(
  $$ update public.profiles set avatar_url = 'https://cdn.test/a.jpg'
     where id = 'ec222222-2222-2222-2222-222222222222' $$,
  'P0001', 'confirm_email', 'Unconfirmed account can''t add a profile photo');
select throws_ok(
  $$ update public.profiles set cover_url = 'https://cdn.test/cv.jpg'
     where id = 'ec222222-2222-2222-2222-222222222222' $$,
  'P0001', 'confirm_email', 'Unconfirmed account can''t add a cover photo');
select lives_ok(
  $$ update public.profiles set avatar_url = 'https://cdn.test/a.jpg'
     where id = 'ec111111-1111-1111-1111-111111111111' $$,
  'Confirmed account can add a profile photo');

-- Every gated table has its rule, and files are gated too.
select is(
  (select count(distinct c.relname)::int from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where t.tgname in ('a_confirm_email', 'a_confirm_email_new') and not t.tgisinternal),
  11, 'The rule sits on all 11 tables (posts, stories, comments, messages, boosts, places, venues, applications, ticks, drafts, profiles)');
select ok(
  exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
           and policyname = 'objects_confirm_email' and permissive = 'RESTRICTIVE'),
  'File uploads need a confirmed email (restrictive storage rule)');

-- Who can call what.
select ok(not has_function_privilege('anon', 'public.my_email_confirmed()', 'execute'), 'Visitors can''t ask my_email_confirmed');
select ok(not has_function_privilege('anon', 'public.claim_email_fix()', 'execute'), 'Visitors can''t claim an address fix');
select ok(not has_function_privilege('authenticated', 'public.email_confirmed(uuid)', 'execute'),
  'Signed-in people can''t ask about someone else''s email');

-- Fixing a mistyped address: 5 a day, and only before confirming.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"ec222222-2222-2222-2222-222222222222","role":"authenticated"}', true);
select is(
  (select count(*)::int from generate_series(1, 5) where public.claim_email_fix()),
  5, 'An unconfirmed account gets 5 address fixes');
select ok(not public.claim_email_fix(), 'The 6th in a day is refused');
select set_config('request.jwt.claims',
  '{"sub":"ec111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
select ok(not public.claim_email_fix(), 'A confirmed account gets none');
select ok(public.my_email_confirmed(), 'my_email_confirmed says yes to a confirmed account');
reset role;

select * from finish();

rollback;
