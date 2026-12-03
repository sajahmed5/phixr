-- 20261203170000_trending_seen_sinks: in Trending, a post you've already liked drops below
-- posts you haven't seen, but still shows when there's little else. A skipped one sinks
-- furthest. Controls show the ranking before the like.

begin;

create extension if not exists pgtap with schema extensions;

select plan(5);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('e9a10000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'tss-' || n || '@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'
  from unnest(array['01','02']) n;
-- 01 the viewer, 02 the poster
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('e9a10000-0000-0000-0000-000000000001', 'tss_viewer', 'Viewer', '1990-01-01', 'GB'),
  ('e9a10000-0000-0000-0000-000000000002', 'tss_poster', 'Poster', '1990-01-01', 'GB');
update public.profiles set account_status = 'active', is_private = false where handle like 'tss_%';

-- A is very popular, B and C are not.
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status, like_count)
values
  ('e9ad0000-0000-0000-0000-00000000000a', 'e9a10000-0000-0000-0000-000000000002', 'https://c/a.jpg', 'https://c/a.jpg', 'image', 'A', 'public', 'approved', 500),
  ('e9ad0000-0000-0000-0000-00000000000b', 'e9a10000-0000-0000-0000-000000000002', 'https://c/b.jpg', 'https://c/b.jpg', 'image', 'B', 'public', 'approved', 0),
  ('e9ad0000-0000-0000-0000-00000000000c', 'e9a10000-0000-0000-0000-000000000002', 'https://c/c.jpg', 'https://c/c.jpg', 'image', 'C', 'public', 'approved', 0);

select set_config('request.jwt.claims',
  json_build_object('sub', 'e9a10000-0000-0000-0000-000000000001', 'role', 'authenticated')::text, true);

create function pg_temp.pos(_id uuid) returns bigint language sql as $$
  select n from (select d.id, row_number() over () as n from public.get_discover(1000) d) x where x.id = _id
$$;

select ok(pg_temp.pos('e9ad0000-0000-0000-0000-00000000000a') < pg_temp.pos('e9ad0000-0000-0000-0000-00000000000b'),
  'Control: before any like, the popular post A comes before B');

insert into public.swipes (user_id, post_id, direction) values
  ('e9a10000-0000-0000-0000-000000000001', 'e9ad0000-0000-0000-0000-00000000000a', 'right'),
  ('e9a10000-0000-0000-0000-000000000001', 'e9ad0000-0000-0000-0000-00000000000c', 'left');

select ok(pg_temp.pos('e9ad0000-0000-0000-0000-00000000000a') > pg_temp.pos('e9ad0000-0000-0000-0000-00000000000b'),
  'Once liked, A drops below B, which they haven''t seen');
select ok(pg_temp.pos('e9ad0000-0000-0000-0000-00000000000a') is not null,
  'A still shows, further down (there''s little else here)');
select ok(pg_temp.pos('e9ad0000-0000-0000-0000-00000000000c') > pg_temp.pos('e9ad0000-0000-0000-0000-00000000000a'),
  'A skipped post sinks below a liked one');
select ok(position('trend_seen_liked' in pg_get_functiondef(
    'public.search_posts_local(text, integer, integer, text, boolean)'::regprocedure)) > 0,
  'Trending near you uses the same setting');

select * from finish();
rollback;
