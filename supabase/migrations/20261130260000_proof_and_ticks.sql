-- ============================================================================
-- 20261130260000_proof_and_ticks
--
-- The rest of docs/business-verification-plan.md:
--   1. Proof: photos of documents, and videos recorded in the app with numbers the
--      server gives at that moment. Private. Deleted 30 days after the decision
--      (90 if disputed, 90 if nobody ever decides).
--   2. People asking for a tick: well-known, 18+, by hand.
--   3. Name changes on ticked accounts go to moderators; 3 days to answer.
--   4. Joining an added place to the Google or Apple listing it turned out to have.
--   5. The CQC number, as a supporting check for care companies.
--   6. All of it in the data export.
-- Everything is reached through functions; nobody reads the tables directly.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. People's tick requests (before proof, which refers to them)
-- ---------------------------------------------------------------------------
create table public.tick_requests (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null unique references public.profiles(id) on delete cascade,
  status          text not null default 'draft'
                  check (status in ('draft', 'submitted', 'more_info', 'approved', 'rejected', 'withdrawn')),
  known_as        text not null default '' check (char_length(known_as) <= 80),
  why             text not null default '' check (char_length(why) <= 500),
  links           text[] not null default '{}' check (cardinality(links) <= 5),
  decision_reason text check (char_length(decision_reason) <= 1000),
  internal_note   text check (char_length(internal_note) <= 2000),
  submitted_at    timestamptz,
  decided_at      timestamptz,
  decided_by      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index tick_requests_status_idx on public.tick_requests (status, submitted_at);

-- ---------------------------------------------------------------------------
-- 2. Proof files
-- ---------------------------------------------------------------------------
create table public.proof_files (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  subject      text not null check (subject in ('company', 'claim', 'place', 'person')),
  -- The application, the venue, the added place, or the tick request.
  subject_id   uuid not null,
  kind         text not null check (kind in ('document', 'video')),
  doc_type     text check (char_length(doc_type) <= 60),
  path         text not null unique,
  -- What the person had to say out loud. Made when recording starts.
  numbers      text,
  status       text not null default 'pending' check (status in ('pending', 'ready', 'removed', 'deleted')),
  -- How far from the place the phone said it was. Supports a video; never proves it.
  -- The position itself is not kept.
  start_m      integer,
  end_m        integer,
  recorded_at  timestamptz,
  disputed     boolean not null default false,
  delete_after timestamptz,
  created_at   timestamptz not null default now()
);
create index proof_files_subject_idx on public.proof_files (subject, subject_id);
create index proof_files_user_idx on public.proof_files (user_id, created_at);
create index proof_files_delete_idx on public.proof_files (delete_after) where status <> 'deleted';

alter table public.tick_requests enable row level security;
alter table public.proof_files enable row level security;
revoke all on public.tick_requests, public.proof_files from anon, authenticated;
grant select, insert, update, delete on public.tick_requests, public.proof_files to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('proof', 'proof', false, 104857600, array['image/jpeg', 'video/mp4', 'video/quicktime'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Upload only to a file the server just handed out. Nobody can read, change or
-- delete one through the API: staff use short-lived links made by the portal.
create function public.can_upload_proof(_name text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists (select 1 from public.proof_files f
    where f.path = _name and f.user_id = auth.uid() and f.status = 'pending'
      and f.created_at > now() - interval '1 hour');
$$;
revoke all on function public.can_upload_proof(text) from public, anon;
grant execute on function public.can_upload_proof(text) to authenticated;
create policy proof_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'proof' and public.can_upload_proof(name));

-- Is this the caller's, and still open to proof?
create function public._proof_open(_uid uuid, _subject text, _subject_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select case _subject
    when 'company' then exists (select 1 from public.business_applications a
      where a.id = _subject_id and a.business_id = _uid and a.status in ('draft', 'submitted', 'more_info'))
    when 'claim' then exists (select 1 from public.business_venues v
      where v.venue_id = _subject_id and v.business_id = _uid and not v.verified and v.review_status <> 'rejected')
    when 'place' then exists (select 1 from public.business_places p
      where p.id = _subject_id and p.business_id = _uid and p.status in ('waiting', 'more_info'))
    when 'person' then exists (select 1 from public.tick_requests t
      where t.id = _subject_id and t.user_id = _uid and t.status in ('draft', 'submitted', 'more_info'))
    else false end;
$$;
revoke all on function public._proof_open(uuid, text, uuid) from public, anon, authenticated;

-- Company and person have one subject each, so the app needn't know its id.
create function public._proof_subject_id(_uid uuid, _subject text, _subject_id uuid)
returns uuid
language sql
stable
security definer
set search_path to ''
as $$
  select case _subject
    when 'company' then (select a.id from public.business_applications a where a.business_id = _uid)
    when 'person' then (select t.id from public.tick_requests t where t.user_id = _uid)
    else _subject_id end;
$$;
revoke all on function public._proof_subject_id(uuid, text, uuid) from public, anon, authenticated;

create function public._proof_distance(_subject text, _subject_id uuid, _lat double precision, _lon double precision)
returns integer
language sql
stable
security definer
set search_path to ''
as $$
  select case when _lat between -90 and 90 and _lon between -180 and 180 then (
    select round(extensions.st_distance(
      extensions.st_setsrid(extensions.st_makepoint(p.lon, p.lat), 4326)::extensions.geography,
      extensions.st_setsrid(extensions.st_makepoint(_lon, _lat), 4326)::extensions.geography))::integer
    from (
      select v.lat, v.lon from public.venues v where _subject = 'claim' and v.id = _subject_id
      union all
      select b.lat, b.lon from public.business_places b where _subject = 'place' and b.id = _subject_id) p
    where p.lat is not null and p.lon is not null limit 1) end;
$$;
revoke all on function public._proof_distance(text, uuid, double precision, double precision) from public, anon, authenticated;

create function public.begin_proof(
  _subject text, _subject_id uuid, _kind text, _doc_type text default null,
  _lat double precision default null, _lon double precision default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _sid uuid;
  _id  uuid := gen_random_uuid();
  _nums text;
  _b   bytea;
  _path text;
begin
  if not exists (select 1 from public.profiles p where p.id = _uid and p.account_status = 'active' and p.age_band = 'adult') then
    raise exception 'proof: not available on this account';
  end if;
  if coalesce(_kind, '') not in ('document', 'video') or coalesce(_subject, '') not in ('company', 'claim', 'place', 'person') then
    raise exception 'proof: bad kind';
  end if;
  _sid := public._proof_subject_id(_uid, _subject, _subject_id);
  -- One at a time per person, so the limits can't be slipped past.
  perform pg_advisory_xact_lock(hashtext('proof:' || _uid::text));
  if _sid is null or not public._proof_open(_uid, _subject, _sid) then
    raise exception 'proof: not open';
  end if;
  if (select count(*) from public.proof_files f where f.user_id = _uid and f.subject = _subject and f.subject_id = _sid
      and f.status = 'ready' and f.delete_after is null) >= 6 then
    raise exception 'proof: too many files';
  end if;
  if (select count(*) from public.proof_files f where f.user_id = _uid and f.created_at > now() - interval '24 hours') >= 30 then
    raise exception 'proof: too many tries';
  end if;
  if _kind = 'video' then
    _b := extensions.gen_random_bytes(5);
    select string_agg((10 + get_byte(_b, i) % 90)::text, ' ' order by i) into _nums from generate_series(0, 4) i;
  end if;
  _path := _uid::text || '/' || _id::text || case _kind when 'video' then '.mp4' else '.jpg' end;
  insert into public.proof_files (id, user_id, subject, subject_id, kind, doc_type, path, numbers, start_m)
  values (_id, _uid, _subject, _sid, _kind, nullif(btrim(coalesce(_doc_type, '')), ''), _path, _nums,
          case when _kind = 'video' then public._proof_distance(_subject, _sid, _lat, _lon) end);
  return jsonb_build_object('id', _id, 'path', _path, 'numbers', _nums);
end;
$$;

-- Straight after recording stops. Minutes after the numbers appeared, so a video
-- can't be made elsewhere and matched to them later.
create function public.recorded_proof(_id uuid, _lat double precision default null, _lon double precision default null)
returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  update public.proof_files f set recorded_at = now(),
    end_m = public._proof_distance(f.subject, f.subject_id, _lat, _lon)
  where f.id = _id and f.user_id = auth.uid() and f.kind = 'video' and f.status = 'pending'
    and f.recorded_at is null and f.created_at > now() - interval '4 minutes';
  if not found then raise exception 'proof: took too long'; end if;
end;
$$;

create function public.finish_proof(_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare _f public.proof_files;
begin
  select * into _f from public.proof_files where id = _id and user_id = auth.uid() and status = 'pending' for update;
  if _f.id is null then raise exception 'proof: not open'; end if;
  if _f.kind = 'video' and _f.recorded_at is null then raise exception 'proof: took too long'; end if;
  if not public._proof_open(_f.user_id, _f.subject, _f.subject_id) then raise exception 'proof: not open'; end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'proof' and o.name = _f.path) then
    raise exception 'proof: not uploaded';
  end if;
  update public.proof_files set status = 'ready' where id = _id;
end;
$$;

create function public.remove_proof(_id uuid)
returns void
language sql
security definer
set search_path to ''
as $$
  update public.proof_files f set status = 'removed', delete_after = now()
  where f.id = _id and f.user_id = auth.uid() and f.status in ('pending', 'ready') and not f.disputed
    and public._proof_open(f.user_id, f.subject, f.subject_id);
$$;

create function public.get_my_proofs(_subject text, _subject_id uuid default null)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'kind', f.kind, 'doc_type', f.doc_type,
    'created_at', f.created_at) order by f.created_at), '[]'::jsonb)
  from public.proof_files f
  where f.user_id = auth.uid() and f.subject = _subject and f.status = 'ready'
    and f.subject_id = public._proof_subject_id(auth.uid(), _subject, _subject_id);
$$;

-- Decided (or given up): 30 days, unless it's already sooner or disputed.
create function public._schedule_proof_deletion(_subject text, _subject_id uuid, _user uuid, _wait interval)
returns void
language sql
security definer
set search_path to ''
as $$
  update public.proof_files set delete_after = now() + _wait
  where subject = _subject and subject_id = _subject_id and user_id = _user
    and status in ('pending', 'ready') and not disputed
    and (delete_after is null or delete_after > now() + _wait);
$$;
revoke all on function public._schedule_proof_deletion(text, uuid, uuid, interval) from public, anon, authenticated;

create function public.tg_proof_company()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.status in ('approved', 'rejected', 'withdrawn') and new.status is distinct from old.status then
    perform public._schedule_proof_deletion('company', new.id, new.business_id, interval '30 days');
  end if;
  return null;
end; $$;
create trigger business_applications_proof after update of status on public.business_applications
  for each row execute function public.tg_proof_company();

create function public.tg_proof_claim()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if tg_op = 'DELETE' then
    perform public._schedule_proof_deletion('claim', old.venue_id, old.business_id, interval '30 days');
  elsif (new.verified and not old.verified) or (new.review_status = 'rejected' and old.review_status <> 'rejected') then
    perform public._schedule_proof_deletion('claim', new.venue_id, new.business_id, interval '30 days');
  end if;
  return null;
end; $$;
create trigger business_venues_proof after update or delete on public.business_venues
  for each row execute function public.tg_proof_claim();

create function public.tg_proof_place()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if tg_op = 'DELETE' then
    perform public._schedule_proof_deletion('place', old.id, old.business_id, interval '30 days');
  elsif new.status in ('approved', 'rejected') and new.status is distinct from old.status then
    perform public._schedule_proof_deletion('place', new.id, new.business_id, interval '30 days');
  end if;
  return null;
end; $$;
create trigger business_places_proof after update or delete on public.business_places
  for each row execute function public.tg_proof_place();

create function public.tg_proof_person()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.status in ('approved', 'rejected', 'withdrawn') and new.status is distinct from old.status then
    perform public._schedule_proof_deletion('person', new.id, new.user_id, interval '30 days');
  end if;
  return null;
end; $$;
create trigger tick_requests_proof after update of status on public.tick_requests
  for each row execute function public.tg_proof_person();

-- Staff: keep one for 90 days because the decision is disputed.
create function public.dispute_proof(_id uuid, _admin uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare _u uuid;
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then raise exception 'decide: not staff'; end if;
  update public.proof_files set disputed = true,
    delete_after = greatest(coalesce(delete_after, now()), now() + interval '90 days')
  where id = _id and status = 'ready' returning user_id into _u;
  if _u is null then raise exception 'decide: not found'; end if;
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id)
  values (_admin, 'proof_disputed', 'proof', _id, _u);
end;
$$;

-- For the cleaner (service role): what's due, then what's gone.
create function public.proof_due(_limit integer default 200)
returns table (id uuid, path text)
language sql
stable
security definer
set search_path to ''
as $$
  select f.id, f.path from public.proof_files f
  where f.status <> 'deleted' and (
    f.delete_after <= now()
    or (f.status = 'pending' and f.created_at < now() - interval '1 day')
    or (f.delete_after is null and f.created_at < now() - interval '90 days'))
  order by f.created_at limit least(greatest(_limit, 1), 500);
$$;
create function public.proof_deleted(_ids uuid[])
returns void
language sql
security definer
set search_path to ''
as $$
  update public.proof_files set status = 'deleted', numbers = null, start_m = null, end_m = null where id = any(_ids);
$$;

create or replace function public.dispatch_story_reaper()
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare _base text; _anon text; _secret text;
begin
  if not exists (select 1 from public.stories where expires_at <= now())
     and not exists (select 1 from public.proof_due(1)) then return; end if;
  select value into _base   from private.config where key = 'edge_base_url';
  select value into _anon   from private.config where key = 'anon_key';
  select value into _secret from private.config where key = 'push_webhook_secret';
  if _base is null then return; end if;
  perform net.http_post(
    url     := _base || '/functions/v1/story-reaper',
    body    := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', coalesce(_anon, ''),
      'Authorization', 'Bearer ' || coalesce(_anon, ''),
      'x-webhook-secret', coalesce(_secret, ''))
  );
end;
$$;

revoke all on function public.begin_proof(text, uuid, text, text, double precision, double precision),
  public.recorded_proof(uuid, double precision, double precision), public.finish_proof(uuid),
  public.remove_proof(uuid), public.get_my_proofs(text, uuid) from public, anon;
grant execute on function public.begin_proof(text, uuid, text, text, double precision, double precision),
  public.recorded_proof(uuid, double precision, double precision), public.finish_proof(uuid),
  public.remove_proof(uuid), public.get_my_proofs(text, uuid) to authenticated, service_role;
revoke all on function public.dispute_proof(uuid, uuid), public.proof_due(integer), public.proof_deleted(uuid[])
  from public, anon, authenticated;
grant execute on function public.dispute_proof(uuid, uuid), public.proof_due(integer), public.proof_deleted(uuid[])
  to service_role;

-- ---------------------------------------------------------------------------
-- 3. People's tick requests
-- ---------------------------------------------------------------------------
create function public.get_my_tick_request()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select jsonb_build_object('status', t.status, 'known_as', t.known_as, 'why', t.why, 'links', to_jsonb(t.links),
    'decision_reason', t.decision_reason, 'submitted_at', t.submitted_at)
  from public.tick_requests t where t.user_id = auth.uid();
$$;

create function public.save_tick_request(_fields jsonb)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _t   public.tick_requests;
  _links text[];
begin
  if not exists (select 1 from public.profiles p
                 where p.id = _uid and p.account_status = 'active' and p.age_band = 'adult') then
    raise exception 'tick: 18 and over';
  end if;
  insert into public.tick_requests (user_id) values (_uid) on conflict (user_id) do nothing;
  select * into _t from public.tick_requests where user_id = _uid for update;
  if _t.status in ('submitted', 'approved') then raise exception 'tick: can''t be changed'; end if;
  if jsonb_typeof(_fields -> 'links') = 'array' then
    select coalesce(array_agg(btrim(v)), '{}') into _links
    from jsonb_array_elements_text(_fields -> 'links') v where btrim(v) <> '';
    if exists (select 1 from unnest(_links) l where char_length(l) > 200 or l !~* '^https?://[^\s/@]+\.[^\s]+$') then
      raise exception 'tick: bad link';
    end if;
  end if;
  update public.tick_requests set
    known_as = coalesce(btrim(_fields ->> 'known_as'), known_as),
    why      = coalesce(btrim(_fields ->> 'why'), why),
    links    = coalesce(_links, links),
    status   = case when status in ('rejected', 'withdrawn') then 'draft' else status end,
    updated_at = now()
  where id = _t.id;
  return public.get_my_tick_request();
end;
$$;

create function public.submit_tick_request()
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _t   public.tick_requests;
begin
  if not exists (select 1 from public.profiles p
                 where p.id = _uid and p.account_status = 'active' and p.age_band = 'adult') then
    raise exception 'tick: 18 and over';
  end if;
  select * into _t from public.tick_requests where user_id = _uid for update;
  if _t.id is null or _t.status not in ('draft', 'more_info') then raise exception 'tick: nothing to submit'; end if;
  if _t.known_as = '' then raise exception 'tick: missing known_as'; end if;
  if _t.why = '' then raise exception 'tick: missing why'; end if;
  if cardinality(_t.links) = 0 then raise exception 'tick: missing links'; end if;
  if not exists (select 1 from public.proof_files f where f.subject = 'person' and f.subject_id = _t.id
                 and f.kind = 'video' and f.status = 'ready' and f.delete_after is null) then
    raise exception 'tick: missing video';
  end if;
  update public.tick_requests set status = 'submitted', submitted_at = now(), decided_at = null, decided_by = null,
    updated_at = now() where id = _t.id;
  return public.get_my_tick_request();
end;
$$;

create function public._notify_account(_user uuid, _about text, _decision text, _message text)
returns void
language sql
security definer
set search_path to ''
as $$
  insert into public.notifications (user_id, type, payload)
  values (_user, 'moderation', jsonb_build_object('kind', 'account_review', 'about', _about, 'decision', _decision, 'message', _message));
$$;
revoke all on function public._notify_account(uuid, text, text, text) from public, anon, authenticated;

create function public.decide_tick_request(
  _id uuid, _admin uuid, _decision text, _reason text default null, _internal text default null)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  _t public.tick_requests;
  _r text := nullif(btrim(coalesce(_reason, '')), '');
  _n text := nullif(btrim(coalesce(_internal, '')), '');
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then raise exception 'decide: not staff'; end if;
  select * into _t from public.tick_requests where id = _id for update;
  if _t.id is null then raise exception 'decide: not found'; end if;
  if _t.user_id = _admin then raise exception 'decide: your own request'; end if;
  if not (case _decision when 'withdrawn' then _t.status = 'approved'
          when 'approved' then _t.status = 'submitted' when 'more_info' then _t.status = 'submitted'
          when 'rejected' then _t.status = 'submitted' else false end) then
    raise exception 'decide: can''t set % from %', _decision, _t.status;
  end if;
  if _decision = 'approved' and _n is null then raise exception 'decide: say how we know it''s them'; end if;
  if _decision <> 'approved' and _r is null then raise exception 'decide: give a reason'; end if;
  if _decision = 'approved' and not exists (select 1 from public.profiles p
      where p.id = _t.user_id and p.account_status = 'active' and p.age_band = 'adult') then
    raise exception 'decide: not an active adult account';
  end if;
  update public.tick_requests set status = _decision, decision_reason = _r, internal_note = coalesce(_n, internal_note),
    decided_at = now(), decided_by = _admin, updated_at = now() where id = _id;
  if _decision in ('approved', 'withdrawn') then
    update public.profiles set verified = (_decision = 'approved') where id = _t.user_id;
  end if;
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id, reason, metadata)
  values (_admin, 'tick_request_' || _decision, 'tick_request', _id, _t.user_id, coalesce(_r, _n),
          jsonb_build_object('known_as', _t.known_as));
  perform public._notify_account(_t.user_id, 'tick', _decision, case _decision
    when 'approved'  then 'You’re verified on Phixr. Your orange tick now shows next to your name.'
    when 'more_info' then 'We need a bit more to verify you: ' || _r
    when 'rejected'  then 'We couldn’t verify you: ' || _r
    else 'Your tick was removed: ' || _r end);
