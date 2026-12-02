-- ============================================================================
-- 20261202060000_comment_alert_undo
--
-- Deleting your own comment now takes back the alert it sent. Before, the post owner
-- kept "X commented on your post" (or the comment's author kept "X replied") for a
-- comment that no longer existed. Alerts about the same post are merged into one row
-- with a count, so the count goes down by one and the row only goes when it reaches 0.
-- Mention alerts go too: a deleted comment that has replies is kept as "[deleted]", so
-- its mention alerts weren't removed with it. Saj, 2 December 2026.
-- ============================================================================

create or replace function public._take_back_comment_alert(_c public.comments)
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  _recipient uuid;
  _type      text;
  _target    uuid;
  _alert     uuid;
  _count     integer;
begin
  if _c.parent_comment_id is null then
    select p.user_id into _recipient from public.posts p where p.id = _c.post_id;
    _type := 'comment';
    _target := null;
  else
    select r.user_id into _recipient from public.comments r where r.id = _c.parent_comment_id;
    _type := 'reply';
    _target := _c.parent_comment_id;
  end if;

  -- No alert was sent for these, so there's none to take back (and taking one would
  -- take someone else's).
  if _recipient is null or _recipient = _c.user_id or exists (
    select 1 from public.blocks b
    where (b.blocker_id = _recipient and b.blocked_id = _c.user_id)
       or (b.blocker_id = _c.user_id and b.blocked_id = _recipient)
  ) then
    _recipient := null;
  end if;

  if _recipient is not null then
    -- The row this comment was counted in is the first one about this post made or
    -- updated since the comment.
    select n.id, n.count into _alert, _count
      from public.notifications n
     where n.user_id = _recipient and n.type = _type
       and n.post_id = _c.post_id
       and n.comment_id is not distinct from _target
       and n.created_at >= _c.created_at
     order by n.created_at
     limit 1;
    if _alert is not null then
      if coalesce(_count, 1) <= 1 then
        delete from public.notifications where id = _alert;
      else
        update public.notifications set count = count - 1 where id = _alert;
      end if;
    end if;
  end if;

  delete from public.notifications where type = 'mention' and comment_id = _c.id;
end;
$fn$;

revoke all on function public._take_back_comment_alert(public.comments) from public, anon, authenticated;

create or replace function public.delete_comment(_comment_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  _uid          uuid := auth.uid();
  _c            public.comments;
  _has_replies  boolean;
  _award        integer;
  _tombstoned   boolean := false;
begin
  select * into _c from public.comments where id = _comment_id;
  if _c.id is null then
    raise exception 'delete_comment: not found';
  end if;
  if _c.user_id <> _uid then
    raise exception 'delete_comment: not your comment';
  end if;
  if _c.deleted_at is not null then
    return true; -- already a tombstone; idempotent
  end if;

  -- Reverse the original award (comment / comment_reply) if one was made.
  select delta into _award
  from public.points_ledger
  where user_id = _uid
    and ref_type = 'comment'
    and ref_id = _comment_id
    and reason in ('comment', 'comment_reply')
  order by created_at desc
  limit 1;
  if _award is not null and _award <> 0 then
    perform public._award_to(_uid, -_award, 'comment_undo', 'comment', _comment_id);
  end if;

  -- Take back the alert this comment sent (Saj, 2 December 2026).
  perform public._take_back_comment_alert(_c);

  _has_replies := exists (select 1 from public.comments r where r.parent_comment_id = _comment_id);

  if _c.parent_comment_id is null and _has_replies then
    -- Tombstone: keep the row so replies survive; scrub the content.
    update public.comments
      set deleted_at = now(), body = '[deleted]'
      where id = _comment_id;
    _tombstoned := true;
  else
    delete from public.comments where id = _comment_id;
  end if;

  return _tombstoned;
end;
$fn$;

revoke all on function public.delete_comment(uuid) from public, anon, authenticated;
grant execute on function public.delete_comment(uuid) to authenticated;
