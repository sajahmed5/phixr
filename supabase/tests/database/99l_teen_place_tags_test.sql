-- Under-18s may tag a place on a post (20261203120000_teen_place_tags), in the UK too.
-- Adults never see those posts on a place page or the map; other teens do. The
-- teen_no_location switch still strips a teen's location wherever it's turned on.

begin;

create extension if not exists pgtap with schema extensions;

select plan(9);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('e9c10000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'tpt-' || n || '@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'
  from unnest(array['01','02','03','04']) n;
-- UK teen Tia (16, public), UK teen Kai (16), UK adult Ada, Thai teen Ari (16).
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('e9c10000-0000-0000-0000-000000000001', 'tpt_tia', 'Tia', (now() - interval '16 years 2 months')::date, 'GB'),
  ('e9c10000-0000-0000-0000-000000000002', 'tpt_kai', 'Kai', (now() - interval '16 years 2 months')::date, 'GB'),
  ('e9c10000-0000-0000-0000-000000000003', 'tpt_ada', 'Ada', '1990-01-01', 'GB'),
  ('e9c10000-0000-0000-0000-000000000004', 'tpt_ari', 'Ari', (now() - interval '16 years 2 months')::date, 'TH');
update public.profiles set is_private = false where handle in ('tpt_tia', 'tpt_ari');

insert into public.venues (id, provider, provider_place_id, name, lat, lon)
values ('e9cf0000-0000-0000-0000-000000000001', 'apple', 'tpt-cafe', 'Test Café', 53.48, -2.24);

insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status,
                          location_label, location_cell, venue_id) values
  ('e9cd0000-0000-0000-0000-000000000001', 'e9c10000-0000-0000-0000-000000000001', 'https://c/p.jpg', 'https://c/t.jpg', 'image',
   'teen lunch', 'public', 'approved', 'Test Café', 'gh5:gcw2n', 'e9cf0000-0000-0000-0000-000000000001'),
  ('e9cd0000-0000-0000-0000-000000000002', 'e9c10000-0000-0000-0000-000000000003', 'https://c/p.jpg', 'https://c/t.jpg', 'image',
   'adult lunch', 'public', 'approved', 'Test Café', 'gh5:gcw2n', 'e9cf0000-0000-0000-0000-000000000001');

create function pg_temp.be(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'e9c10000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true)
$$;
grant execute on function pg_temp.be(text) to authenticated;

-- A UK teen's post keeps its place and its link to the place.
select is((select location_label from public.posts where id = 'e9cd0000-0000-0000-0000-000000000001'), 'Test Café',
  'A UK teen''s post keeps the place they tagged');
select is((select venue_id from public.posts where id = 'e9cd0000-0000-0000-0000-000000000001'),
  'e9cf0000-0000-0000-0000-000000000001'::uuid, '...and stays linked to that place');

-- The place page: teens see the teen's post, adults never do.
select pg_temp.be('02');
set local role authenticated;
select ok(exists (select 1 from public.get_venue_posts('e9cf0000-0000-0000-0000-000000000001', 50) v
                  where v.id = 'e9cd0000-0000-0000-0000-000000000001'),
  'Another teen sees the teen''s post on the place page');
reset role;
select pg_temp.be('03');
set local role authenticated;
select ok(not exists (select 1 from public.get_venue_posts('e9cf0000-0000-0000-0000-000000000001', 50) v
                      where v.id = 'e9cd0000-0000-0000-0000-000000000001'),
  'An adult never sees the teen''s post on the place page');
select ok(not exists (select 1 from public.get_place_posts('e9cf0000-0000-0000-0000-000000000001', null, 50, 0) v
                      where v.id = 'e9cd0000-0000-0000-0000-000000000001'),
  '...or in the place''s post list');
select ok(exists (select 1 from public.get_venue_posts('e9cf0000-0000-0000-0000-000000000001', 50) v
                  where v.id = 'e9cd0000-0000-0000-0000-000000000002'),
  'Control: the adult sees an adult''s post there');
reset role;

-- The switch still works wherever it's on (here: Thailand, inside this test only).
update public.country_rules set teen_no_location = true where code = 'TH';
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status,
                          location_label, location_cell) values
  ('e9cd0000-0000-0000-0000-000000000003', 'e9c10000-0000-0000-0000-000000000004', 'https://c/p.jpg', 'https://c/t.jpg', 'image',
   'thai lunch', 'public', 'approved', 'Bangkok', 'gh5:w4rqn');
select is((select location_label from public.posts where id = 'e9cd0000-0000-0000-0000-000000000003'), null,
  'Where teen_no_location is on, a teen''s post keeps no place');
select is((select location_cell from public.posts where id = 'e9cd0000-0000-0000-0000-000000000003'), null,
  '...and no area');
select is((select teen_no_location from public.country_rules where code = 'GB'), false,
  'The UK switch is off');

select * from finish();
rollback;
