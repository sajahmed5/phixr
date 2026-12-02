-- Rollback for 20261202080000_people_to_follow.
-- The Following page's "see more" suggestions go away (an app still asking for them gets
-- an error and shows no suggestions), and onboarding's suggestions lose the teen shield
-- and active-account check again.

drop function if exists public.people_to_follow(integer, uuid[]);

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
  where not exists (
    select 1 from public.blocks b
    where (b.blocker_id = auth.uid() and b.blocked_id = p.id)
       or (b.blocker_id = p.id and b.blocked_id = auth.uid())
  )
  order by s.overlap desc, follower_count desc, p.handle asc
  limit greatest(_limit, 0);
$fn$;