end;
$$;

-- Verified by hand, or unverified, outside a request: keep the request in step.
create function public.tg_profile_unverified()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if old.verified and not new.verified then
    update public.tick_requests set status = 'withdrawn', decided_at = now(), updated_at = now()
    where user_id = new.id and status = 'approved';
  end if;
  return null;
end; $$;
create trigger profiles_unverified after update of verified on public.profiles
  for each row execute function public.tg_profile_unverified();

-- ---------------------------------------------------------------------------
-- 4. Name changes on ticked accounts
-- ---------------------------------------------------------------------------
create table public.name_reviews (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  field       text not null check (field in ('name', 'handle')),
  old_value   text not null,
  new_value   text not null,
  status      text not null default 'open' check (status in ('open', 'asked', 'answered', 'ok', 'removed')),
  message     text check (char_length(message) <= 1000),
  respond_by  timestamptz,
  response    text check (char_length(response) <= 1000),
  created_at  timestamptz not null default now(),
  decided_at  timestamptz,
  decided_by  uuid
);
create index name_reviews_status_idx on public.name_reviews (status, created_at);
create unique index name_reviews_one_live on public.name_reviews (user_id, field) where status in ('open', 'asked', 'answered');
alter table public.name_reviews enable row level security;
revoke all on public.name_reviews from anon, authenticated;
grant select, insert, update, delete on public.name_reviews to service_role;

