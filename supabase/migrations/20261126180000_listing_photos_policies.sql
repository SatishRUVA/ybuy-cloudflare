-- =============================================================================================
-- listing-photos object policies. Objects live at `<listing id>/<photo id>/w<width>.webp`, so the
-- first folder is the listing. Anyone can read photos of published listings; owners can read,
-- write and delete only inside folders of listings they own (drafts included, owner-only).
-- Note: the bucket is `public`, so a known object URL is served by the CDN without these policies;
-- they govern the Storage API (list/download/upload/delete). Draft photo paths are unguessable UUIDs.
-- =============================================================================================

create function public.owns_listing_folder(object_name text)
returns boolean
language sql stable security invoker set search_path = ''
as $$
  select exists (
    select 1 from public.listings l
    where l.id::text = (storage.foldername(object_name))[1]
      and l.owner_id = (select auth.uid())
  );
$$;
grant execute on function public.owns_listing_folder(text) to authenticated;

create policy "listing-photos: read published"
  on storage.objects for select to anon, authenticated
  using (
    bucket_id = 'listing-photos'
    and exists (
      select 1 from public.listings l
      where l.id::text = (storage.foldername(name))[1] and l.status = 'published'
    )
  );

create policy "listing-photos: owner reads own"
  on storage.objects for select to authenticated
  using (bucket_id = 'listing-photos' and public.owns_listing_folder(name));

create policy "listing-photos: owner uploads"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'listing-photos' and public.owns_listing_folder(name));

create policy "listing-photos: owner replaces"
  on storage.objects for update to authenticated
  using (bucket_id = 'listing-photos' and public.owns_listing_folder(name))
  with check (bucket_id = 'listing-photos' and public.owns_listing_folder(name));

create policy "listing-photos: owner deletes"
  on storage.objects for delete to authenticated
  using (bucket_id = 'listing-photos' and public.owns_listing_folder(name));
