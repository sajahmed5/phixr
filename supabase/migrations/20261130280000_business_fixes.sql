-- ============================================================================
-- 20261130280000_business_fixes
--
-- Fixes from the review of 30 November 2026, before Saj's test evening.
-- ============================================================================

-- 1. Team members: the policy read its own table and failed with "infinite
--    recursion", so the Team screen never loaded.
alter policy team_members_select on public.team_members
  using (business_id = auth.uid() or member_id = auth.uid()
         or public.has_team_role(business_id, array['admin']));

-- 2. Which member of staff approved a place isn't public. The app reads only these.
revoke select on public.business_venues from authenticated;
grant select (business_id, venue_id, verified) on public.business_venues to authenticated;

-- 3. Approving must be about the name staff saw. The portal sends what it showed;
--    a change since then is refused. Nothing can be ticked under an unseen name.
create function public._shown_as(_user uuid)
returns text
language sql
stable
security definer
set search_path to ''
as $$ select coalesce(p.display_name, '') || ' @' || p.handle from public.profiles p where p.id = _user; $$;
revoke all on function public._shown_as(uuid) from public, anon, authenticated;
grant execute on function public._shown_as(uuid) to service_role;

drop function public.decide_business_application(uuid, uuid, text, text, text);
create function public.decide_business_application(
  _id uuid, _admin uuid, _decision text, _reason text default null, _internal text default null, _seen text default null)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  _a  public.business_applications;
  _r  text := nullif(btrim(coalesce(_reason, '')), '');
  _ok boolean;
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then
    raise exception 'decide: not staff';
  end if;
  select * into _a from public.business_applications where id = _id for update;
  if _a.id is null then raise exception 'decide: not found'; end if;
  if _a.business_id = _admin then raise exception 'decide: your own application'; end if;

  _ok := case _decision
    when 'approved'  then _a.status = 'submitted'
    when 'more_info' then _a.status = 'submitted'
    when 'rejected'  then _a.status = 'submitted'
    when 'withdrawn' then _a.status = 'approved'
    else false end;
  if not _ok then raise exception 'decide: can''t set % from %', _decision, _a.status; end if;
  if _decision <> 'approved' and _r is null then raise exception 'decide: give a reason'; end if;
  if _decision = 'approved' then
    -- Held until the decision is saved, so the name can't change underneath it.
    perform 1 from public.profiles p where p.id = _a.business_id
      and p.account_type = 'business' and p.account_status = 'active' for update;
    if not found then raise exception 'decide: not an active business account'; end if;
    if _seen is distinct from public._shown_as(_a.business_id) then
      raise exception 'decide: the account now shows as "%". Check it and decide again', public._shown_as(_a.business_id);
    end if;
  end if;

  update public.business_applications
     set status = _decision, decision_reason = _r, decided_at = now(), decided_by = _admin, updated_at = now(),
         internal_note = coalesce(nullif(btrim(coalesce(_internal, '')), ''), internal_note)
   where id = _id returning * into _a;
  insert into public.business_application_events (application_id, actor, kind, message, snapshot)
  values (_id, _admin, _decision, _r,
          public.business_application_json(_a) || jsonb_build_object('shown_as', public._shown_as(_a.business_id)));
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id, reason, metadata)
  values (_admin, 'business_application_' || _decision, 'business_application', _id, _a.business_id, _r,
          jsonb_build_object('trading_name', _a.trading_name, 'shown_as', public._shown_as(_a.business_id)));
  insert into public.notifications (user_id, type, payload)
  values (_a.business_id, 'moderation', jsonb_build_object('kind', 'business_application', 'decision', _decision,
    'message', case _decision
      when 'approved'  then 'Your company is approved on Phixr.'
      when 'more_info' then 'We need a bit more to approve your company: ' || _r
      when 'rejected'  then 'Your company wasn’t approved: ' || _r
      else 'Your company’s approval was removed: ' || _r end));