create function public._note_name_change(_user uuid, _field text, _old text, _new text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  -- Changed again while waiting: one review, from the name that was approved.
  -- Changed back: nothing left to review.
  delete from public.name_reviews where user_id = _user and field = _field
    and status in ('open', 'asked', 'answered') and old_value = _new;
  if found then return; end if;
  update public.name_reviews set new_value = _new where user_id = _user and field = _field
    and status in ('open', 'asked', 'answered');
  if found then return; end if;
  insert into public.name_reviews (user_id, field, old_value, new_value) values (_user, _field, _old, _new);
end;
$$;
revoke all on function public._note_name_change(uuid, text, text, text) from public, anon, authenticated;

create function public.tg_profile_name_review()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if (new.display_name is distinct from old.display_name or new.handle is distinct from old.handle)
     and public.account_tick(new.id) is not null then
    if new.display_name is distinct from old.display_name then
      perform public._note_name_change(new.id, 'name', coalesce(old.display_name, ''), coalesce(new.display_name, ''));
    end if;
    if new.handle is distinct from old.handle then
      perform public._note_name_change(new.id, 'handle', old.handle, new.handle);
    end if;
  end if;
  return null;
end; $$;
create trigger profiles_name_review after update of display_name, handle on public.profiles
  for each row execute function public.tg_profile_name_review();

create function public.ask_name_review(_id uuid, _admin uuid, _message text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare _n public.name_reviews; _m text := nullif(btrim(coalesce(_message, '')), '');
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then raise exception 'decide: not staff'; end if;
  if _m is null then raise exception 'decide: say what’s wrong'; end if;
  select * into _n from public.name_reviews where id = _id for update;
  if _n.id is null or _n.status <> 'open' then raise exception 'decide: already asked or decided'; end if;
  if _n.user_id = _admin then raise exception 'decide: your own name'; end if;
  update public.name_reviews set status = 'asked', message = _m, respond_by = now() + interval '3 days' where id = _id;
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id, reason, metadata)
  values (_admin, 'name_review_asked', 'name_review', _id, _n.user_id, _m, jsonb_build_object('old', _n.old_value, 'new', _n.new_value));
  perform public._notify_account(_n.user_id, 'name', 'asked',
    'Please explain your new name within 3 days, or your tick may be removed: ' || _m);
end;
$$;

-- 'ok' any time. 'remove' only once they've answered or the 3 days are up.
-- 'impersonation' at once.
create function public.decide_name_review(_id uuid, _admin uuid, _decision text, _reason text default null)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  _n public.name_reviews;
  _r text := nullif(btrim(coalesce(_reason, '')), '');
  _tick text;
  _app uuid;
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then raise exception 'decide: not staff'; end if;
  select * into _n from public.name_reviews where id = _id for update;
  if _n.id is null or _n.status not in ('open', 'asked', 'answered') then raise exception 'decide: already decided'; end if;
  if _n.user_id = _admin then raise exception 'decide: your own name'; end if;
  if _decision not in ('ok', 'remove', 'impersonation') then raise exception 'decide: unknown decision'; end if;
  if _decision <> 'ok' and _r is null then raise exception 'decide: give a reason'; end if;
  if _decision = 'remove' and _n.status = 'open' then raise exception 'decide: ask them about it first'; end if;
  if _decision = 'remove' and not (_n.status = 'answered' or (_n.status = 'asked' and _n.respond_by <= now())) then
    raise exception 'decide: they have until % to answer', to_char(_n.respond_by at time zone 'Europe/London', 'FMDD Mon HH24:MI');
  end if;
  update public.name_reviews set status = case _decision when 'ok' then 'ok' else 'removed' end,
    decided_at = now(), decided_by = _admin where id = _id;
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id, reason, metadata)
  values (_admin, 'name_review_' || _decision, 'name_review', _id, _n.user_id, _r, jsonb_build_object('old', _n.old_value, 'new', _n.new_value));
  if _decision = 'ok' then
    if _n.status in ('asked', 'answered') then
      perform public._notify_account(_n.user_id, 'name', 'ok', 'Your new name is fine. Your tick stays.');
    end if;
    return;
  end if;
  _tick := public.account_tick(_n.user_id);
  if _tick = 'company' then
    select a.id into _app from public.business_applications a where a.business_id = _n.user_id;
    perform public.decide_business_application(_app, _admin, 'withdrawn', _r);
  end if;
  -- A person, or a person who also has a business account.
  if exists (select 1 from public.profiles p where p.id = _n.user_id and p.verified) then
    update public.profiles set verified = false where id = _n.user_id;
    perform public._notify_account(_n.user_id, 'name', 'removed', 'Your tick was removed because of your new name: ' || _r);
  end if;
