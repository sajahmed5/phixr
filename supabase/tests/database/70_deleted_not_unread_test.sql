-- A deleted message is never unread. An earlier message that hasn't been read still is.

begin;

create extension if not exists pgtap with schema extensions;

select plan(8);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'a7111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'del-test-alice@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b7222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'del-test-bob@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}');
insert into public.profiles (id, handle, display_name, date_of_birth) values
  ('a7111111-1111-1111-1111-111111111111', 'del_alice', 'Del Alice', '1990-01-01'),
  ('b7222222-2222-2222-2222-222222222222', 'del_bob',   'Del Bob',   '1990-01-01');

insert into public.conversations (id, type, created_by)
values ('c7000000-0000-0000-0000-000000000001', 'direct', 'b7222222-2222-2222-2222-222222222222');
insert into public.conversation_members (conversation_id, user_id, last_read_at) values
  ('c7000000-0000-0000-0000-000000000001', 'a7111111-1111-1111-1111-111111111111', now() - interval '1 hour'),
  ('c7000000-0000-0000-0000-000000000001', 'b7222222-2222-2222-2222-222222222222', now() - interval '1 hour');

-- Alice's view of the chat.
create function pg_temp.alice_unread() returns boolean language sql as $$
  select c.unread from public.get_conversations() c where c.id = 'c7000000-0000-0000-0000-000000000001'
$$;
select set_config('request.jwt.claims',
  '{"sub":"a7111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

select is(pg_temp.alice_unread(), false, 'An empty chat is not unread');

insert into public.messages (id, conversation_id, sender_id, body, created_at) values
  ('d7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000001',
   'b7222222-2222-2222-2222-222222222222', 'first', now() - interval '10 minutes');
select is(pg_temp.alice_unread(), true, 'A new message is unread');

insert into public.messages (id, conversation_id, sender_id, body, created_at) values
  ('d7000000-0000-0000-0000-000000000002', 'c7000000-0000-0000-0000-000000000001',
   'b7222222-2222-2222-2222-222222222222', 'second', now() - interval '5 minutes');
update public.messages set deleted_at = now(), body = null where id = 'd7000000-0000-0000-0000-000000000002';
select is(pg_temp.alice_unread(), true, 'The earlier message is still unread when a later one is deleted');
select is((select c.last_body from public.get_conversations() c
           where c.id = 'c7000000-0000-0000-0000-000000000001'),
  '[deleted]', 'The preview still says the latest was deleted');

update public.messages set deleted_at = now(), body = null where id = 'd7000000-0000-0000-0000-000000000001';
select is(pg_temp.alice_unread(), false, 'Nothing is unread once every message is deleted');

-- Mark as unread goes to the newest message that's still there.
insert into public.messages (id, conversation_id, sender_id, body, created_at) values
  ('d7000000-0000-0000-0000-000000000003', 'c7000000-0000-0000-0000-000000000001',
   'b7222222-2222-2222-2222-222222222222', 'third', now() - interval '4 minutes'),
  ('d7000000-0000-0000-0000-000000000004', 'c7000000-0000-0000-0000-000000000001',
   'b7222222-2222-2222-2222-222222222222', 'fourth', now() - interval '2 minutes');
update public.messages set deleted_at = now(), body = null where id = 'd7000000-0000-0000-0000-000000000004';
update public.conversation_members set last_read_at = now()
 where conversation_id = 'c7000000-0000-0000-0000-000000000001'
   and user_id = 'a7111111-1111-1111-1111-111111111111';
select is(pg_temp.alice_unread(), false, 'Read, so not unread');
select public.mark_conversation_unread('c7000000-0000-0000-0000-000000000001');
select is(pg_temp.alice_unread(), true, 'Mark as unread works past a deleted message');

-- Your own messages never make your chat unread.
insert into public.messages (conversation_id, sender_id, body, created_at) values
  ('c7000000-0000-0000-0000-000000000001', 'a7111111-1111-1111-1111-111111111111', 'mine', now());
select is(pg_temp.alice_unread(), false, 'My own message is not unread for me');

select * from finish();

rollback;
