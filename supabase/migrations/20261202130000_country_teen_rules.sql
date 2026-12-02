-- ============================================================================
-- 20261202130000_country_teen_rules
--
-- Teen rules by country (Saj, 2 December 2026): one Phixr standard everywhere, plus
-- extras switched on only where a country's law needs them. "Don't lock everything
-- down": a teen in Thailand shouldn't get the UK's rules.
--
-- Everywhere (unchanged, not switchable): under-18s start private; 16-17s are warned
-- before going public; teens never see sensitive posts; no targeted ads, boosts,
-- business accounts or earnings for teens; teens are never suggested to adults; teens'
-- posts stay out of adults' discovery; teens and adults can't message each other; no
-- exact place (venue) on teen posts.
--
-- Per country (new switches on country_rules, all off by default):
--   teen_follow_invite_only  adults can't ask to follow a teen; the teen invites them
--   teen_no_suggestions      no people suggestions to or of teens at all (teen-to-teen too)
--   teen_dm_friends_only     only friends (follow each other) can start a chat with a teen
--   teen_no_location         no area on teen posts
--   teen_public_teens_only   a public teen is public to under-18s only; adults who aren't
--                            accepted followers see name and photo; share links refuse
--   parent_public_below      under this age, going public needs a parent (0 = never)
--   parent_join_below        under this age, joining needs a parent. Until Phixr has a
--                            parent-consent sign-up, sign-up is simply closed below it.
--
-- Which country's rules apply: the strictest of the person's home country (and US state),
-- the country their connection was last seen in, and — for the person themselves — the
-- country they're connecting from right now. A VPN or a trip can only add rules.
--
-- The values per country are in docs/country-teen-rules.md, for Saj and a lawyer to
-- confirm. Changing one later is a single update here, no app release.
-- ============================================================================

alter table public.country_rules
  add column teen_follow_invite_only boolean not null default false,
  add column teen_no_suggestions     boolean not null default false,
  add column teen_dm_friends_only    boolean not null default false,
  add column teen_no_location        boolean not null default false,
  add column teen_public_teens_only  boolean not null default false,
  add column parent_public_below     smallint not null default 0 check (parent_public_below between 0 and 18),
  add column parent_join_below       smallint not null default 0 check (parent_join_below between 0 and 18);

-- ---------------------------------------------------------------------------
-- Working out the rules for a person
-- ---------------------------------------------------------------------------
-- The country rows that apply to this person.
create function public._rule_countries(_user uuid)
returns text[] language sql stable security definer set search_path to ''
as $$
  select array_remove(array[
           p.country,
           case when p.country = 'US' and p.us_state is not null then 'US-' || p.us_state end,
           k.internet,
           case when _user = auth.uid() then public._seen_country() end], null)
    from public.profiles p
    left join public.account_country_checks k on k.user_id = p.id
   where p.id = _user;
$$;
revoke all on function public._rule_countries(uuid) from public, anon, authenticated;

-- Is this switch on for this person? (Any of their countries turns it on.)
create function public._teen_rule(_user uuid, _rule text)
returns boolean language sql stable security definer set search_path to ''
as $$
  select coalesce(bool_or(case _rule
           when 'follow_invite_only' then r.teen_follow_invite_only
           when 'no_suggestions'     then r.teen_no_suggestions
           when 'dm_friends_only'    then r.teen_dm_friends_only
           when 'no_location'        then r.teen_no_location
           when 'public_teens_only'  then r.teen_public_teens_only
         end), false)
    from public.country_rules r
   where r.code = any(coalesce(public._rule_countries(_user), '{}'));
$$;
revoke all on function public._teen_rule(uuid, text) from public, anon, authenticated;
grant execute on function public._teen_rule(uuid, text) to authenticated;  -- used inside posts_select

-- Age in whole years, from the encrypted date of birth.
create function public._age_years(_user uuid)
returns integer language sql stable security definer set search_path to ''
as $$
  select extract(year from age((now() at time zone 'Europe/London')::date,
                                public._dec(p.date_of_birth_enc)::date))::integer
    from public.profiles p where p.id = _user and p.date_of_birth_enc is not null;
$$;
revoke all on function public._age_years(uuid) from public, anon, authenticated;

