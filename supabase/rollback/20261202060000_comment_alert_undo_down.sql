-- Rollback for 20261202060000_comment_alert_undo.
-- Deleting a comment goes back to leaving its alert behind.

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

drop function if exists public._take_back_comment_alert(public.comments);