end;
$$;
revoke all on function public.decide_business_application(uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.decide_business_application(uuid, uuid, text, text, text, text) to service_role;

drop function public.decide_tick_request(uuid, uuid, text, text, text);
create function public.decide_tick_request(
  _id uuid, _admin uuid, _decision text, _reason text default null, _internal text default null, _seen text default null)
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
  -- People's ticks are for admins (Saj, 30 November 2026); moderators may ask or reject.
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then raise exception 'decide: not staff'; end if;
  if _decision in ('approved', 'withdrawn') and not exists (
      select 1 from public.admin_users u where u.user_id = _admin and u.role in ('admin', 'superadmin')) then
    raise exception 'decide: only admins give or remove people''s ticks';
  end if;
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
  if _decision = 'approved' then
    perform 1 from public.profiles p
      where p.id = _t.user_id and p.account_status = 'active' and p.age_band = 'adult' for update;
    if not found then raise exception 'decide: not an active adult account'; end if;
    if _seen is distinct from public._shown_as(_t.user_id) then
      raise exception 'decide: the account now shows as "%". Check it and decide again', public._shown_as(_t.user_id);
    end if;
  end if;
  update public.tick_requests set status = _decision, decision_reason = _r, internal_note = coalesce(_n, internal_note),
    decided_at = now(), decided_by = _admin, updated_at = now() where id = _id;
  if _decision in ('approved', 'withdrawn') then
    update public.profiles set verified = (_decision = 'approved') where id = _t.user_id;
  end if;
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id, reason, metadata)
  values (_admin, 'tick_request_' || _decision, 'tick_request', _id, _t.user_id, coalesce(_r, _n),
          jsonb_build_object('known_as', _t.known_as, 'shown_as', public._shown_as(_t.user_id)));
  perform public._notify_account(_t.user_id, 'tick', _decision, case _decision
    when 'approved'  then 'You’re verified on Phixr. Your orange tick now shows next to your name.'
    when 'more_info' then 'We need a bit more to verify you: ' || _r
    when 'rejected'  then 'We couldn’t verify you: ' || _r
    else 'Your tick was removed: ' || _r end);