-- Does going public need a parent for this person?
create function public._needs_parent(_user uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select coalesce(public._age_years(_user) < (
           select max(r.parent_public_below) from public.country_rules r
            where r.code = any(coalesce(public._rule_countries(_user), '{}'))), false);
$$;
revoke all on function public._needs_parent(uuid) from public, anon, authenticated;

-- The person's own switches, for the app to show the right screens.
create function public.my_teen_rules()
returns jsonb language sql stable security definer set search_path to ''
as $$
  select case when public.is_minor(auth.uid()) then jsonb_build_object(
           'follow_invite_only', public._teen_rule(auth.uid(), 'follow_invite_only'),
           'no_suggestions',     public._teen_rule(auth.uid(), 'no_suggestions'),
           'dm_friends_only',    public._teen_rule(auth.uid(), 'dm_friends_only'),
           'no_location',        public._teen_rule(auth.uid(), 'no_location'),
           'public_teens_only',  public._teen_rule(auth.uid(), 'public_teens_only'),
           'needs_parent',       public._needs_parent(auth.uid()))
         else '{}'::jsonb end;
$$;
revoke all on function public.my_teen_rules() from public, anon, authenticated;
grant execute on function public.my_teen_rules() to authenticated;

-- The lowest age to join also counts a parent-consent age, until that sign-up exists.
create or replace function public._min_age(_country text, _us_state text default null)
returns integer language sql stable security definer set search_path to ''
as $$
  select greatest(13, coalesce(max(r.min_age), 13), coalesce(max(r.parent_join_below), 0))::integer
    from public.country_rules r
   where r.code = _country or (_country = 'US' and r.code = 'US-' || _us_state);
$$;

-- ---------------------------------------------------------------------------
-- Each existing rule now asks the switch
-- ---------------------------------------------------------------------------
drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

-- Adults following teens.
select pg_temp._patch('public.tg_follows_adult_to_minor()'::regprocedure,
  $f$if public.is_minor(new.followee_id) and not public.is_minor(new.follower_id)$f$,
  $f$if public.is_minor(new.followee_id) and not public.is_minor(new.follower_id)
     and public._teen_rule(new.followee_id, 'follow_invite_only')$f$);

-- People suggestions. Everywhere: a teen is never suggested to an adult. Where the switch
-- is on: a teen sees none, and isn't suggested to other teens either.
select pg_temp._patch('public.get_suggested_accounts(integer)'::regprocedure,
  $f$(p.age_band = 'adult' and not public.is_minor(auth.uid()))$f$,
  $f$(p.age_band = 'adult' or (public.is_minor(auth.uid()) and not public._teen_rule(p.id, 'no_suggestions')))
    and not (public.is_minor(auth.uid()) and public._teen_rule(auth.uid(), 'no_suggestions'))$f$);
select pg_temp._patch('public.recommended_accounts(integer)'::regprocedure,
  $f$(pr.age_band = 'adult' and not public.is_minor(auth.uid()))$f$,
  $f$(pr.age_band = 'adult' or (public.is_minor(auth.uid()) and not public._teen_rule(pr.id, 'no_suggestions')))
      and not (public.is_minor(auth.uid()) and public._teen_rule(auth.uid(), 'no_suggestions'))$f$);
select pg_temp._patch('public.people_to_follow(integer, uuid[])'::regprocedure,
  $f$(pr.age_band = 'adult' and not me.minor)$f$,
  $f$(pr.age_band = 'adult' or (me.minor and not public._teen_rule(pr.id, 'no_suggestions')))
      and not (me.minor and public._teen_rule(me.uid, 'no_suggestions'))$f$);

-- Teen chats: friends only where the switch is on; elsewhere a message request, as before.
select pg_temp._patch('public.tg_members_age_gate()'::regprocedure,
  $f$if _band = 'minor' and auth.uid() is not null and auth.uid() <> new.user_id$f$,
  $f$if _band = 'minor' and auth.uid() is not null and auth.uid() <> new.user_id
     and public._teen_rule(new.user_id, 'dm_friends_only')$f$);

-- Area on teen posts.
select pg_temp._patch('public.tg_posts_minor_location()'::regprocedure,
  $f$and public.is_minor(new.user_id) then$f$,
  $f$and public.is_minor(new.user_id) and public._teen_rule(new.user_id, 'no_location') then$f$);

-- A public teen: public to under-18s only, where the switch is on.
select pg_temp._patch('public._teen_shielded_from(uuid)'::regprocedure,
  $f$and not public.is_minor(auth.uid())$f$,
  $f$and not public.is_minor(auth.uid())
     and public._teen_rule(_owner, 'public_teens_only')$f$);
select pg_temp._patch('public.get_public_post(uuid)'::regprocedure,
  $f$and pr.age_band is distinct from 'minor'$f$,
  $f$and (pr.age_band is distinct from 'minor' or not public._teen_rule(pr.id, 'public_teens_only'))$f$);
select pg_temp._patch('public.get_public_profile(text)'::regprocedure,
  $f$and pr.age_band is distinct from 'minor'$f$,
  $f$and (pr.age_band is distinct from 'minor' or not public._teen_rule(pr.id, 'public_teens_only'))$f$);
select pg_temp._patch('public.get_public_profile_posts(text, integer)'::regprocedure,
  $f$and pr.age_band is distinct from 'minor'$f$,
  $f$and (pr.age_band is distinct from 'minor' or not public._teen_rule(pr.id, 'public_teens_only'))$f$);

-- "Invite to follow you" is offered where adults can't ask.
select pg_temp._patch('public.get_profile_overview(text)'::regprocedure,
  $f$(p.id <> auth.uid() and public.is_minor(auth.uid()) and p.age_band is distinct from 'minor'$f$,
  $f$(p.id <> auth.uid() and public.is_minor(auth.uid()) and p.age_band is distinct from 'minor'
       and public._teen_rule(auth.uid(), 'follow_invite_only')$f$);

-- Parent approval follows the country's age, not a fixed 16.
select pg_temp._patch('public.tg_profiles_under16_public()'::regprocedure,
  'public._is_under_16(new.id)', 'public._needs_parent(new.id)');
select pg_temp._patch('public.tg_profiles_under16_public()'::regprocedure,
  'under-16s need a parent to make their account public',
  'a parent needs to agree before this account can be public');
select pg_temp._patch('public.my_parent_approval()'::regprocedure,
  'public._is_under_16(auth.uid())', 'public._needs_parent(auth.uid())');
select pg_temp._patch('public.request_parent_approval(text)'::regprocedure,
  'public._is_under_16(_me)', 'public._needs_parent(_me)');
select pg_temp._patch('public.request_parent_approval(text)'::regprocedure,
  'only under-16s need this', $f$a parent isn''t needed for this account$f$);
select pg_temp._patch('public.parent_email_request(uuid, text, text)'::regprocedure,
  'public._is_under_16(_child)', 'public._needs_parent(_child)');
select pg_temp._patch('public.parent_email_request(uuid, text, text)'::regprocedure,
  'only under-16s need this', $f$a parent isn''t needed for this account$f$);
select pg_temp._patch('public._parent_end(uuid, text)'::regprocedure,
  'public._is_under_16(_child)', 'public._needs_parent(_child)');
drop function public._is_under_16(uuid);

drop function pg_temp._patch(regprocedure, text, text);

-- ---------------------------------------------------------------------------
-- The values (docs/country-teen-rules.md has the reasons; a lawyer should confirm)
-- ---------------------------------------------------------------------------
-- UK: under-16s banned from social media (regulations due by end of 2026, in force
-- Spring 2027 — Phixr launches after, so it follows them now), and Ofcom's safety
-- defaults for child users (Illegal Content Code ICU F1) for 16-17s.
update public.country_rules set min_age = 16,
  teen_follow_invite_only = true, teen_no_suggestions = true, teen_dm_friends_only = true,
  teen_no_location = true, teen_public_teens_only = true,
  note = 'UK: under-16 social media ban (in force Spring 2027); Ofcom ICU F1 defaults'
 where code = 'GB';

-- Countries with a social media minimum age (already 16: AU, ID, MY).
update public.country_rules set min_age = 15,
  note = 'Under-15 social media law passed July 2026; check Constitutional Council ruling'
 where code = 'FR';
update public.country_rules set min_age = 15,
  note = 'Under-15 social media ban planned from 1 January 2027'
 where code = 'GR';

-- A parent must agree before a child joins. Phixr has no parent-consent sign-up yet, so
-- sign-up is closed below these ages for now.
update public.country_rules set parent_join_below = 16,
  note = 'Guardian-linked accounts for under-16s (ECA Digital, in force March 2026)'
 where code = 'BR';
update public.country_rules set parent_join_below = 18,
  note = 'DPDP Act: verifiable parental consent for under-18s (rules phasing in to 2027)'
 where code = 'IN';
update public.country_rules set parent_join_below = 16,
  note = 'HB 3: no accounts under 14, parental consent 14-15 (enforceable since Nov 2025)'
 where code = 'US-FL';
update public.country_rules set parent_join_below = 16,
  note = 'SB 351: parental consent under 16 (injunction vacated; check status)'
 where code = 'US-GA';
update public.country_rules set parent_join_below = 18,
  note = 'HB 1891: parental consent under 18 (in effect; court challenge ongoing)'
 where code = 'US-TN';
update public.country_rules set parent_join_below = 18,
  note = 'HB 1126: age checks and parental consent under 18 (enforceable)'
 where code = 'US-MS';
update public.country_rules set parent_join_below = 18,
  note = 'LB 383: parental consent under 18 from July 2026 (partly blocked; check status)'
 where code = 'US-NE';
