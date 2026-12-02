-- ============================================================================
-- 20261202080000_people_to_follow
--
-- "People you might like" on the Following page keeps going: the app asks for 10 at a
-- time, passing the people it has already shown, and gets the next 10 with no repeats.
--
--   * Who comes first: people who post about your interests (the tags you picked, and the
--     tags of posts you liked), then featured creators, then the most followed. So once
--     interest matches run out, there are still people to suggest.
--   * Never suggested: yourself, anyone you follow or have asked to follow, anyone either
--     side has blocked, accounts that aren't active, and accounts with no approved public
--     post. A minor is never suggested to an adult (the teen shield, as in
--     recommended_accounts).
--
-- Also: get_suggested_accounts (onboarding's "people to follow") gets the same teen shield
-- and active-account check. It never had them, so it could suggest a minor to an adult.
--
-- Saj, 2 December 2026.
-- ============================================================================

create function public.people_to_follow(_limit integer default 10, _exclude uuid[] default '{}')
returns table (
  id             uuid,
  handle         text,
  display_name   text,
  avatar_url     text,
  is_private     boolean,
  follower_count bigint,
  overlap        bigint,
  follow_status  text
)
language sql
stable
security definer
set search_path = ''
as $fn$
  with me as (
    select auth.uid() as uid, public.is_minor(auth.uid()) as minor
  ),
  picked as (
    select ut.tag_id from public.user_tags ut, me where ut.user_id = me.uid
  ),
  liked as (
    select pt.tag_id, count(*)::bigint as weight
    from public.swipes s
    join public.post_tags pt on pt.post_id = s.post_id, me
    where s.user_id = me.uid and s.direction = 'right'
    group by pt.tag_id
  ),
  candidates as (
    select pr.id,
      (select count(distinct pt.tag_id)
         from public.posts p
         join public.post_tags pt on pt.post_id = p.id
        where p.user_id = pr.id
          and p.visibility = 'public' and p.moderation_status = 'approved'
          and pt.tag_id in (select tag_id from picked)) as overlap,
      coalesce((select sum(l.weight)
         from public.posts p
         join public.post_tags pt on pt.post_id = p.id
         join liked l on l.tag_id = pt.tag_id
        where p.user_id = pr.id and p.moderation_status = 'approved'), 0) as liked_score,
      exists (select 1 from public.featured_creators fc
               where fc.user_id = pr.id and fc.active) as featured,
      (select count(*) from public.follows f
        where f.followee_id = pr.id and f.status = 'accepted') as followers
    from public.profiles pr, me
    where me.uid is not null
      and pr.id <> me.uid
      and pr.id <> all (coalesce(_exclude, '{}'))
      and pr.account_status = 'active'
      and (pr.age_band = 'adult' or me.minor)
      and not exists (select 1 from public.follows f
                       where f.follower_id = me.uid and f.followee_id = pr.id)
      and not exists (select 1 from public.blocks b
                       where (b.blocker_id = me.uid and b.blocked_id = pr.id)
                          or (b.blocker_id = pr.id and b.blocked_id = me.uid))
      and exists (select 1 from public.posts p
                   where p.user_id = pr.id
                     and p.visibility = 'public' and p.moderation_status = 'approved')
  )
  select pr.id, pr.handle, pr.display_name, pr.avatar_url, pr.is_private,
         c.followers, c.overlap, null::text
  from candidates c
  join public.profiles pr on pr.id = c.id
  order by (c.overlap > 0 or c.liked_score > 0) desc, c.overlap desc, c.liked_score desc,
           c.featured desc, c.followers desc, pr.handle asc
  limit least(greatest(coalesce(_limit, 10), 0), 50);
$fn$;
revoke all on function public.people_to_follow(integer, uuid[]) from public, anon, authenticated;
grant execute on function public.people_to_follow(integer, uuid[]) to authenticated;

-- Onboarding's suggestions: same results as before, minus inactive accounts and (for an
-- adult) minors.
create or replace function public.get_suggested_accounts(_limit integer default 20)
returns table (
  id             uuid,
  handle         text,
  display_name   text,
  avatar_url     text,
  is_private     boolean,
  follower_count bigint,
  overlap        bigint,
  follow_status  text
)
language sql
stable
security definer
set search_path = ''
as $fn$
  with my_tags as (
    select tag_id from public.user_tags where user_id = auth.uid()
  ),
  candidate as (
    select distinct po.user_id, pt.tag_id
    from public.posts po
    join public.post_tags pt on pt.post_id = po.id
    where pt.tag_id in (select tag_id from my_tags)
      and po.visibility = 'public'
      and po.moderation_status = 'approved'
      and po.user_id <> auth.uid()
  ),
  scored as (
    select user_id, count(distinct tag_id) as overlap
    from candidate
    group by user_id
  )
  select
    p.id,
    p.handle,
    p.display_name,
    p.avatar_url,
    p.is_private,
    (select count(*) from public.follows f
       where f.followee_id = p.id and f.status = 'accepted') as follower_count,
    s.overlap,
    (select f.status from public.follows f
       where f.follower_id = auth.uid() and f.followee_id = p.id) as follow_status
  from scored s
  join public.profiles p on p.id = s.user_id
  where p.account_status = 'active'
    and (p.age_band = 'adult' or public.is_minor(auth.uid()))
    and not exists (
      select 1 from public.blocks b
      where (b.blocker_id = auth.uid() and b.blocked_id = p.id)
         or (b.blocker_id = p.id and b.blocked_id = auth.uid())
    )
  order by s.overlap desc, follower_count desc, p.handle asc
  limit greatest(_limit, 0);
$fn$;