end;
$$;
revoke all on function public.decide_tick_request(uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.decide_tick_request(uuid, uuid, text, text, text, text) to service_role;

-- 4. Name reviews.
--    Changed again after answering: they're asked again, about the new name.
create or replace function public._note_name_change(_user uuid, _field text, _old text, _new text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  -- Changed back: nothing left to review.
  delete from public.name_reviews where user_id = _user and field = _field
    and status in ('open', 'asked', 'answered') and old_value = _new;
  if found then return; end if;
  -- Changed again while waiting: one review, from the name that was approved. An answer
  -- was about the previous name, so it no longer counts.
  update public.name_reviews set new_value = _new,
    status = case when status = 'answered' then 'asked' else status end,
    respond_by = case when status = 'answered' then greatest(respond_by, now() + interval '3 days') else respond_by end,
    response = case when status = 'answered' then null else response end
  where user_id = _user and field = _field and status in ('open', 'asked', 'answered');
  if found then return; end if;
  insert into public.name_reviews (user_id, field, old_value, new_value) values (_user, _field, _old, _new);
end;
$$;

--    The one still to answer comes first, so a second question can be reached.
create or replace function public.get_my_name_review()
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
  order by (n.status = 'asked') desc, n.respond_by limit 1;
$$;

--    Deciding must be about the name staff saw. Impersonation takes the places too.
drop function public.decide_name_review(uuid, uuid, text, text);
create function public.decide_name_review(
  _id uuid, _admin uuid, _decision text, _reason text default null, _seen text default null)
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
  _v uuid;
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then raise exception 'decide: not staff'; end if;
  select * into _n from public.name_reviews where id = _id for update;
  if _n.id is null or _n.status not in ('open', 'asked', 'answered') then raise exception 'decide: already decided'; end if;
  if _n.user_id = _admin then raise exception 'decide: your own name'; end if;
  if _decision not in ('ok', 'remove', 'impersonation') then raise exception 'decide: unknown decision'; end if;
  if _decision <> 'ok' and _r is null then raise exception 'decide: give a reason'; end if;
  if _seen is distinct from _n.new_value then
    raise exception 'decide: it''s now "%". Check it and decide again', _n.new_value;
  end if;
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
    if _decision = 'impersonation' then
      for _v in select bv.venue_id from public.business_venues bv where bv.business_id = _n.user_id and bv.verified loop
        perform public.decide_business_claim(_n.user_id, _v, _admin, 'withdrawn', _r);
      end loop;
    end if;
  end if;
  if exists (select 1 from public.profiles p where p.id = _n.user_id and p.verified) then
    update public.profiles set verified = false where id = _n.user_id;
    perform public._notify_account(_n.user_id, 'name', 'removed', 'Your tick was removed because of your new name: ' || _r);
  end if;
  -- No tick left: nothing else to review.
  update public.name_reviews set status = 'removed', decided_at = now(), decided_by = _admin
  where user_id = _n.user_id and status in ('open', 'asked', 'answered') and public.account_tick(_n.user_id) is null;
end;
$$;
revoke all on function public.decide_name_review(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.decide_name_review(uuid, uuid, text, text, text) to service_role;

--    A handle being questioned can be changed back inside the 30 days.
create or replace function public.change_handle(_new text)
returns text
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid  uuid := auth.uid();
  _old  text;
  _last timestamptz;
begin
  if _uid is null then
    raise exception 'Not signed in.' using errcode = '28000';
  end if;

  _new := lower(btrim(coalesce(_new, '')));

  if _new !~ '^[a-z0-9_]{3,30}$' then
    raise exception 'Handles are 3–30 characters: lowercase letters, numbers, underscore.'
      using errcode = '22023';
  end if;

  -- Lock the row so two concurrent renames can't both pass the checks below.
  select p.handle, p.handle_changed_at into _old, _last
    from public.profiles p where p.id = _uid for update;

  if _old is null then
    raise exception 'No profile for this account.' using errcode = 'P0002';
  end if;
  if _new = _old then
    return _old;
  end if;

  if _last is not null and _last > now() - interval '30 days'
     and not exists (select 1 from public.name_reviews n
                     where n.user_id = _uid and n.field = 'handle' and n.old_value = _new
                       and n.status in ('open', 'asked', 'answered')) then
    raise exception 'You can change your handle again after %.',
      to_char(_last + interval '30 days', 'FMDD Mon YYYY') using errcode = 'P0001';
  end if;

  if exists (select 1 from public.profiles p where p.handle = _new) then
    raise exception 'That handle is taken.' using errcode = '23505';
  end if;

  -- Somebody else's released handle stays theirs, permanently.
  if exists (
    select 1 from public.handle_history h
    where h.handle = _new and h.user_id <> _uid
  ) then
    raise exception 'That handle is taken.' using errcode = '23505';
  end if;

  -- Reclaiming one of your own former handles: release the reservation.
  delete from public.handle_history h where h.handle = _new and h.user_id = _uid;

  insert into public.handle_history (user_id, handle) values (_uid, _old)
    on conflict (handle) do update
      set user_id = excluded.user_id, released_at = now();

  update public.profiles
     set handle = _new, handle_changed_at = now()
   where id = _uid;

  return _new;
end;
$$;

-- 5. Proof.
--    Old proof on its way out isn't current proof.
create or replace function public.get_my_proofs(_subject text, _subject_id uuid default null)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'kind', f.kind, 'doc_type', f.doc_type,
    'created_at', f.created_at) order by f.created_at), '[]'::jsonb)
  from public.proof_files f
  where f.user_id = auth.uid() and f.subject = _subject and f.status = 'ready' and f.delete_after is null
    and f.subject_id = public._proof_subject_id(auth.uid(), _subject, _subject_id);
$$;

