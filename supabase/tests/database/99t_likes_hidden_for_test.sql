-- 20261204091000_likes_hidden_for: the app learns which posters hide their like counts,
-- so their pictures under "Find people to follow" show no number. Controls: someone who
-- doesn't hide them isn't listed, and your own setting never hides your own count.

begin;

create extension if not exists pgtap with schema extensions;

select plan(5);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('e9f10000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'lhf-' || n || '@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'
  from unnest(array['01','02','03']) n;
-- 01 the viewer (hides their own), 02 hides, 03 doesn't
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('e9f10000-0000-0000-0000-000000000001', 'lhf_viewer', 'Viewer', '1990-01-01', 'GB'),
  ('e9f10000-0000-0000-0000-000000000002', 'lhf_hides', 'Hides', '1990-01-01', 'GB'),
  ('e9f10000-0000-0000-0000-000000000003', 'lhf_shows', 'Shows', '1990-01-01', 'GB');
insert into public.user_wellbeing (user_id, hide_like_counts_mine) values
  ('e9f10000-0000-0000-0000-000000000001', true),
  ('e9f10000-0000-0000-0000-000000000002', true),
  ('e9f10000-0000-0000-0000-000000000003', false)
on conflict (user_id) do update set hide_like_counts_mine = excluded.hide_like_counts_mine;

select set_config('request.jwt.claims',
  json_build_object('sub', 'e9f10000-0000-0000-0000-000000000001', 'role', 'authenticated')::text, true);
set local role authenticated;

create temp table got as
select * from public.likes_hidden_for(array[
  'e9f10000-0000-0000-0000-000000000001', 'e9f10000-0000-0000-0000-000000000002',
  'e9f10000-0000-0000-0000-000000000003']::uuid[]) as u(id);

reset role;

select ok(exists (select 1 from got where id = 'e9f10000-0000-0000-0000-000000000002'),
  'Someone who hides their like counts is listed');
select ok(not exists (select 1 from got where id = 'e9f10000-0000-0000-0000-000000000003'),
  'Control: someone who shows them is not');
select ok(not exists (select 1 from got where id = 'e9f10000-0000-0000-0000-000000000001'),
  'Your own setting never hides your own count from you');
select ok(not has_function_privilege('anon', 'public.likes_hidden_for(uuid[])', 'execute'),
  'Signed-out visitors can''t call it');
select ok(has_function_privilege('authenticated', 'public.likes_hidden_for(uuid[])', 'execute'),
  'Signed-in people can');

select * from finish();
rollback;
