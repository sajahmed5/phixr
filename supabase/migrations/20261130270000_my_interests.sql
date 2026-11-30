-- ============================================================================
-- 20261130270000_my_interests
--
-- Report 113: choose your own interest circles on Search. Private to you. People
-- who haven't chosen keep the team's list (platform setting explore_interests).
-- ============================================================================

create table public.user_explore_interests (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  names      text[] not null check (cardinality(names) between 1 and 12),
  updated_at timestamptz not null default now()
);
alter table public.user_explore_interests enable row level security;
revoke all on public.user_explore_interests from anon, authenticated;
grant select, insert, update, delete on public.user_explore_interests to service_role;

create function public.get_my_explore_interests()
returns text[]
language sql
stable
security definer
set search_path to ''
as $$ select names from public.user_explore_interests where user_id = auth.uid(); $$;

-- Null or empty goes back to the team's list. Only tags that exist, in the order given.
create function public.set_my_explore_interests(_names text[])
returns text[]
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _ok  text[];
begin
  if _uid is null then raise exception 'interests: not signed in'; end if;
  if cardinality(coalesce(_names, '{}')) > 12 then raise exception 'interests: too many'; end if;
  select array_agg(x.name order by x.ord) into _ok from (
    select distinct on (t.name) t.name, e.ord
    from unnest(coalesce(_names, '{}')) with ordinality as e(v, ord)
    join public.tags t on t.name = lower(btrim(e.v))
    order by t.name, e.ord) x;
  if _ok is null then
    delete from public.user_explore_interests where user_id = _uid;
    return null;
  end if;
  insert into public.user_explore_interests (user_id, names) values (_uid, _ok)
  on conflict (user_id) do update set names = excluded.names, updated_at = now();
  return _ok;
end;
$$;

revoke all on function public.get_my_explore_interests(), public.set_my_explore_interests(text[]) from public, anon;
grant execute on function public.get_my_explore_interests(), public.set_my_explore_interests(text[]) to authenticated, service_role;

-- Your list if you have one, else the team's. The team's skips tags with no photo;
-- yours always shows what you picked. Who can see what is unchanged.
create or replace function public.get_explore_interests(_limit integer default 10)
returns table (name text, post_count integer, thumbnail_urls text[])
language sql
stable
security definer
set search_path to ''
as $$
  with mine as (
    select u.names from public.user_explore_interests u where u.user_id = auth.uid()
  ),
  wanted as (
    select v as name, ord from mine, unnest(mine.names) with ordinality as e(v, ord)
    union all
    select lower(btrim(v)) as name, ord
    from public.platform_settings ps,
         jsonb_array_elements_text(ps.value) with ordinality as e(v, ord)
    where ps.key = 'explore_interests' and jsonb_typeof(ps.value) = 'array'
      and not exists (select 1 from mine)
  ),
  visible as (
    select t.name as tag, p.thumbnail_url,
           greatest(p.like_count - coalesce(bc.bot_like_count, 0), 0) as likes,
           p.created_at
    from wanted w
    join public.tags t on t.name = w.name
    join public.post_tags pt on pt.tag_id = t.id
    join public.posts p on p.id = pt.post_id
    left join public.post_bot_counts bc on bc.post_id = p.id
    where p.visibility = 'public'
      and p.moderation_status = 'approved'
      and not p.sensitive
      and p.media_type = 'image'
      and exists (select 1 from public.profiles pra
                  where pra.id = p.user_id and pra.account_status = 'active'
                    and (pra.age_band = 'adult' or public.is_minor(auth.uid())
                         or public.setting_numeric('teen_posts_in_adult_deck', 0) = 1))
      and not exists (select 1 from public.blocks b
                      where (b.blocker_id = auth.uid() and b.blocked_id = p.user_id)
                         or (b.blocker_id = p.user_id and b.blocked_id = auth.uid()))
  ),
  ranked as (
    select tag, thumbnail_url,
           count(*) over (partition by tag)::integer as n,
           row_number() over (partition by tag order by likes desc, created_at desc) as rn
    from visible
  ),
  best as (
    -- Up to 6 best photos per interest, so the app can give each bubble a different one.
    select r.tag, max(r.n) as n, array_agg(r.thumbnail_url order by r.rn) as urls
    from ranked r where r.rn <= 6 group by r.tag
  )
  select w.name, coalesce(b.n, 0), coalesce(b.urls, '{}')
  from wanted w
  left join best b on b.tag = w.name
  where b.tag is not null or exists (select 1 from mine)
  order by w.ord
  limit greatest(least(_limit, 20), 0);
$$;

-- Same as 20261130260000, plus the interests.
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
    'search_interests', to_jsonb(public.get_my_explore_interests()),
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
