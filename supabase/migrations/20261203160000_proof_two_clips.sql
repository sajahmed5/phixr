-- Proof videos in two clips, and a live video before a business application can be sent.
-- Saj's decisions from the batch 2 iPhone tests (3 December 2026).
--
-- 1. Two clips, back to back. The numbers are said to the selfie camera (clip 1), then the
--    camera flips to show the business or the place (clip 2). Phones end a recording when
--    the camera flips, so it can't be one video. Clip 2 is tied to clip 1: it can only
--    start within seconds of clip 1 ending, only once, and only for a business video (a
--    person's tick video stays one selfie clip). The app lists the pair as one video;
--    removing clip 1 removes clip 2 too. Staff see both, together.
--
-- 2. A business application can only be sent with a live video. Documents still help, but
--    the video is the one thing a made-up business can't easily fake. A video from an
--    earlier decision (already set to be deleted) doesn't count: each new request needs
--    its own.

alter table public.proof_files add column part_of uuid references public.proof_files (id) on delete cascade;
create unique index proof_files_one_part_two on public.proof_files (part_of) where part_of is not null;

create function public.continue_proof(_first uuid, _lat double precision default null, _lon double precision default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid  uuid := auth.uid();
  _f    public.proof_files;
  _id   uuid := gen_random_uuid();
  _path text;
  _key  text;
begin
  perform pg_advisory_xact_lock(hashtext('proof:' || _uid::text));
  select * into _f from public.proof_files where id = _first and user_id = _uid for update;
  if _f.id is null or _f.kind <> 'video' or _f.part_of is not null or _f.status <> 'pending'
     or _f.subject = 'person' or exists (select 1 from public.proof_files p where p.part_of = _first) then
    raise exception 'proof: not open';
  end if;
  -- Straight on from clip 1: it has been recorded, and only seconds ago.
  if _f.recorded_at is null or _f.recorded_at < now() - interval '30 seconds' then
    raise exception 'proof: took too long';
  end if;
  if not public._proof_open(_uid, _f.subject, _f.subject_id) then
    raise exception 'proof: not open';
  end if;
  -- Encrypted like clip 1, with its own key.
  _key := case when _f.key_enc is not null then encode(extensions.gen_random_bytes(32), 'hex') end;
  _path := _uid::text || '/' || _id::text || '.mp4';
  insert into public.proof_files (id, user_id, subject, subject_id, kind, path, part_of, key_enc, start_m)
  values (_id, _uid, _f.subject, _f.subject_id, 'video', _path, _first, public._enc(_key),
          public._proof_distance(_f.subject, _f.subject_id, _lat, _lon));
  return jsonb_build_object('id', _id, 'path', _path, 'numbers', null, 'key', _key);
end;
$$;
revoke all on function public.continue_proof(uuid, double precision, double precision) from public, anon, authenticated;
grant execute on function public.continue_proof(uuid, double precision, double precision) to authenticated, service_role;

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

-- The pair counts as one file towards the limit of six.
select pg_temp._patch(
  'public.begin_proof(text, uuid, text, text, double precision, double precision, boolean)'::regprocedure,
  $f$and f.status = 'ready' and f.delete_after is null) >= 6 then$f$,
  $f$and f.status = 'ready' and f.delete_after is null and f.part_of is null) >= 6 then$f$);

-- The app lists the pair as one video.
select pg_temp._patch('public.get_my_proofs(text, uuid)'::regprocedure,
  $f$where f.user_id = auth.uid() and f.subject = _subject and f.status = 'ready'$f$,
  $f$where f.user_id = auth.uid() and f.subject = _subject and f.status = 'ready' and f.part_of is null$f$);

-- Removing clip 1 removes clip 2 with it.
select pg_temp._patch('public.remove_proof(uuid)'::regprocedure,
  $f$where f.id = _id and f.user_id = auth.uid()$f$,
  $f$where (f.id = _id or f.part_of = _id) and f.user_id = auth.uid()$f$);

-- No live video, no sending.
select pg_temp._patch('public.submit_business_application()'::regprocedure,
  $f$  if cardinality(_a.works) = 0 then$f$,
  $f$  if not exists (select 1 from public.proof_files f
                 where f.subject = 'company' and f.subject_id = _a.id and f.user_id = _uid
                   and f.kind = 'video' and f.status = 'ready' and f.part_of is null and f.delete_after is null) then
    raise exception 'business_application: missing video';
  end if;
  if cardinality(_a.works) = 0 then$f$);

-- A place's walkthrough counts once the clip with the numbers has arrived (clip 2 alone
-- isn't enough).
select pg_temp._patch('public._has_walkthrough_video(uuid, text, uuid)'::regprocedure,
  $f$and f.kind = 'video' and f.status = 'ready'$f$,
  $f$and f.kind = 'video' and f.status = 'ready' and f.part_of is null$f$);

drop function pg_temp._patch(regprocedure, text, text);
