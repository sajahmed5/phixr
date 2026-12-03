-- 20261204090000_trending_endless: Trending on Discover keeps going until there are no
-- more posts. Each page leaves out what's already been shown, so nothing repeats and
-- nothing is missed; the last page is empty. A control shows one call still sees all.

begin;

create extension if not exists pgtap with schema extensions;

select plan(7);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('e9e10000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'ten-' || n || '@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'
  from unnest(array['01','02']) n;
-- 01 the viewer, 02 the poster
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('e9e10000-0000-0000-0000-000000000001', 'ten_viewer', 'Viewer', '1990-01-01', 'GB'),
  ('e9e10000-0000-0000-0000-000000000002', 'ten_poster', 'Poster', '1990-01-01', 'GB');
update public.profiles set account_status = 'active', is_private = false where handle like 'ten_%';

-- Five public posts by the poster.
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status, like_count)
select ('e9ed0000-0000-0000-0000-00000000000' || n)::uuid, 'e9e10000-0000-0000-0000-000000000002',
       'https://c/' || n || '.jpg', 'https://c/' || n || '.jpg', 'image', 'post ' || n, 'public', 'approved', n::int
  from unnest(array['1','2','3','4','5']) n;

select set_config('request.jwt.claims',
  json_build_object('sub', 'e9e10000-0000-0000-0000-000000000001', 'role', 'authenticated')::text, true);

-- Only this test's posts (the database may hold others).
create function pg_temp.mine(_limit int, _exclude uuid[]) returns uuid[] language sql as $$
  select coalesce(array_agg(d.id), '{}') from public.get_discover(_limit, _exclude) d
   where d.user_id = 'e9e10000-0000-0000-0000-000000000002'
$$;
create temp table shown (id uuid);

select is(cardinality(pg_temp.mine(1000, '{}')), 5,
  'Control: one big call sees all five posts');
select is(cardinality(pg_temp.mine(1000, array['e9ed0000-0000-0000-0000-000000000001']::uuid[])), 4,
  'A post already shown is left out');

-- Page through two at a time, as the app does when you scroll.
insert into shown select unnest(pg_temp.mine(2, '{}'));
insert into shown select unnest(pg_temp.mine(2, (select array_agg(id) from shown)));
insert into shown select unnest(pg_temp.mine(2, (select array_agg(id) from shown)));
select is((select count(*) from shown), 5::bigint, 'Scrolling on brings up every post');
select is((select count(distinct id) from shown), 5::bigint, 'And none of them twice');
select is(cardinality(pg_temp.mine(2, (select array_agg(id) from shown))), 0,
  'Once everything has been shown, there are no more');

select ok(not has_function_privilege('anon', 'public.get_discover(integer, uuid[])', 'execute'),
  'Signed-out visitors still can''t call it');
select ok(not exists (select 1 from pg_proc where proname = 'get_discover' and pronargs = 1),
  'The old one-page version is gone, so a call is never ambiguous');

select * from finish();
rollback;