end;
$$;

create function public.get_my_name_review()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select jsonb_build_object('id', n.id, 'field', n.field, 'old_value', n.old_value, 'new_value', n.new_value,
    'status', n.status, 'message', n.message, 'respond_by', n.respond_by, 'response', n.response)
  from public.name_reviews n
  where n.user_id = auth.uid() and n.status in ('asked', 'answered')
  order by n.respond_by limit 1;
$$;

create function public.respond_name_review(_id uuid, _text text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  if char_length(btrim(coalesce(_text, ''))) not between 1 and 1000 then raise exception 'name: write an answer'; end if;
  update public.name_reviews set response = btrim(_text), status = 'answered'
  where id = _id and user_id = auth.uid() and status = 'asked';
  if not found then raise exception 'name: already answered'; end if;
end;
$$;

revoke all on function public.get_my_tick_request(), public.save_tick_request(jsonb), public.submit_tick_request(),
  public.get_my_name_review(), public.respond_name_review(uuid, text) from public, anon;
grant execute on function public.get_my_tick_request(), public.save_tick_request(jsonb), public.submit_tick_request(),
  public.get_my_name_review(), public.respond_name_review(uuid, text) to authenticated, service_role;
revoke all on function public.decide_tick_request(uuid, uuid, text, text, text), public.ask_name_review(uuid, uuid, text),
  public.decide_name_review(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.decide_tick_request(uuid, uuid, text, text, text), public.ask_name_review(uuid, uuid, text),
  public.decide_name_review(uuid, uuid, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Joining an added place to its listing
-- ---------------------------------------------------------------------------
drop function public.similar_places(uuid);
create function public.similar_places(_id uuid)
returns table (id uuid, source text, name text, address text, distance_m double precision, owner_handle text)
language sql
stable
security definer
set search_path to ''
as $$
  with me as (
    select bp.*, extensions.st_setsrid(extensions.st_makepoint(bp.lon, bp.lat), 4326)::extensions.geography as g,
           lower(regexp_replace(bp.name, '[^[:alnum:]]', '', 'g')) as norm
    from public.business_places bp where bp.id = _id
  ),
  cands as (
    select v.id, v.provider as source, v.name, v.address, v.lat, v.lon,
           (select p.handle from public.business_venues bv join public.profiles p on p.id = bv.business_id
            where bv.venue_id = v.id and bv.verified limit 1) as owner_handle
    from public.venues v, me
    where v.lat between me.lat - 0.02 and me.lat + 0.02 and v.lon between me.lon - 0.035 and me.lon + 0.035
      and v.id is distinct from me.venue_id
    union all
    select o.id, 'added', o.name, o.address, o.lat, o.lon, p.handle
    from public.business_places o join public.profiles p on p.id = o.business_id, me
    where o.id <> me.id and o.status in ('waiting', 'more_info')
      and o.lat between me.lat - 0.02 and me.lat + 0.02 and o.lon between me.lon - 0.035 and me.lon + 0.035
  ),
  d as (
    select c.*, extensions.st_distance(
        extensions.st_setsrid(extensions.st_makepoint(c.lon, c.lat), 4326)::extensions.geography, me.g) as dist,
      lower(regexp_replace(c.name, '[^[:alnum:]]', '', 'g')) as norm, me.norm as my_norm
    from cands c, me
  )
  select d.id, d.source, d.name, d.address, d.dist, d.owner_handle from d
  where d.dist <= 100 or (d.norm <> '' and (d.norm like '%' || d.my_norm || '%' or d.my_norm like '%' || d.norm || '%'))
  order by d.dist limit 15;
$$;

-- The added place becomes the listed one: its photos and its approval move across.
create function public.join_listed_place(_place uuid, _venue uuid, _admin uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  _p public.business_places;
  _to public.venues;
  _from uuid;
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then raise exception 'decide: not staff'; end if;
  select * into _p from public.business_places where id = _place and status = 'approved' for update;
  if _p.id is null or _p.venue_id is null then raise exception 'decide: not an approved added place'; end if;
  if _p.business_id = _admin then raise exception 'decide: your own place'; end if;
  _from := _p.venue_id;
  select * into _to from public.venues where id = _venue and provider <> 'phixr' for update;
  if _to.id is null then raise exception 'decide: pick a Google or Apple listing'; end if;
  if extensions.st_distance(
       extensions.st_setsrid(extensions.st_makepoint(_p.lon, _p.lat), 4326)::extensions.geography,
       extensions.st_setsrid(extensions.st_makepoint(_to.lon, _to.lat), 4326)::extensions.geography) > 500 then
    raise exception 'decide: that listing is too far away';
  end if;
  if exists (select 1 from public.business_venues o where o.venue_id = _venue and o.verified and o.business_id <> _p.business_id) then
    raise exception 'decide: another business already has that listing';
  end if;
  insert into public.business_venues (business_id, venue_id, verified, verification_method, verified_at, verified_by, review_status)
  values (_p.business_id, _venue, true, 'manual', now(), _admin, 'approved')
  on conflict (business_id, venue_id) do update set verified = true, verification_method = 'manual',
    verified_at = now(), verified_by = _admin, review_status = 'approved', review_reason = null;
  update public.posts set venue_id = _venue, location_fine = null where venue_id = _from;
  delete from public.business_places where id = _place;
  delete from public.business_venues where business_id = _p.business_id and venue_id = _from;
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id, metadata)
  values (_admin, 'business_place_joined', 'business_place', _place, _p.business_id,
          jsonb_build_object('name', _p.name, 'listing', _to.name, 'venue', _venue));
end;
$$;
revoke all on function public.similar_places(uuid), public.join_listed_place(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.similar_places(uuid), public.join_listed_place(uuid, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 6. CQC number
-- ---------------------------------------------------------------------------
alter table public.business_applications
  add column cqc_id text not null default '' check (cqc_id = '' or cqc_id ~ '^[0-9]-[0-9A-Z]{6,14}$');

create or replace function public.business_application_json(_a public.business_applications)
returns jsonb
language sql
stable
set search_path to ''
as $$
  select jsonb_build_object(
    'status', _a.status, 'trading_name', _a.trading_name, 'registered_name', _a.registered_name,
    'business_type', _a.business_type, 'website', _a.website, 'company_number', _a.company_number,
    'cqc_id', _a.cqc_id,
    'works', to_jsonb(_a.works), 'areas', to_jsonb(_a.areas), 'decision_reason', _a.decision_reason,
    'submitted_at', _a.submitted_at, 'decided_at', _a.decided_at);
$$;

-- Same as 20261130220000, plus cqc_id.
create or replace function public.save_business_application(_fields jsonb)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid  uuid := auth.uid();
  _a    public.business_applications;
  _areas text[];
  _works text[];
begin
  if not exists (select 1 from public.profiles p
                 where p.id = _uid and p.account_type = 'business' and p.account_status = 'active') then
    raise exception 'business_application: not a business account';
  end if;

  insert into public.business_applications (business_id) values (_uid) on conflict (business_id) do nothing;
  select * into _a from public.business_applications where business_id = _uid for update;
  if _a.status in ('submitted', 'approved') then
    raise exception 'business_application: can''t be changed while %', _a.status;
  end if;

  if jsonb_typeof(_fields -> 'areas') = 'array' then
    select coalesce(array_agg(x order by o), '{}') into _areas from (
      select distinct on (lower(btrim(v))) btrim(v) as x, ord as o
      from jsonb_array_elements_text(_fields -> 'areas') with ordinality e(v, ord)
      where btrim(v) <> '' order by lower(btrim(v)), ord) d;
    if exists (select 1 from unnest(_areas) u where char_length(u) > 60) then
      raise exception 'business_application: area too long';
    end if;
  end if;
  if jsonb_typeof(_fields -> 'works') = 'array' then
    select coalesce(array_agg(distinct v), '{}') into _works from jsonb_array_elements_text(_fields -> 'works') v;
  end if;

  update public.business_applications set
    trading_name    = coalesce(btrim(_fields ->> 'trading_name'), trading_name),
    registered_name = coalesce(btrim(_fields ->> 'registered_name'), registered_name),
    business_type   = coalesce(btrim(_fields ->> 'business_type'), business_type),
    website         = coalesce(btrim(_fields ->> 'website'), website),
    company_number  = coalesce(upper(regexp_replace(_fields ->> 'company_number', '\s', '', 'g')), company_number),
    cqc_id          = coalesce(upper(regexp_replace(_fields ->> 'cqc_id', '\s', '', 'g')), cqc_id),
    works           = coalesce(_works, works),
    areas           = coalesce(_areas, areas),
    status          = case when status in ('rejected', 'withdrawn') then 'draft' else status end,
    updated_at      = now()
  where id = _a.id
  returning * into _a;
  return public.business_application_json(_a);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Data export: the person's own side of all of it (no staff notes)
-- ---------------------------------------------------------------------------
create or replace function public.export_my_data()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select jsonb_build_object(
    'profile', (select to_jsonb(p) from public.profiles p where p.id = auth.uid()),
    'posts', (select coalesce(jsonb_agg(to_jsonb(po)), '[]') from public.posts po where po.user_id = auth.uid()),
    'comments', (select coalesce(jsonb_agg(to_jsonb(c)), '[]') from public.comments c where c.user_id = auth.uid()),
    'following', (select coalesce(jsonb_agg(jsonb_build_object('followee', f.followee_id, 'status', f.status)), '[]') from public.follows f where f.follower_id = auth.uid()),
    'followers', (select coalesce(jsonb_agg(jsonb_build_object('follower', f.follower_id, 'status', f.status)), '[]') from public.follows f where f.followee_id = auth.uid()),
    'points_ledger', (select coalesce(jsonb_agg(to_jsonb(pl)), '[]') from public.points_ledger pl where pl.user_id = auth.uid()),
    'blocks', (select coalesce(jsonb_agg(b.blocked_id), '[]') from public.blocks b where b.blocker_id = auth.uid()),
    'mutes', (select coalesce(jsonb_agg(m.muted_id), '[]') from public.mutes m where m.muter_id = auth.uid()),
    'business_application', public.get_my_business_application(),
    'business_messages', public.get_my_business_application_messages(),
    'business_places', public.get_my_business_places(),
    'tick_request', public.get_my_tick_request(),
    'name_changes', (select coalesce(jsonb_agg(jsonb_build_object('field', n.field, 'old', n.old_value, 'new', n.new_value,
      'status', n.status, 'message', n.message, 'response', n.response, 'at', n.created_at)), '[]')
      from public.name_reviews n where n.user_id = auth.uid()),
    'proof', (select coalesce(jsonb_agg(jsonb_build_object('for', f.subject, 'kind', f.kind, 'document', f.doc_type,
      'status', f.status, 'added', f.created_at, 'deleted_after', f.delete_after)), '[]')
      from public.proof_files f where f.user_id = auth.uid()),
    'exported_at', now()
  );
$$;
