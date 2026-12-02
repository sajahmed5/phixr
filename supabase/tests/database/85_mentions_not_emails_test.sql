-- An @ inside a word (an email address) isn't a mention; one at the start of a word is.

begin;

create extension if not exists pgtap with schema extensions;

select plan(4);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'aa111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'mention-writer@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'bb222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'mention-gmail@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}');
insert into public.profiles (id, handle, display_name, date_of_birth) values
  ('aa111111-1111-1111-1111-111111111111', 'mention_writer', 'Writer', '1990-01-01'),
  ('bb222222-2222-2222-2222-222222222222', 'gmailtest', 'Gmail Test', '1990-01-01');
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status)
values ('dd000000-0000-0000-0000-0000000000aa', 'aa111111-1111-1111-1111-111111111111',
        'https://cdn.test/m.jpg', 'https://cdn.test/m_t.jpg', 'image', '', 'public', 'approved'),
       ('dd000000-0000-0000-0000-0000000000bb', 'aa111111-1111-1111-1111-111111111111',
        'https://cdn.test/n.jpg', 'https://cdn.test/n_t.jpg', 'image', '', 'public', 'approved');

create function pg_temp.mentions() returns integer language sql as $$
  select count(*)::integer from public.notifications
  where user_id = 'bb222222-2222-2222-2222-222222222222' and type = 'mention'
$$;

select public.notify_mentions('write to someone.name+x@gmailtest.com 😂',
  'aa111111-1111-1111-1111-111111111111', 'dd000000-0000-0000-0000-0000000000aa', null);
select is(pg_temp.mentions(), 0, 'An email address mentions nobody');

select public.notify_mentions('@gmailtestx is someone else',
  'aa111111-1111-1111-1111-111111111111', 'dd000000-0000-0000-0000-0000000000aa', null);
select is(pg_temp.mentions(), 0, 'A longer handle isn''t a mention of the shorter one');

select public.notify_mentions('hello @GmailTest!',
  'aa111111-1111-1111-1111-111111111111', 'dd000000-0000-0000-0000-0000000000aa', null);
select is(pg_temp.mentions(), 1, 'A mention at the start of a word still notifies');

-- Another post: alerts about the same post are merged.
select public.notify_mentions('(@gmailtest) again',
  'aa111111-1111-1111-1111-111111111111', 'dd000000-0000-0000-0000-0000000000bb', null);
select is(pg_temp.mentions(), 2, 'So does one after a bracket');

select * from finish();

rollback;
