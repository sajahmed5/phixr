-- 20261203180000_hidden_like_counts_in_search: Search, Trending and tag pages send no like
-- count for a post whose owner hides their like counts. The owner still sees their own,
-- and someone who doesn't hide them shows as before.

begin;

create extension if not exists pgtap with schema extensions;

select plan(5);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('e9b10000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'hlc-' || n || '@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'
  from unnest(array['01','02','03']) n;
-- 01 the viewer, 02 hides their like counts, 03 doesn't
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('e9b10000-0000-0000-0000-000000000001', 'hlc_viewer', 'Viewer', '1990-01-01', 'GB'),
  ('e9b10000-0000-0000-0000-000000000002', 'hlc_hider', 'Hider', '1990-01-01', 'GB'),
  ('e9b10000-0000-0000-0000-000000000003', 'hlc_shower', 'Shower', '1990-01-01', 'GB');
update public.profiles set account_status = 'active', is_private = false where handle like 'hlc_%';
insert into public.user_wellbeing (user_id, hide_like_counts_mine)
values ('e9b10000-0000-0000-0000-000000000002', true);

insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status, like_count)
values
  ('e9bd0000-0000-0000-0000-000000000002', 'e9b10000-0000-0000-0000-000000000002', 'https://c/h.jpg', 'https://c/h.jpg', 'image', 'hidden', 'public', 'approved', 7),
  ('e9bd0000-0000-0000-0000-000000000003', 'e9b10000-0000-0000-0000-000000000003', 'https://c/s.jpg', 'https://c/s.jpg', 'image', 'shown', 'public', 'approved', 5);
insert into public.tags (name) values ('hlc_tag') on conflict do nothing;
insert into public.post_tags (post_id, tag_id, source)
select p, t.id, 'user' from public.tags t,
  unnest(array['e9bd0000-0000-0000-0000-000000000002', 'e9bd0000-0000-0000-0000-000000000003']::uuid[]) p
where t.name = 'hlc_tag';

create function pg_temp.be(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'e9b10000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true)
$$;

select pg_temp.be('01');
select is((select like_count from public.search_posts_by_tag('hlc_tag', 50, 0) where id = 'e9bd0000-0000-0000-0000-000000000002'),
  null, 'Tag page: no like count for a post whose owner hides them');
select is((select like_count from public.search_posts_by_tag('hlc_tag', 50, 0) where id = 'e9bd0000-0000-0000-0000-000000000003'),
  5, 'Control: a post whose owner doesn''t hide them shows its count');
select is((select like_count from public.get_discover(1000) where id = 'e9bd0000-0000-0000-0000-000000000002'),
  null, 'Trending: no like count for it either');
select ok(position('_shown_like_count' in pg_get_functiondef(
    'public.search_posts_local(text, integer, integer, text, boolean)'::regprocedure)) > 0
  and position('_shown_like_count' in pg_get_functiondef(
    'public.search_posts(text, integer, integer, text)'::regprocedure)) > 0,
  'Search (Local and Worldwide) use the same rule');

select pg_temp.be('02');
select is((select like_count from public.search_posts_by_tag('hlc_tag', 50, 0) where id = 'e9bd0000-0000-0000-0000-000000000002'),
  7, 'The owner still sees their own count');

select * from finish();
rollback;
