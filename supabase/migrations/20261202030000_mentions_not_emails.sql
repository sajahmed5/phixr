-- ============================================================================
-- 20261202030000_mentions_not_emails
--
-- An @ only starts a mention at the start of a word. "name@gmail.com" in a comment
-- mentioned an account called "gmail", if one existed, and the app showed "@gmail" as a
-- link. The app follows the same rule (lib/mentions.ts). Saj, 2 December 2026.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.notify_mentions(_text text, _actor uuid, _post_id uuid, _comment_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare _h text; _uid uuid; _n integer := 0; _vis text; _author uuid;
begin
  if _text is null or _text = '' then return; end if;
  if _post_id is not null then
    select p.visibility, p.user_id into _vis, _author from public.posts p where p.id = _post_id;
  end if;
  for _h in
    select distinct lower(m[2])
    from regexp_matches(_text, '(^|[^a-zA-Z0-9_.+@-])@([a-zA-Z0-9_]{3,30})(?![a-zA-Z0-9_])', 'g') as m
  loop
    select p.id into _uid from public.profiles p
      where p.handle = _h and p.account_status = 'active';
    if _uid is not null then
      if _vis = 'private' and _uid <> _author and not exists (
        select 1 from public.follows f
        where f.follower_id = _uid and f.followee_id = _author and f.status = 'accepted'
      ) then
        continue;  -- they can't see the post; don't notify
      end if;
      perform public.enqueue_notification(_uid, 'mention', _actor, _post_id, _comment_id, '{}'::jsonb);
      _n := _n + 1;
      exit when _n >= 5;
    end if;
  end loop;
end $function$;

revoke all on function public.notify_mentions(text, uuid, uuid, uuid) from public, anon, authenticated;
