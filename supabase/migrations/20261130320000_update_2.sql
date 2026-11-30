-- ============================================================================
-- 20261130320000_update_2
--
-- Scheduled posts (review of 30 November 2026, items 21 and 32).
-- ============================================================================

-- The composer's safety copy stops being one once it's scheduled or published, so the
-- next unfinished post can't overwrite it.
create function public.tg_post_drafts_autosave()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if new.status <> 'draft' then new.autosave := false; end if;
  return new;
end;
$$;
revoke all on function public.tg_post_drafts_autosave() from public, anon, authenticated;
create trigger post_drafts_autosave before insert or update on public.post_drafts
  for each row execute function public.tg_post_drafts_autosave();
update public.post_drafts set autosave = false where autosave and status <> 'draft';

-- A scheduled post keeps its place, and never goes out without the paid label its owner
-- asked for.
do $$
declare
  _def text := pg_get_functiondef('public._publish_one_draft(public.post_drafts)'::regprocedure);
  _new text;
begin
  _new := replace(_def, 'alt_text, visibility, location_cell, overlays, moderation_status)',
    'alt_text, visibility, location_cell, location_label, venue_id, overlays, moderation_status)');
  _new := replace(_new, 'then d.payload->>''location_cell'' end,
          coalesce(d.payload->''overlays''', 'then d.payload->>''location_cell'' end,
          case when coalesce((d.payload->>''attach_location'')::boolean, false)
               then nullif(btrim(d.payload->>''location_label''), '''') end,
          case when coalesce((d.payload->>''attach_location'')::boolean, false) then (
            select v.id from public.venues v
            where (d.payload#>>''{place,provider}'' = ''phixr'' and v.provider = ''phixr''
                   and v.id::text = d.payload#>>''{place,provider_place_id}''
                   and exists (select 1 from public.business_venues bv where bv.venue_id = v.id and bv.verified))
               or (d.payload#>>''{place,provider}'' <> ''phixr''
                   and v.provider = d.payload#>>''{place,provider}''
                   and v.provider_place_id = d.payload#>>''{place,provider_place_id}'')
            limit 1) end,
          coalesce(d.payload->''overlays''');
  _new := replace(_new, 'if found and _brand.account_type = ''business'' and _brand.id <> d.user_id
       and not public.is_minor(d.user_id) then',
    'if not found or _brand.account_type <> ''business'' or _brand.id = d.user_id or public.is_minor(d.user_id) then
      raise exception ''The paid-partnership brand isn’t a business on Phixr. Check its handle.'';
    else');
  if _new not like '%venue_id, overlays%' or _new not like '%#>>''{place,provider}''%' or _new not like '%isn’t a business on Phixr%' then
    raise exception '_publish_one_draft is not as expected';
  end if;
  execute _new;
end $$;
