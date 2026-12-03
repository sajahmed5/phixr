-- Rollback for 20261203120000_teen_place_tags.
-- UK under-18s' posts carry no location again, and no under-18's post links to a place.
-- (Posts already linked stay linked; unlink them by hand if needed.)

update public.country_rules set teen_no_location = true where code = 'GB';

create function public.tg_posts_minor_venue_gate()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if new.venue_id is not null
     and (select age_band from public.profiles where id = new.user_id) = 'minor' then
    new.venue_id := null;
  end if;
  return new;
end;
$$;
revoke all on function public.tg_posts_minor_venue_gate() from public, anon, authenticated;
create trigger posts_minor_venue_gate before insert or update of venue_id on public.posts
  for each row execute function public.tg_posts_minor_venue_gate();