--    A video can be uploaded only after it was recorded, and within 15 minutes.
create or replace function public.can_upload_proof(_name text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists (select 1 from public.proof_files f
    where f.path = _name and f.user_id = auth.uid() and f.status = 'pending'
      and case f.kind when 'video' then f.recorded_at > now() - interval '15 minutes'
                      else f.created_at > now() - interval '1 hour' end);
$$;

-- 6. An approved company can change what isn't about who it is.
create function public.update_approved_business(_fields jsonb)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _a public.business_applications;
  _works text[];
  _areas text[];
begin
  if not exists (select 1 from public.profiles p
                 where p.id = _uid and p.account_type = 'business' and p.account_status = 'active') then
    raise exception 'business_application: not a business account';
  end if;
  select * into _a from public.business_applications where business_id = _uid for update;
  if _a.id is null or _a.status <> 'approved' then raise exception 'business_application: nothing to change'; end if;
  if jsonb_typeof(_fields -> 'works') = 'array' then
    select coalesce(array_agg(distinct v), '{}') into _works from jsonb_array_elements_text(_fields -> 'works') v;
  end if;
  _works := coalesce(_works, _a.works);
  if cardinality(_works) = 0 then raise exception 'business_application: missing works'; end if;
  if jsonb_typeof(_fields -> 'areas') = 'array' then
    select coalesce(array_agg(x order by o), '{}') into _areas from (
      select distinct on (lower(btrim(v))) btrim(v) as x, ord as o
      from jsonb_array_elements_text(_fields -> 'areas') with ordinality e(v, ord)
      where btrim(v) <> '' order by lower(btrim(v)), ord) d;
  end if;
  _areas := coalesce(_areas, _a.areas);
  if exists (select 1 from unnest(_areas) u where char_length(u) > 60) then
    raise exception 'business_application: area too long';
  end if;
  if 'goes_to_customers' = any(_works) then
    if cardinality(_areas) = 0 then raise exception 'business_application: missing areas'; end if;
  else
    _areas := '{}';
  end if;
  update public.business_applications set works = _works, areas = _areas,
    website = coalesce(btrim(_fields ->> 'website'), website), updated_at = now()
  where id = _a.id returning * into _a;
  insert into public.business_application_events (application_id, actor, kind, snapshot)
  values (_a.id, _uid, 'edited', public.business_application_json(_a));
  return public.business_application_json(_a);
end;
$$;
revoke all on function public.update_approved_business(jsonb) from public, anon;
grant execute on function public.update_approved_business(jsonb) to authenticated, service_role;

-- 7. Claims: "send again" after being asked for more.
create or replace function public.claim_venue(_venue_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _was text;
  _verified boolean;
begin
  if not exists (select 1 from public.profiles pr
                 where pr.id = _uid and pr.account_type = 'business' and pr.account_status = 'active') then
    raise exception 'claim_venue: switch to a business account first';
  end if;
  if not exists (select 1 from public.venues v where v.id = _venue_id) then
    raise exception 'claim_venue: unknown venue';
  end if;
  -- One claim at a time per business, so two taps can't both pass the limit.
  perform pg_advisory_xact_lock(hashtext('claim_venue:' || _uid::text));
  select bv.review_status, bv.verified into _was, _verified from public.business_venues bv
  where bv.business_id = _uid and bv.venue_id = _venue_id;
  -- Asked for more: it already holds its slot, so just back in the queue.
  if found and _was = 'more_info' and not _verified then
    update public.business_venues set review_status = 'waiting', review_reason = null
    where business_id = _uid and venue_id = _venue_id;
    return;
  end if;
  -- Already claimed. Only a rejected one can be asked for again.
  if _was is not null and _was <> 'rejected' then
    return;
  end if;
  if exists (select 1 from public.business_venues bv
             where bv.venue_id = _venue_id and bv.verified and bv.business_id <> _uid) then
    raise exception 'claim_venue: this venue is owned by a verified business';
  end if;
  if public._pending_place_count(_uid) >= public.setting_numeric('max_pending_claims', 3) then
    raise exception 'claim_venue: too many pending claims';
  end if;
  insert into public.business_venues (business_id, venue_id)
  values (_uid, _venue_id)
  on conflict (business_id, venue_id)
  do update set review_status = 'waiting', review_reason = null, created_at = now();
end;
$$;

-- 8. Removing approval of an added place removes its exact spot, even when people
--    have posted there. The owner's own photos are untagged; others keep the name.
create or replace function public.decide_business_claim(
  _business uuid, _venue uuid, _admin uuid, _decision text, _reason text default null)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  _bv   public.business_venues;
  _name text;
  _prov text;
  _r    text := nullif(btrim(coalesce(_reason, '')), '');
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then raise exception 'decide: not staff'; end if;
  if _business = _admin then raise exception 'decide: your own place'; end if;
  select * into _bv from public.business_venues bv
  where bv.business_id = _business and bv.venue_id = _venue for update;
  if _bv.business_id is null then raise exception 'decide: not found'; end if;
  select v.name, v.provider into _name, _prov from public.venues v where v.id = _venue;
  if _decision not in ('approved', 'more_info', 'rejected', 'withdrawn')
     or (_decision = 'withdrawn') is distinct from _bv.verified then
    raise exception 'decide: can''t set % from %', _decision, case when _bv.verified then 'approved' else _bv.review_status end;
  end if;
  if _decision <> 'approved' and _r is null then raise exception 'decide: give a reason'; end if;

  if _decision = 'approved' then
    if not exists (select 1 from public.profiles p where p.id = _business
                   and p.account_type = 'business' and p.account_status = 'active') then
      raise exception 'decide: not an active business account';
    end if;
    -- Two approvals of one place at once can't both pass.
    perform 1 from public.venues v where v.id = _venue for update;
    if exists (select 1 from public.business_venues o
               where o.venue_id = _venue and o.verified and o.business_id <> _business) then
      raise exception 'decide: another business already has this place';
    end if;
    update public.business_venues set verified = true, verification_method = 'manual', verified_at = now(),
      verified_by = _admin, review_status = 'approved', review_reason = null
    where business_id = _business and venue_id = _venue;
  elsif _decision = 'withdrawn' and _prov = 'phixr' then
    -- Back to a private application, with the reason; the public place goes.
    update public.business_places set status = 'rejected', reason = _r, decided_at = now(), decided_by = _admin
    where business_id = _business and venue_id = _venue;
    update public.posts set venue_id = null, location_fine = null where venue_id = _venue and user_id = _business;
    delete from public.business_venues where business_id = _business and venue_id = _venue;
    update public.venues set lat = null, lon = null, location_cell = null, address = null where id = _venue;
    update public.posts set location_fine = null where venue_id = _venue;
  else
    update public.business_venues set verified = false, verification_method = null, verified_at = null,
      verified_by = null, review_status = case when _decision = 'more_info' then 'more_info' else 'rejected' end,
      review_reason = _r
    where business_id = _business and venue_id = _venue;
  end if;
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id, reason, metadata)
  values (_admin, 'business_claim_' || _decision, 'business_venue', _venue, _business, _r, jsonb_build_object('name', _name));
  perform public._notify_business_place(_business, _decision, coalesce(_name, 'Your place'), _r);
end;
$$;

-- 9. Approved places with no photos: the category chips work as they do for photos
--    (several at once, cafés count as Food).
create or replace function public.get_business_pins(
  _north double precision, _south double precision, _east double precision, _west double precision,
  _q text default null, _category text default null)
returns table (id uuid, name text, category_group text, lat double precision, lon double precision)
language sql
stable
security definer
set search_path to ''
as $$
  select v.id, v.name, public.venue_category_group(v.category), v.lat, v.lon
  from public.business_venues bv
  join public.venues v on v.id = bv.venue_id
  join public.profiles p on p.id = bv.business_id
  where bv.verified and p.account_status = 'active' and p.account_type = 'business'
    and v.lat between _south and _north
    and (case when _west > _east then v.lon >= _west or v.lon <= _east else v.lon between _west and _east end)
    and (coalesce(btrim(_category), '') = '' or exists (
      select 1 from unnest(string_to_array(_category, ',')) g
      where public.venue_in_category_group(v.category, btrim(g))))
    and (coalesce(btrim(_q), '') = '' or position(lower(btrim(_q)) in lower(v.name)) > 0)
    and not public.is_blocked_with(p.id)
  order by bv.verified_at desc nulls last
  limit 100;
$$;

-- 10. Local search: a business that goes to its customers isn't placed at its office,
--     matching the tagging rule. Only the two fallbacks change; the rest is as it was.
create function public._goes_to_customers(_business uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists (select 1 from public.business_applications a
    where a.business_id = _business and 'goes_to_customers' = any(a.works));
$$;
revoke all on function public._goes_to_customers(uuid) from public, anon, authenticated;

do $$
declare
  _def text := pg_get_functiondef('public.search_posts_local(text, integer, integer, text, boolean)'::regprocedure);
  _was text := 'where bv.business_id = p.user_id and bv.verified';
begin
  if (length(_def) - length(replace(_def, _was, ''))) / length(_was) <> 2 then
    raise exception 'search_posts_local is not as expected';
  end if;
  execute replace(_def, _was, _was || ' and not public._goes_to_customers(p.user_id)');
end $$;
