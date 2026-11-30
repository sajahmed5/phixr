-- Longer videos: sent straight to storage, prepared in the background, and posted by the
-- server when they're ready, so the app can be closed meanwhile.
--
-- One row per video. `id` is made on the phone and becomes the post's id, so nothing can
-- be posted twice. The phone only ever starts a job and says what to post; everything else
-- (preparing it, the safety check, posting it) happens here.

create table public.video_jobs (
  id uuid primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'uploading'
    check (status in ('uploading', 'processing', 'ready', 'rejected', 'failed')),
  -- How much of the video is kept, decided when it starts.
  max_seconds integer not null,
  -- Filled in when it's ready: media_url, thumbnail_url, moderation_status, suggestions…
  result jsonb,
  -- What to post when it's ready (the same shape as a draft, without its media).
  publish jsonb check (publish is null or (jsonb_typeof(publish) = 'object' and pg_column_size(publish) < 32768)),
  -- `handled` covers published and "saved to drafts instead".
  handled boolean not null default false,
  attempts integer not null default 0,
  dispatched_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index video_jobs_user on public.video_jobs (user_id, created_at desc);
create index video_jobs_open on public.video_jobs (status) where status in ('uploading', 'processing');

alter table public.video_jobs enable row level security;
revoke all on public.video_jobs from anon, authenticated;
grant select on public.video_jobs to authenticated;
grant all on public.video_jobs to service_role;
create policy video_jobs_own on public.video_jobs for select to authenticated
  using (user_id = (select auth.uid()));
create trigger set_updated_at before update on public.video_jobs
  for each row execute function public.tg_set_updated_at();

-- Room for three minutes at the size the phone sends (the project-wide limit is set in the
-- dashboard).
update storage.buckets set file_size_limit = 200 * 1048576 where id in ('media', 'media-staging');

insert into public.platform_settings (key, value, description) values
  ('video_long_seconds', '180', 'Longest video an established adult account can post, in seconds.'),
  ('video_long_min_days', '7', 'How many days old an account must be to post videos over 60 seconds.')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- How long a video someone may post: three minutes for adults whose account is a week
-- old, otherwise one.
-- ---------------------------------------------------------------------------
create function public._video_max_seconds(_uid uuid)
returns integer language sql stable security definer set search_path to '' as $$
  select case
    when p.age_band = 'adult'
     and p.created_at <= now() - make_interval(days => public.setting_numeric('video_long_min_days', 7)::integer)
    then greatest(public.setting_numeric('video_long_seconds', 180)::integer, 60)
    else 60 end
  from public.profiles p where p.id = _uid;
$$;
revoke all on function public._video_max_seconds(uuid) from public, anon, authenticated;
grant execute on function public._video_max_seconds(uuid) to service_role;

create function public.my_video_limit()
returns integer language sql stable security definer set search_path to '' as $$
  select coalesce(public._video_max_seconds(auth.uid()), 60);
$$;
revoke all on function public.my_video_limit() from public, anon;
grant execute on function public.my_video_limit() to authenticated;

-- ---------------------------------------------------------------------------
-- How long each video is, from the pipeline (never from the phone).
-- ---------------------------------------------------------------------------
alter table public.posts add column duration_seconds numeric;
alter table public.pipeline_verdicts add column duration_seconds numeric;

create or replace function public.apply_pipeline_verdict()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  _status text;
  _seconds numeric;
begin
  select moderation_status, duration_seconds into _status, _seconds
    from public.pipeline_verdicts
    where media_key = new.media_url and owner_id = new.user_id;
  new.duration_seconds := _seconds;
  if _status is not null then
    new.moderation_status := _status;
    delete from public.pipeline_verdicts where media_key = new.media_url;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Notifications: your video is live / being checked / couldn't be posted.
-- ---------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type = any (array[
  'new_follower', 'follow_request', 'follow_accepted', 'comment', 'reply', 'comment_reaction',
  'reach_milestone', 'moderation', 'message', 'mention', 'like', 'report_update',
  'partnership_request', 'partnership_update', 'schedule_update', 'collab_invite',
  'collab_update', 'team_invite', 'new_login', 'creator_digest', 'video_update']));

