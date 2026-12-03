-- Rollback for 20261203160000_proof_two_clips.
-- Back to one-clip proof videos, and business applications that can be sent without a
-- video. Second clips already sent are kept, as videos of their own.

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

select pg_temp._patch('public._has_walkthrough_video(uuid, text, uuid)'::regprocedure,
  $f$ and f.part_of is null$f$, '');
select pg_temp._patch('public.submit_business_application()'::regprocedure,
  $f$  if not exists (select 1 from public.proof_files f
                 where f.subject = 'company' and f.subject_id = _a.id and f.user_id = _uid
                   and f.kind = 'video' and f.status = 'ready' and f.part_of is null and f.delete_after is null) then
    raise exception 'business_application: missing video';
  end if;
$f$, '');
select pg_temp._patch('public.remove_proof(uuid)'::regprocedure,
  $f$where (f.id = _id or f.part_of = _id) and f.user_id = auth.uid()$f$,
  $f$where f.id = _id and f.user_id = auth.uid()$f$);
select pg_temp._patch('public.get_my_proofs(text, uuid)'::regprocedure,
  $f$ and f.part_of is null$f$, '');
select pg_temp._patch(
  'public.begin_proof(text, uuid, text, text, double precision, double precision, boolean)'::regprocedure,
  $f$ and f.part_of is null) >= 6 then$f$, $f$) >= 6 then$f$);

drop function pg_temp._patch(regprocedure, text, text);

drop function if exists public.continue_proof(uuid, double precision, double precision);
alter table public.proof_files drop column if exists part_of;
