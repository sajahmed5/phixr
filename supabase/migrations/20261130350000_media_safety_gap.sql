-- ============================================================================
-- 20261130350000_media_safety_gap
--
-- Nothing anyone else can see without passing the safety check first.
--
-- The `media` bucket holds finished files. Only the pipeline and the video worker write to
-- it, with the service role, but signed-in accounts could too, and several places took any
-- file name they were given without asking whether it had been checked.
-- ============================================================================

-- Small edits to long functions: refuses if the text isn't there exactly once.
-- A pg_temp.patch from an earlier migration may survive when migrations run in
-- one session (the Supabase CLI does); drop it so this create cannot collide.
drop function if exists pg_temp.patch(regprocedure, text, text);
drop function if exists pg_temp.patch(regprocedure, text, text, integer);
create function pg_temp.patch(_fn regprocedure, _was text, _now text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn);
begin
  if (length(_def) - length(replace(_def, _was, ''))) / length(_was) <> 1 then
    raise exception 'patch %: text not found exactly once', _fn;
  end if;
  execute replace(_def, _was, _now);
end $$;

-- ---------------------------------------------------------------------------
-- 1. Only Phixr's servers write to the serving bucket. (Reading your own files stays, and so
--    does uploading to media-staging, where nothing is ever shown from.)
-- ---------------------------------------------------------------------------
drop policy if exists media_write_own on storage.objects;
drop policy if exists media_update_own on storage.objects;
drop policy if exists media_delete_own on storage.objects;

-- ---------------------------------------------------------------------------
-- 2. A small picture belongs to its photo or video: the pipeline always names it
--    `{owner}/{id}_thumb.*` beside `{owner}/{id}.*`. Only the photo or video has a verdict,
--    so any other name here would be a file nobody checked, or somebody else's.
-- ---------------------------------------------------------------------------
create function public._thumb_matches(_media text, _thumb text)
returns boolean language sql immutable set search_path to '' as $$
  select coalesce(_thumb = _media
    or (_media ~ '^[0-9a-f-]{36}/[^/]+\.[A-Za-z0-9]+$'
        and _thumb !~ '/.*/'
        and starts_with(_thumb, regexp_replace(_media, '\.[A-Za-z0-9]+$', '') || '_')), false);
$$;
-- The posts policies below run as the person posting.
revoke all on function public._thumb_matches(text, text) from public, anon;
grant execute on function public._thumb_matches(text, text) to authenticated, service_role;

-- Approved by the pipeline for this account.
create function public._media_approved(_key text, _owner uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.pipeline_verdicts v
                 where v.media_key = _key and v.owner_id = _owner and v.moderation_status = 'approved');
