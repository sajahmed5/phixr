-- A private account never has an "Everyone" post: what it saves as "Everyone" is stored as
-- "Followers", going private turns its "Everyone" posts into "Followers" (remembered, so going
-- public can bring them back), and a stranger can't read them. Public accounts are the
-- positive control throughout, so a broken fixture can't pass silently.

begin;

create extension if not exists pgtap with schema extensions;

select plan(14);

-- Pia: adult, private. Pub: adult, public. Tess: 15 (private by default). Val: a stranger.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('f9c00000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'pmf-' || n || '@test.local', 'x', now(), now(), now(),
       '{"provider":"email"}', '{}'
  from unnest(array['01','02','03','04']) as n;

insert into public.profiles (id, handle, display_name, date_of_birth) values
  ('f9c00000-0000-0000-0000-000000000001', 'pmf_pia',  'Pia',  '1990-01-01'),
  ('f9c00000-0000-0000-0000-000000000002', 'pmf_pub',  'Pub',  '1990-01-01'),
  ('f9c00000-0000-0000-0000-000000000003', 'pmf_tess', 'Tess', '2011-06-01'),
  ('f9c00000-0000-0000-0000-000000000004', 'pmf_val',  'Val',  '1990-01-01');
update public.profiles set is_private = true where id = 'f9c00000-0000-0000-0000-000000000001';

create function pg_temp.post(_id text, _user text, _vis text) returns void language sql as $$
  insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status)
  values (('f9cd0000-0000-0000-0000-0000000000' || _id)::uuid,
          ('f9c00000-0000-0000-0000-0000000000' || _user)::uuid,
          'https://cdn.test/p.jpg', 'https://cdn.test/p_t.jpg', 'image', '', _vis, 'approved');
$$;
create function pg_temp.vis(_id text) returns text language sql as $$
  select visibility from public.posts where id = ('f9cd0000-0000-0000-0000-0000000000' || _id)::uuid;
$$;
create function pg_temp.remembered(_id text) returns boolean language sql as $$
  select exists (select 1 from public.posts_made_private
                 where post_id = ('f9cd0000-0000-0000-0000-0000000000' || _id)::uuid);
$$;
create function pg_temp.as_user(_uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
$$;

-- Saving.
select pg_temp.post('11', '01', 'public');
select pg_temp.post('21', '02', 'public');
select pg_temp.post('22', '02', 'private');
select pg_temp.post('23', '02', 'groups');
select pg_temp.post('31', '03', 'public');

select is(pg_temp.vis('11'), 'private', 'A private account''s "Everyone" post is stored as "Followers"');
select is(pg_temp.vis('21'), 'public',  'Control: a public account''s "Everyone" post stays "Everyone"');
select is(pg_temp.vis('31'), 'private', 'An under-18''s "Everyone" post is stored as "Followers"');

update public.posts set visibility = 'public' where id = 'f9cd0000-0000-0000-0000-000000000011';
select is(pg_temp.vis('11'), 'private', 'Editing a private account''s post to "Everyone" keeps it "Followers"');
update public.posts set caption = 'edited' where id = 'f9cd0000-0000-0000-0000-000000000011';
select is((select caption from public.posts where id = 'f9cd0000-0000-0000-0000-000000000011'), 'edited',
  'A private account can still edit its posts');

-- Someone outside can't open the private account's post by link; the public one is the control.
set local role anon;
select is_empty($$ select 1 from public.get_public_post('f9cd0000-0000-0000-0000-000000000011') $$,
  'A public link refuses the private account''s post');
select isnt_empty($$ select 1 from public.get_public_post('f9cd0000-0000-0000-0000-000000000021') $$,
  'Control: a public link serves the public account''s "Everyone" post');
reset role;

-- Pub goes private.
update public.profiles set is_private = true where id = 'f9c00000-0000-0000-0000-000000000002';
select is(pg_temp.vis('21'), 'private', 'Going private turns "Everyone" posts into "Followers"');
select ok(pg_temp.remembered('21'), '...and remembers them, so they can come back');
select ok(not pg_temp.remembered('22'), 'A post that was already "Followers" is not remembered');
select is(pg_temp.vis('23'), 'groups', 'A Groups post is left alone');

-- Pub goes public again and accepts the offer to bring them back.
update public.profiles set is_private = false where id = 'f9c00000-0000-0000-0000-000000000002';
select pg_temp.as_user('f9c00000-0000-0000-0000-000000000002');
set local role authenticated;
select is(public.set_all_my_posts_visibility('public'), 1, 'Going public brings back the one remembered post');
reset role;
select is(pg_temp.vis('21'), 'public', '...which is "Everyone" again');
select is(pg_temp.vis('22'), 'private', '...and the post that was always "Followers" stays so');

select * from finish();
rollback;
