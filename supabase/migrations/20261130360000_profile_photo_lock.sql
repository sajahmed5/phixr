-- ============================================================================
-- 20261130360000_profile_photo_lock
--
-- Profile photos and covers only ever come from the safety check.
--
-- Apply AFTER the media-pipeline that takes them is deployed and the app that uses it is out:
-- an older app can't change a photo once this is live (it shows an error, the photo stays).
-- ============================================================================

-- 1. Only Phixr's servers write to the bucket. (Deleting your own stays: the app takes an old
--    cover away.)
drop policy if exists avatars_write_own on storage.objects;
drop policy if exists avatars_update_own on storage.objects;

-- 2. Anyone could list every file, and so every account. Opening a photo doesn't need this
--    rule (the bucket is public); deleting your own does.
drop policy if exists avatars_read on storage.objects;
drop policy if exists avatars_read_own on storage.objects;
create policy avatars_read_own on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- 3. A profile shows only its own photo, saved by the server: those files have no owner, ones
--    the app uploaded do. So a file uploaded before this can't be put on a profile after it.
--    Photos already on profiles aren't touched.
create function public._is_checked_profile_photo(_url text, _owner uuid, _kind text)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from storage.objects o
    where o.bucket_id = 'avatars'
      and o.owner_id is null
      and o.name = substr(_url, length('https://yslrmejkaivqjvbuqfdc.supabase.co/storage/v1/object/public/avatars/') + 1)
      and starts_with(_url, 'https://yslrmejkaivqjvbuqfdc.supabase.co/storage/v1/object/public/avatars/')
      and starts_with(o.name, _owner::text || '/' || _kind || '_')
  );
$$;
revoke all on function public._is_checked_profile_photo(text, uuid, text) from public, anon, authenticated;

create function public.tg_profile_photos()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if coalesce(auth.role(), 'service_role') not in ('authenticated', 'anon') then return new; end if;
  if new.avatar_url is not null
     and (tg_op = 'INSERT' or new.avatar_url is distinct from old.avatar_url)
     and not public._is_checked_profile_photo(new.avatar_url, new.id, 'avatar') then
    raise exception 'Update Phixr to change your profile photo.';
  end if;
  if new.cover_url is not null
     and (tg_op = 'INSERT' or new.cover_url is distinct from old.cover_url)
     and not public._is_checked_profile_photo(new.cover_url, new.id, 'cover') then
    raise exception 'Update Phixr to change your cover.';
  end if;
  return new;
end $$;
revoke all on function public.tg_profile_photos() from public, anon, authenticated;

create trigger profiles_photos before insert or update of avatar_url, cover_url on public.profiles
  for each row execute function public.tg_profile_photos();