$$;
revoke all on function public._media_approved(text, uuid) from public, anon, authenticated;
grant execute on function public._media_approved(text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Posts: your own files only, and nobody else sees one until it's approved.
--    `pending` means no verdict (it never went through the pipeline); `flagged` is waiting
--    for review. Feeds, search and the map already showed only approved posts.
-- ---------------------------------------------------------------------------
alter policy posts_insert on public.posts with check (
  user_id = auth.uid()
  and split_part(media_url, '/', 1) = auth.uid()::text
  and public._thumb_matches(media_url, thumbnail_url)
);

alter policy post_media_insert on public.post_media with check (
  split_part(media_url, '/', 1) = auth.uid()::text
  and public._thumb_matches(media_url, thumbnail_url)
  and exists (select 1 from public.posts p where p.id = post_media.post_id and p.user_id = auth.uid())
);

alter policy posts_select on public.posts using (
  user_id = auth.uid()
  or (
    moderation_status = 'approved'
    and not public.is_blocked_with(user_id)
    and public.is_active_account(user_id)
    and (not sensitive or not public.viewer_is_minor())
    and (
      visibility in ('public', 'ad')
      or (visibility = 'private' and public.is_accepted_follower_of(user_id))
      or (visibility = 'groups' and public.is_accepted_follower_of(user_id) and public.viewer_in_post_groups(id))
    )
  )
);

-- Links signed by storage.
alter policy media_read on storage.objects using (
  bucket_id = 'media'
  and (
    (storage.foldername(name))[1] = auth.uid()::text
    or exists (
      select 1 from public.posts p
      where (p.media_url = objects.name or p.thumbnail_url = objects.name)
        and p.moderation_status = 'approved'
        and not public.is_blocked_with(p.user_id)
        and (p.visibility = 'public'
             or (p.visibility = 'private' and public.is_accepted_follower_of(p.user_id)))
    )
    or exists (
      select 1 from public.post_media pm join public.posts p on p.id = pm.post_id
      where (pm.media_url = objects.name or pm.thumbnail_url = objects.name)
        and p.moderation_status = 'approved'
        and not public.is_blocked_with(p.user_id)
        and (p.visibility = 'public'
             or (p.visibility = 'private' and public.is_accepted_follower_of(p.user_id)))
    )
  )
);

-- Links signed for Cloudflare, shared posts, comments and reactions: the same rule.
select pg_temp.patch('public.can_read_media(text)',
  'p.moderation_status <> ''removed''', 'p.moderation_status = ''approved''');
select pg_temp.patch('public.can_read_shared_media(text)',
  'p.moderation_status <> ''removed''', 'p.moderation_status = ''approved''');
select pg_temp.patch('public.can_view_post(uuid)',
  'p.moderation_status <> ''removed''', 'p.moderation_status = ''approved''');
select pg_temp.patch('public.add_comment(uuid, text, uuid)',
  'p.moderation_status <> ''removed''',
  'p.moderation_status <> ''removed'' and (p.user_id = _uid or p.moderation_status = ''approved'')');
select pg_temp.patch('public.toggle_reaction(uuid, text)',
  'p.moderation_status <> ''removed''',
  'p.moderation_status <> ''removed'' and (p.user_id = _uid or p.moderation_status = ''approved'')');

-- ---------------------------------------------------------------------------
-- 4. Drafts and scheduled posts: the photo's verdict was read, its small picture wasn't.
--    (A team member's files are in their own folder, so the folder isn't checked here: the
--    verdict already has to be theirs or the business's.)
-- ---------------------------------------------------------------------------
select pg_temp.patch('public.tg_post_drafts_verdict()',
  '_v := coalesce(_v, ''flagged'');',
  '_v := coalesce(_v, ''flagged'');
      if not public._thumb_matches(_m->>''media_url'', _m->>''thumbnail_url'') then _v := ''flagged''; end if;');

-- ---------------------------------------------------------------------------
-- 5. Stories: the app refuses anything not approved, but the server took any file name.
--    That included somebody else's file, which then opened for the account posting it and
--    was deleted with the story a day later.
-- ---------------------------------------------------------------------------
select pg_temp.patch('public.create_story(text, text, text, double precision, text, text, uuid[])',
  'if _audience not in (''default'', ''groups'') then raise exception ''bad_audience''; end if;',
  'if _audience not in (''default'', ''groups'') then raise exception ''bad_audience''; end if;
  if not public._thumb_matches(_media_url, _thumbnail_url) then raise exception ''bad_media''; end if;
  if not public._media_approved(_media_url, _me) then raise exception ''media_not_approved''; end if;');

-- A highlight's cover comes from a story in it, never from the phone.
revoke insert, update on public.story_highlights from authenticated;
grant insert (id, user_id, name, position), update (name, position) on public.story_highlights to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Message photos: the app refuses anything not approved, the server didn't.
-- ---------------------------------------------------------------------------
select pg_temp.patch('public.send_message(uuid, text, text, uuid, uuid, uuid)',
  'if _media_url is not null and split_part(_media_url, ''/'', 1) <> _me::text then raise exception ''bad_media''; end if;',
  'if _media_url is not null and split_part(_media_url, ''/'', 1) <> _me::text then raise exception ''bad_media''; end if;
  if _media_url is not null and not public._media_approved(_media_url, _me) then
    raise exception ''This photo hasn''''t passed our safety check.'';
  end if;');
