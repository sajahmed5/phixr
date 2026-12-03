-- Fixes from the Group B iPhone tests (20261203140000_teen_rule_age_checks):
--   1. India's no-tracking rule stops learning for under-18s only, never adults.
--   2. A UK teen can only start a chat with someone they follow both ways — in either
--      direction. Each check has a control showing the normal case still works.

begin;

create extension if not exists pgtap with schema extensions;

select plan(8);

grant select, insert, update on public.follows, public.posts, public.profiles to authenticated;  -- local stack lacks these

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('e9c10000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'rac-' || n || '@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'
  from unnest(array['01','02','03','04','05','06','07']) n;
-- 01 India adult, 02 India teen, 03 UK adult, 04 UK teen, 05 Thai teen, 06 Thai teen 2, 07 poster (UK adult)
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('e9c10000-0000-0000-0000-000000000001', 'rac_in_adult', 'IN adult', '1990-01-01', 'IN'),
  ('e9c10000-0000-0000-0000-000000000002', 'rac_in_teen', 'IN teen', (now() - interval '16 years 2 months')::date, 'IN'),
  ('e9c10000-0000-0000-0000-000000000003', 'rac_uk_adult', 'UK adult', '1990-01-01', 'GB'),
  ('e9c10000-0000-0000-0000-000000000004', 'rac_uk_teen', 'UK teen', (now() - interval '16 years 2 months')::date, 'GB'),
  ('e9c10000-0000-0000-0000-000000000005', 'rac_th_teen', 'TH teen', (now() - interval '16 years 2 months')::date, 'TH'),
  ('e9c10000-0000-0000-0000-000000000006', 'rac_th_teen2', 'TH teen 2', (now() - interval '16 years 2 months')::date, 'TH'),
  ('e9c10000-0000-0000-0000-000000000007', 'rac_poster', 'Poster', '1990-01-01', 'GB');
update public.profiles set is_private = false where handle like 'rac_%';
-- In a real account an under-18's India status needs a parent first; these are already in.
update public.profiles set account_status = 'active' where handle like 'rac_%';

insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status)
values ('e9cd0000-0000-0000-0000-000000000001', 'e9c10000-0000-0000-0000-000000000007',
        'https://c/p.jpg', 'https://c/t.jpg', 'image', 'a dog', 'public', 'approved');
insert into public.tags (name) values ('rac_dogtag') on conflict do nothing;
insert into public.post_tags (post_id, tag_id, source)
select 'e9cd0000-0000-0000-0000-000000000001', id, 'user' from public.tags where name = 'rac_dogtag';

create function pg_temp.be(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'e9c10000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true)
$$;
grant execute on function pg_temp.be(text) to authenticated;
create function pg_temp.learned(_n text) returns boolean language sql as $$
  select exists (select 1 from public.user_tags ut join public.tags t on t.id = ut.tag_id
                  where ut.user_id = ('e9c10000-0000-0000-0000-0000000000' || _n)::uuid and t.name = 'rac_dogtag')
$$;

-- 1. Home learning ------------------------------------------------------------------------
select pg_temp.be('01');
set local role authenticated;
select public.record_swipe('e9cd0000-0000-0000-0000-000000000001', 'right');
reset role;
select ok(pg_temp.learned('01'), 'An adult in India: a like teaches Home (no-tracking is for under-18s)');

select pg_temp.be('02');
set local role authenticated;
select public.record_swipe('e9cd0000-0000-0000-0000-000000000001', 'right');
reset role;
select ok(not pg_temp.learned('02'), 'An under-18 in India: a like still teaches Home nothing');

select pg_temp.be('03');
set local role authenticated;
select public.record_swipe('e9cd0000-0000-0000-0000-000000000001', 'right');
reset role;
select ok(pg_temp.learned('03'), 'Control: a UK adult''s like teaches Home');

-- 2. Friends-only chats, both ways --------------------------------------------------------
-- (The inbound check runs first so it can't be fooled by a chat the outbound one made.)
select pg_temp.be('05');
set local role authenticated;
select throws_like($$ select public.start_direct('e9c10000-0000-0000-0000-000000000004') $$,
  '%teen_messages%', 'Still: a teen abroad cannot start a chat with a UK teen who isn''t a friend');
select lives_ok($$ select public.start_direct('e9c10000-0000-0000-0000-000000000006') $$,
  'Control: a Thai teen can still message another Thai teen (it arrives as a request)');
reset role;

select pg_temp.be('04');
set local role authenticated;
select throws_like($$ select public.start_direct('e9c10000-0000-0000-0000-000000000005') $$,
  '%teen_messages%', 'A UK teen cannot start a chat with a teen abroad they don''t follow both ways');
reset role;

insert into public.follows (follower_id, followee_id, status) values
  ('e9c10000-0000-0000-0000-000000000004', 'e9c10000-0000-0000-0000-000000000005', 'accepted'),
  ('e9c10000-0000-0000-0000-000000000005', 'e9c10000-0000-0000-0000-000000000004', 'accepted');
select pg_temp.be('04');
set local role authenticated;
select lives_ok($$ select public.start_direct('e9c10000-0000-0000-0000-000000000005') $$,
  'Control: once they follow each other, the UK teen can start the chat');
select throws_like($$ select public.create_group('rac group', array['e9c10000-0000-0000-0000-000000000006']::uuid[]) $$,
  '%teen_messages%', 'A UK teen cannot add a non-friend to a group either');
reset role;

select * from finish();
rollback;
