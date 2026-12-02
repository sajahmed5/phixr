-- Rollback for 20261202130000_country_teen_rules.
-- The teen rules go back to applying everywhere (as 20261202110000 and 20261202120000 left
-- them: UK-style rules for every under-18, parent approval for every under-16), and the
-- joining ages go back to 13 except Australia, Indonesia and Malaysia. Needs an app version
-- that doesn't call my_teen_rules().

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

create function public._is_under_16(_user uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select coalesce((
    select extract(year from age((now() at time zone 'Europe/London')::date,
                                 public._dec(p.date_of_birth_enc)::date)) < 16
      from public.profiles p where p.id = _user and p.date_of_birth_enc is not null), false);
$$;
revoke all on function public._is_under_16(uuid) from public, anon, authenticated;

select pg_temp._patch('public._parent_end(uuid, text)'::regprocedure,
  'public._needs_parent(_child)', 'public._is_under_16(_child)');
select pg_temp._patch('public.parent_email_request(uuid, text, text)'::regprocedure,
  $f$a parent isn''t needed for this account$f$, 'only under-16s need this');
select pg_temp._patch('public.parent_email_request(uuid, text, text)'::regprocedure,
  'public._needs_parent(_child)', 'public._is_under_16(_child)');
select pg_temp._patch('public.request_parent_approval(text)'::regprocedure,
  $f$a parent isn''t needed for this account$f$, 'only under-16s need this');
select pg_temp._patch('public.request_parent_approval(text)'::regprocedure,
  'public._needs_parent(_me)', 'public._is_under_16(_me)');
select pg_temp._patch('public.my_parent_approval()'::regprocedure,
  'public._needs_parent(auth.uid())', 'public._is_under_16(auth.uid())');
select pg_temp._patch('public.tg_profiles_under16_public()'::regprocedure,
  'a parent needs to agree before this account can be public',
  'under-16s need a parent to make their account public');
select pg_temp._patch('public.tg_profiles_under16_public()'::regprocedure,
  'public._needs_parent(new.id)', 'public._is_under_16(new.id)');

select pg_temp._patch('public.get_profile_overview(text)'::regprocedure,
  $f$(p.id <> auth.uid() and public.is_minor(auth.uid()) and p.age_band is distinct from 'minor'
       and public._teen_rule(auth.uid(), 'follow_invite_only')$f$,
  $f$(p.id <> auth.uid() and public.is_minor(auth.uid()) and p.age_band is distinct from 'minor'$f$);
select pg_temp._patch('public.get_public_profile_posts(text, integer)'::regprocedure,
  $f$and (pr.age_band is distinct from 'minor' or not public._teen_rule(pr.id, 'public_teens_only'))$f$,
  $f$and pr.age_band is distinct from 'minor'$f$);
select pg_temp._patch('public.get_public_profile(text)'::regprocedure,
  $f$and (pr.age_band is distinct from 'minor' or not public._teen_rule(pr.id, 'public_teens_only'))$f$,
  $f$and pr.age_band is distinct from 'minor'$f$);
select pg_temp._patch('public.get_public_post(uuid)'::regprocedure,
  $f$and (pr.age_band is distinct from 'minor' or not public._teen_rule(pr.id, 'public_teens_only'))$f$,
  $f$and pr.age_band is distinct from 'minor'$f$);
select pg_temp._patch('public._teen_shielded_from(uuid)'::regprocedure,
  $f$and not public.is_minor(auth.uid())
     and public._teen_rule(_owner, 'public_teens_only')$f$,
  $f$and not public.is_minor(auth.uid())$f$);
select pg_temp._patch('public.tg_posts_minor_location()'::regprocedure,
  $f$and public.is_minor(new.user_id) and public._teen_rule(new.user_id, 'no_location') then$f$,
  $f$and public.is_minor(new.user_id) then$f$);
select pg_temp._patch('public.tg_members_age_gate()'::regprocedure,
  $f$if _band = 'minor' and auth.uid() is not null and auth.uid() <> new.user_id
     and public._teen_rule(new.user_id, 'dm_friends_only')$f$,
  $f$if _band = 'minor' and auth.uid() is not null and auth.uid() <> new.user_id$f$);
select pg_temp._patch('public.people_to_follow(integer, uuid[])'::regprocedure,
  $f$(pr.age_band = 'adult' or (me.minor and not public._teen_rule(pr.id, 'no_suggestions')))
      and not (me.minor and public._teen_rule(me.uid, 'no_suggestions'))$f$,
  $f$(pr.age_band = 'adult' and not me.minor)$f$);
select pg_temp._patch('public.recommended_accounts(integer)'::regprocedure,
  $f$(pr.age_band = 'adult' or (public.is_minor(auth.uid()) and not public._teen_rule(pr.id, 'no_suggestions')))
      and not (public.is_minor(auth.uid()) and public._teen_rule(auth.uid(), 'no_suggestions'))$f$,
  $f$(pr.age_band = 'adult' and not public.is_minor(auth.uid()))$f$);
select pg_temp._patch('public.get_suggested_accounts(integer)'::regprocedure,
  $f$(p.age_band = 'adult' or (public.is_minor(auth.uid()) and not public._teen_rule(p.id, 'no_suggestions')))
    and not (public.is_minor(auth.uid()) and public._teen_rule(auth.uid(), 'no_suggestions'))$f$,
  $f$(p.age_band = 'adult' and not public.is_minor(auth.uid()))$f$);
select pg_temp._patch('public.tg_follows_adult_to_minor()'::regprocedure,
  $f$if public.is_minor(new.followee_id) and not public.is_minor(new.follower_id)
     and public._teen_rule(new.followee_id, 'follow_invite_only')$f$,
  $f$if public.is_minor(new.followee_id) and not public.is_minor(new.follower_id)$f$);

create or replace function public._min_age(_country text, _us_state text default null)
returns integer language sql stable security definer set search_path to ''
as $$
  select greatest(13, coalesce(max(r.min_age), 13))::integer from public.country_rules r
  where r.code = _country or (_country = 'US' and r.code = 'US-' || _us_state);
$$;

drop function public.my_teen_rules();
drop function public._needs_parent(uuid);
drop function public._age_years(uuid);
drop function public._teen_rule(uuid, text);
drop function public._rule_countries(uuid);

update public.country_rules set min_age = 13, note = '' where code in ('GB', 'FR', 'GR');
update public.country_rules set note = '' where code in ('BR', 'IN', 'US-FL', 'US-GA', 'US-TN', 'US-MS', 'US-NE');
alter table public.country_rules
  drop column teen_follow_invite_only, drop column teen_no_suggestions, drop column teen_dm_friends_only,
  drop column teen_no_location, drop column teen_public_teens_only,
  drop column parent_public_below, drop column parent_join_below;

drop function pg_temp._patch(regprocedure, text, text);
