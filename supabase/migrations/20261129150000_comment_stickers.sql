-- ============================================================================
-- 20261129150000_comment_stickers
--
-- Stickers and GIFs in comments (Saj, 2026-11-29, reports #104/#105). A sticker
-- or GIF comment is stored in comments.body as one tagged code:
--   ::sticker:phixr:<id>::            a Phixr sticker
--   ::gif:<aspect>:<giphy url>::      a GIPHY GIF (width / height)
-- add_comment now refuses malformed codes (GIF urls must be GIPHY-hosted), and
-- scores them as short comments for points. Notifications never include the
-- comment text, so nothing else changes. Same signature, so grants are kept.
-- Everything else is unchanged from the live definition.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.add_comment(_post_id uuid, _body text, _parent_id uuid DEFAULT NULL::uuid)
 RETURNS comments
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  _uid    uuid := auth.uid();
  _clean  text := btrim(_body);
  _vis    text;
  _owner  uuid;
  _row    public.comments;
  _short_len integer := public.setting_numeric('points_reply_short_len', 20)::integer;
  _long_len  integer := public.setting_numeric('points_reply_long_len', 120)::integer;
  _short_f   numeric := public.setting_numeric('points_reply_short_factor', 0.25);
  _long_f    numeric := public.setting_numeric('points_reply_long_factor', 2);
  _decay     numeric := public.setting_numeric('points_repeat_decay', 0.5);
  _dup_days  integer := public.setting_numeric('points_duplicate_window_days', 7)::integer;
  _factor    numeric := 1;
  _repeats   integer;
  -- Sticker / GIF comments are stored as a tagged code (see lib/comment-media.ts).
  _is_media  boolean := false;
begin
  if _uid is null then
    raise exception 'add_comment: not authenticated';
  end if;
  if char_length(_clean) = 0 then
    raise exception 'add_comment: comment is empty';
  end if;
  if char_length(_clean) > 1000 then
    raise exception 'add_comment: comment is too long';
  end if;
  -- A sticker or GIF comment must be exactly one well-formed code: a known-shape
  -- Phixr sticker id, or a GIF hosted by GIPHY. Anything else that looks like a code
  -- is refused, so a comment can never point the app at another host.
  if _clean like '::sticker:%' or _clean like '::gif:%' then
    if not (
      _clean ~ '^::sticker:phixr:[a-z0-9-]{1,40}::$'
      or _clean ~ '^::gif:[0-9]{1,2}(\.[0-9]{1,6})?:https://(media[0-9]*|i)\.giphy\.com/[^[:space:]:]+::$'
    ) then
      raise exception 'add_comment: invalid sticker';
    end if;
    _is_media := true;
  end if;

  -- The post must be visible to this user (mirrors the posts SELECT policy).
  select p.visibility, p.user_id into _vis, _owner
  from public.posts p
  where p.id = _post_id
    and p.moderation_status <> 'removed'
    and not public.is_blocked_with(p.user_id)
    and (
      p.user_id = _uid
      or (p.visibility = 'public' and p.moderation_status = 'approved')
      or (p.visibility = 'private' and public.is_accepted_follower_of(p.user_id))
      or (p.visibility = 'groups' and public.is_accepted_follower_of(p.user_id)
          and public.viewer_in_post_groups(p.id))
    );
  if _vis is null then
    raise exception 'add_comment: post not available';
  end if;

  -- Part 12E: the post owner's comment limit (account-wide, for pile-ons).
  if _uid <> _owner then
    declare _limit text;
    begin
      select cl.comment_limit into _limit from public.profiles cl where cl.id = _owner;
      if _limit = 'followers' and not public.is_accepted_follower_of(_owner) then
        raise exception 'Comments are limited to followers right now.';
      elsif _limit = 'week_followers' and not exists (
        select 1 from public.follows f
        where f.follower_id = _uid and f.followee_id = _owner
          and f.status = 'accepted' and f.created_at < now() - interval '7 days'
      ) then
        raise exception 'Comments are limited to longer-term followers right now.';
      end if;
    end;
  end if;

  if _parent_id is not null then
    if not exists (
      select 1 from public.comments c
      where c.id = _parent_id and c.post_id = _post_id and c.parent_comment_id is null
    ) then
      raise exception 'add_comment: invalid parent comment';
    end if;
  end if;

  insert into public.comments (post_id, user_id, parent_comment_id, body)
  values (_post_id, _uid, _parent_id, _clean)
  returning * into _row;

  -- Part 12E: the owner's hidden words hold a matching comment (owner-only
  -- visible via the existing held mechanics; the writer still sees their own).
  if _uid <> _owner and (
       exists (select 1 from public.user_hidden_words w
               where w.user_id = _owner
                 and lower(_clean) like '%' || lower(w.phrase) || '%')
       or (coalesce((select pr.use_default_hidden_words from public.profiles pr
                     where pr.id = _owner), true)
           and exists (select 1 from public.hidden_words_default w
                       where lower(_clean) like '%' || lower(w.phrase) || '%'))
  ) then
    update public.comments set held = true where id = _row.id;
    _row.held := true;
  end if;

  -- Quality factor (Part 5A). Never blocks the comment itself.
  if char_length(_clean) < 2 or _vis = 'groups' then
    _factor := 0;
  else
    if exists (
      select 1 from public.comments c
      where c.user_id = _uid and c.id <> _row.id
        and c.created_at > now() - make_interval(days => _dup_days)
        and lower(btrim(c.body)) = lower(_clean)
    ) then
      _factor := 0;
    else
      -- A sticker / GIF counts as a short comment (never the long-comment bonus).
      if _is_media or char_length(_clean) <= _short_len then
        _factor := _short_f;
      elsif char_length(_clean) >= _long_len then
        _factor := _long_f;
      end if;
      select count(*) into _repeats
      from public.comments c
      join public.posts p2 on p2.id = c.post_id
      where c.user_id = _uid and c.id <> _row.id
        and p2.user_id = _owner
        and c.created_at >= date_trunc('day', now());
      _factor := _factor * power(_decay, least(_repeats, 20));
    end if;
  end if;

  if _factor > 0 then
    perform public.award_points(
      case when _parent_id is null then 'comment' else 'comment_reply' end,
      'comment',
      _row.id,
      _factor
    );
  end if;

  return _row;
end;
$function$;