-- ---------------------------------------------------------------------------
-- Post a finished video. Everything or nothing; if it can't be posted it's kept in Drafts.
-- ---------------------------------------------------------------------------
create function public._publish_video_job(_id uuid)
returns void language plpgsql security definer set search_path to '' as $$
declare
  j public.video_jobs;
  p jsonb;
  _t jsonb;
  _name text;
  _tag_id uuid;
  _gid text;
  _brand public.profiles;
  _handle text;
  _status text;
  _alone boolean := false;
  _why text;
begin
  select * into j from public.video_jobs where id = _id for update;
  if not found or j.handled or j.publish is null or j.status <> 'ready' then return; end if;
  p := j.publish;

  -- Already there (the phone posted it itself).
  if exists (select 1 from public.posts where id = j.id) then
    update public.video_jobs set handled = true where id = j.id;
    return;
  end if;

  begin
    insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, alt_text,
                              visibility, location_cell, location_label, venue_id, overlays)
    values (j.id, j.user_id, j.result->>'media_url', j.result->>'thumbnail_url', 'video',
            nullif(btrim(p->>'caption'), ''),
            nullif(btrim(p->>'alt_text'), ''),
            case when p->>'visibility' in ('private', 'groups') then p->>'visibility' else 'public' end,
            case when (p->>'attach_location')::boolean then p->>'location_cell' end,
            case when (p->>'attach_location')::boolean then nullif(btrim(p->>'location_label'), '') end,
            case when (p->>'attach_location')::boolean then (
              select v.id from public.venues v
              where (p#>>'{place,provider}' = 'phixr' and v.provider = 'phixr'
                     and v.id::text = p#>>'{place,provider_place_id}'
                     and exists (select 1 from public.business_venues bv where bv.venue_id = v.id and bv.verified))
                 or (p#>>'{place,provider}' <> 'phixr'
                     and v.provider = p#>>'{place,provider}'
                     and v.provider_place_id = p#>>'{place,provider_place_id}')
              limit 1) end,
            coalesce(p->'overlays', '[]'::jsonb))
    returning moderation_status into _status;

    if p->>'visibility' = 'groups' then
      for _gid in select jsonb_array_elements_text(coalesce(p->'group_ids', '[]'::jsonb)) loop
        insert into public.post_audience_groups (post_id, group_id)
        select j.id, g.id from public.audience_groups g
        where g.id::text = _gid and g.owner_id = j.user_id
        on conflict do nothing;
      end loop;
      -- With none left, only its owner can see it. They're told, and can choose again.
      _alone := not exists (select 1 from public.post_audience_groups where post_id = j.id);
    end if;

    for _t in select * from jsonb_array_elements(coalesce(p->'tags', '[]'::jsonb)) limit 30 loop
      _name := left(lower(btrim(_t->>'name')), 50);
      continue when coalesce(_name, '') = '';
      insert into public.tags (name) values (_name)
      on conflict (name) do update set name = excluded.name
      returning id into _tag_id;
      insert into public.post_tags (post_id, tag_id, source)
      values (j.id, _tag_id,
              case when _t->>'source' in ('user', 'vision', 'geo') then _t->>'source' else 'user' end)
      on conflict do nothing;
    end loop;

    -- A paid post never goes out unlabelled.
    _handle := lower(ltrim(btrim(coalesce(p->>'partner_brand', '')), '@'));
    if _handle <> '' then
      perform public._require_business(j.user_id, 'Paid partnerships');
      select * into _brand from public.profiles where lower(handle) = _handle;
      if not found or _brand.account_type <> 'business' or _brand.id = j.user_id or public.is_minor(j.user_id) then
        raise exception 'The paid-partnership brand isn’t a business on Phixr. Check its handle.';
      end if;
      insert into public.post_partnerships (post_id, creator_id, brand_id)
      values (j.id, j.user_id, _brand.id);
      insert into public.notifications (user_id, type, actor_id, post_id, payload)
      select _brand.id, 'partnership_request', j.user_id, j.id,
             jsonb_build_object('actor_handle', pr.handle, 'actor_name', pr.display_name)
      from public.profiles pr where pr.id = j.user_id;
    end if;

    update public.video_jobs set handled = true where id = j.id;
    insert into public.notifications (user_id, type, post_id, payload)
    values (j.user_id, 'video_update', j.id,
            jsonb_build_object('outcome', case when _alone then 'no_groups'
                                               when _status = 'approved' then 'published' else 'held' end));
  exception when others then
    _why := sqlerrm;
    insert into public.post_drafts (user_id, kind, payload, media_status, status, failure_reason)
    values (j.user_id, 'post',
            p || jsonb_build_object('media', jsonb_build_array(jsonb_build_object(
              'media_url', j.result->>'media_url', 'thumbnail_url', j.result->>'thumbnail_url',
              'media_type', 'video', 'moderation_status', j.result->>'moderation_status'))),
            j.result->>'moderation_status', 'draft', _why);
    update public.video_jobs set handled = true where id = j.id;
    insert into public.notifications (user_id, type, payload)
    values (j.user_id, 'video_update', jsonb_build_object('outcome', 'draft', 'reason', _why));
  end;
end;
$$;
revoke all on function public._publish_video_job(uuid) from public, anon, authenticated;
grant execute on function public._publish_video_job(uuid) to service_role;

-- The phone: "post this one when it's ready". Safe to send twice.
create function public.publish_video_job(_id uuid, _payload jsonb)
returns text language plpgsql security definer set search_path to '' as $$
declare
  j public.video_jobs;
begin
  select * into j from public.video_jobs where id = _id and user_id = auth.uid() for update;
  if not found then raise exception 'not authorised'; end if;
  if j.status in ('rejected', 'failed') or j.handled then return j.status; end if;
  if jsonb_typeof(_payload) <> 'object' then raise exception 'invalid'; end if;
  if public.moderate_text(coalesce(_payload->>'caption', '') || ' ' || coalesce(_payload->>'alt_text', '')) = 'removed' then
    raise exception 'That caption breaks our guidelines, so this can''t be posted. See the Community Guidelines for what''s allowed.';
  end if;
  update public.video_jobs set publish = _payload - 'media' where id = _id;
  if j.status = 'ready' then perform public._publish_video_job(_id); end if;
  return j.status;
end;
$$;
revoke all on function public.publish_video_job(uuid, jsonb) from public, anon;
grant execute on function public.publish_video_job(uuid, jsonb) to authenticated;

-- The phone: "don't post it after all". What's already posted stays posted.
create function public.cancel_video_job(_id uuid)
returns void language sql security definer set search_path to '' as $$
  update public.video_jobs set publish = null where id = _id and user_id = auth.uid() and not handled;
$$;
revoke all on function public.cancel_video_job(uuid) from public, anon;
grant execute on function public.cancel_video_job(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- The video-jobs function (service role only).
-- ---------------------------------------------------------------------------
create function public.start_video_job(_id uuid, _uid uuid)
returns public.video_jobs language plpgsql security definer set search_path to '' as $$
declare j public.video_jobs;
begin
  insert into public.video_jobs (id, user_id, max_seconds)
  values (_id, _uid, coalesce(public._video_max_seconds(_uid), 60))
  on conflict (id) do nothing;
  select * into j from public.video_jobs where id = _id for update;
  if j.user_id <> _uid then raise exception 'not authorised'; end if;
  -- It didn't work out before: from the top.
  if j.status = 'failed' then
    update public.video_jobs
       set status = 'uploading', attempts = 0, handled = false,
           max_seconds = coalesce(public._video_max_seconds(_uid), 60)
     where id = _id returning * into j;
  end if;
  return j;
end;
$$;

-- Claim it for preparing: null if it's not waiting to be (so it's only ever started once).
create function public.begin_video_job(_id uuid)
returns public.video_jobs language plpgsql security definer set search_path to '' as $$
declare j public.video_jobs;
begin
  update public.video_jobs v
     set status = 'processing', attempts = v.attempts + 1, dispatched_at = now()
   where v.id = _id
     and (v.status = 'uploading'
          or (v.status = 'processing' and v.dispatched_at < now() - interval '40 minutes'))
     and v.attempts < 3
     and exists (select 1 from storage.objects o
                 where o.bucket_id = 'media-staging' and o.name = v.user_id::text || '/' || v.id::text || '.orig')
  returning * into j;
  if j.id is null then return null; end if;
  return j;
end;
$$;

create function public.finish_video_job(_id uuid, _status text, _result jsonb)
returns boolean language plpgsql security definer set search_path to '' as $$
declare j public.video_jobs;
begin
  update public.video_jobs set status = _status, result = _result
   where id = _id and status = 'processing' returning * into j;
  if j.id is null then return false; end if;
  if _status = 'ready' then
    perform public._publish_video_job(_id);
  elsif j.publish is not null and not j.handled then
    update public.video_jobs set handled = true where id = _id;
    insert into public.notifications (user_id, type, payload)
    values (j.user_id, 'video_update', jsonb_build_object('outcome', _status));
  end if;
  return true;
end;
$$;

-- Jobs the function should look at: uploaded but not started (the app was closed), or
-- started and never heard of again.
create function public.due_video_jobs()
returns setof uuid language sql stable security definer set search_path to '' as $$
  select j.id from public.video_jobs j
  where (j.status = 'uploading' and j.attempts < 3
         and exists (select 1 from storage.objects o
                     where o.bucket_id = 'media-staging' and o.name = j.user_id::text || '/' || j.id::text || '.orig'
                       and o.created_at < now() - interval '20 seconds'))
     or (j.status = 'processing' and j.dispatched_at < now() - interval '40 minutes')
     or (j.status = 'uploading' and j.created_at < now() - interval '3 days')
  order by j.created_at limit 20;
$$;

-- Given up on: three tries, or never finished uploading.
create function public.expire_video_jobs()
returns table (id uuid, user_id uuid) language plpgsql security definer set search_path to '' as $$
declare j public.video_jobs;
begin
  for j in
    select * from public.video_jobs v
    where (v.attempts >= 3 and (v.status = 'uploading' or v.dispatched_at < now() - interval '40 minutes')
           and v.status in ('uploading', 'processing'))
       or (v.status = 'uploading' and v.created_at < now() - interval '3 days')
    for update skip locked
  loop
    update public.video_jobs v set status = 'failed', handled = true where v.id = j.id;
    if j.publish is not null then
      insert into public.notifications (user_id, type, payload)
      values (j.user_id, 'video_update', jsonb_build_object('outcome', 'failed'));
    end if;
    id := j.id; user_id := j.user_id;
    return next;
  end loop;
end;
$$;

create function public.dispatch_video_jobs()
returns void language plpgsql security definer set search_path to '' as $$
declare _base text; _anon text; _secret text;
begin
  if not exists (select 1 from public.due_video_jobs()) then return; end if;
  select value into _base   from private.config where key = 'edge_base_url';
  select value into _anon   from private.config where key = 'anon_key';
  select value into _secret from private.config where key = 'push_webhook_secret';
  if _base is null then return; end if;
  perform net.http_post(
    url     := _base || '/functions/v1/video-jobs',
    body    := jsonb_build_object('action', 'sweep'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', coalesce(_anon, ''),
      'x-webhook-secret', coalesce(_secret, '')),
    timeout_milliseconds := 60000
  );
end;
$$;

revoke all on function public.start_video_job(uuid, uuid), public.begin_video_job(uuid),
  public.finish_video_job(uuid, text, jsonb), public.due_video_jobs(), public.expire_video_jobs(),
  public.dispatch_video_jobs() from public, anon, authenticated;
grant execute on function public.start_video_job(uuid, uuid), public.begin_video_job(uuid),
  public.finish_video_job(uuid, text, jsonb), public.due_video_jobs(), public.expire_video_jobs(),
  public.dispatch_video_jobs() to service_role;

select cron.schedule('video-jobs', '* * * * *', 'select public.dispatch_video_jobs()');
select cron.schedule('video-jobs-tidy', '20 4 * * *',
  $$delete from public.video_jobs where created_at < now() - interval '30 days' and status not in ('uploading', 'processing')$$);
