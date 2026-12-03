-- Under-18s are never shown adults in people suggestions, in any country
-- (20261203110000_teen_no_adult_suggestions). Teens may still be shown other teens where
-- the country allows it, and adults are still shown adults.

begin;

create extension if not exists pgtap with schema extensions;

select plan(6);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('e9b10000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'tna-' || n || '@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'
  from unnest(array['01','02','03','04']) n;
-- All in Thailand (no teen_no_suggestions switch): Tam (14), Tia (15, public), Ada and Ben (adults).
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('e9b10000-0000-0000-0000-000000000001', 'tna_tam', 'Tam', (now() - interval '14 years 2 months')::date, 'TH'),
  ('e9b10000-0000-0000-0000-000000000002', 'tna_tia', 'Tia', (now() - interval '15 years 2 months')::date, 'TH'),
  ('e9b10000-0000-0000-0000-000000000003', 'tna_ada', 'Ada', '1990-01-01', 'TH'),
  ('e9b10000-0000-0000-0000-000000000004', 'tna_ben', 'Ben', '1990-01-01', 'TH');
update public.profiles set is_private = false, require_follow_approval = false where handle = 'tna_tia';

-- A shared interest, and a public post each from Tia and Ben, so there's someone to suggest.
insert into public.tags (id, name) values ('e9baaaaa-0000-0000-0000-000000000001', 'tna-interest');
insert into public.user_tags (user_id, tag_id)
select ('e9b10000-0000-0000-0000-0000000000' || n)::uuid, 'e9baaaaa-0000-0000-0000-000000000001'
  from unnest(array['01','03']) n;
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status) values
  ('e9bd0000-0000-0000-0000-000000000002', 'e9b10000-0000-0000-0000-000000000002', 'https://c/p.jpg', 'https://c/t.jpg', 'image', '', 'public', 'approved'),
  ('e9bd0000-0000-0000-0000-000000000004', 'e9b10000-0000-0000-0000-000000000004', 'https://c/p.jpg', 'https://c/t.jpg', 'image', '', 'public', 'approved');
insert into public.post_tags (post_id, tag_id, source)
select ('e9bd0000-0000-0000-0000-0000000000' || n)::uuid, 'e9baaaaa-0000-0000-0000-000000000001', 'user'
  from unnest(array['02','04']) n;

create function pg_temp.be(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'e9b10000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true)
$$;
grant execute on function pg_temp.be(text) to authenticated;

select pg_temp.be('01');
set local role authenticated;
select ok(not exists (select 1 from public.people_to_follow(50) t where t.handle = 'tna_ben'),
  'A Thai teen isn''t shown an adult in "People you might like"');
select ok(not exists (select 1 from public.get_suggested_accounts(50) t where t.handle = 'tna_ben'),
  '...or in sign-up suggestions');
select ok(not exists (select 1 from public.recommended_accounts(50) t where t.handle = 'tna_ben'),
  '...or in Find people');
select ok(exists (select 1 from public.people_to_follow(50) t where t.handle = 'tna_tia'),
  'Control: a Thai teen can still be shown another teen');
reset role;

select pg_temp.be('03');
set local role authenticated;
select ok(exists (select 1 from public.people_to_follow(50) t where t.handle = 'tna_ben'),
  'Control: an adult is shown an adult');
select ok(not exists (select 1 from public.people_to_follow(50) t where t.handle = 'tna_tia'),
  'Control: an adult is never shown a teen');
reset role;

select * from finish();
rollback;
