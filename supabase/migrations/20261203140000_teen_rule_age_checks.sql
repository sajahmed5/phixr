-- Two fixes from the Group B iPhone tests (3 December 2026).
--
-- 1. India's "no tracking" rule stopped Home learning for ADULTS too. `_teen_rule` only says
--    whether a rule is on in someone's countries — it never looks at age — and the three
--    places that stop learning (likes/skips, views, follows) forgot to ask "is this an
--    under-18?". Now they do, so adults in India (or connecting from India) learn again and
--    under-18s there still don't.
--
-- 2. A UK teen could message a teen abroad they don't follow both ways. The friends-only
--    rule (Ofcom ICU F1.4) only protected the person being messaged. Now it also applies to
--    the under-18 doing the messaging: a teen whose country has the rule can only start a
--    chat (or add someone to a group) when they follow each other.

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

-- 1. No tracking applies to under-18s only ------------------------------------------------
select pg_temp._patch('public.record_swipe(uuid, text)'::regprocedure,
  $f$if public._teen_rule(auth.uid(), 'no_tracking') then$f$,
  $f$if public.is_minor(auth.uid()) and public._teen_rule(auth.uid(), 'no_tracking') then$f$);
select pg_temp._patch('public.record_view_events(jsonb)'::regprocedure,
  $f$where s.delta <> 0 and not public._teen_rule(_uid, 'no_tracking')$f$,
  $f$where s.delta <> 0 and not (public.is_minor(_uid) and public._teen_rule(_uid, 'no_tracking'))$f$);
select pg_temp._patch('public._apply_follow_affinity(uuid, uuid)'::regprocedure,
  $f$if _delta <= 0 or public._teen_rule(_follower, 'no_tracking') then$f$,
  $f$if _delta <= 0 or (public.is_minor(_follower) and public._teen_rule(_follower, 'no_tracking')) then$f$);

drop function pg_temp._patch(regprocedure, text, text);

-- 2. Friends-only chats bind the under-18 who starts them, too -----------------------------
create or replace function public.tg_members_age_gate()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare _band text := (select age_band from public.profiles where id = new.user_id);
begin
  if exists (
    select 1 from public.conversation_members cm
    join public.profiles p on p.id = cm.user_id
    where cm.conversation_id = new.conversation_id
      and cm.user_id <> new.user_id
      and p.age_band is distinct from _band
  ) then
    raise exception 'age_gate: minors can only message users in the same age band';
  end if;
  -- Someone adds an under-18 whose country keeps chats to friends: they must be friends.
  if _band = 'minor' and auth.uid() is not null and auth.uid() <> new.user_id
     and public._teen_rule(new.user_id, 'dm_friends_only')
     and not public._follow_each_other(auth.uid(), new.user_id) then
    raise exception 'teen_messages: you can message under-18s once you follow each other';
  end if;
  -- An under-18 whose country keeps chats to friends adds someone: same rule, other way.
  if auth.uid() is not null and auth.uid() <> new.user_id
     and public.is_minor(auth.uid())
     and public._teen_rule(auth.uid(), 'dm_friends_only')
     and not public._follow_each_other(auth.uid(), new.user_id) then
    raise exception 'teen_messages: you can message people once you follow each other';
  end if;
  return new;
end $$;
revoke all on function public.tg_members_age_gate() from public, anon, authenticated;
