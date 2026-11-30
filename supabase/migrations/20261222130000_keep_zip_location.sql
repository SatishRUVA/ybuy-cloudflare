-- The confirmed pickup address deliberately stores no Google coordinates (places_autocomplete).
-- Its sync trigger must not wipe the ZIP-centroid location written by listing_save_handoff:
-- listing_publish requires approx_lat, so saving an address made publishing fail with "incomplete".
create or replace function public.sync_listing_approx_location()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.listings
     set approx_lat = coalesce(round(new.lat::numeric, 2), approx_lat),
         approx_lng = coalesce(round(new.lng::numeric, 2), approx_lng)
   where id = new.listing_id;
  return new;
end;
$$;

-- Repair rows already cleared by the old trigger (only when a matching ZIP exists).
update public.listings l
   set approx_lat = round(z.lat::numeric, 2),
       approx_lng = round(z.lng::numeric, 2)
  from (
    select a.listing_id, coalesce(a.postal_code, h.pickup_zip) as zip
      from public.listing_private_address a
      left join public.listing_handoff h on h.listing_id = a.listing_id
  ) p
  join public.zip_centroids z on z.zip = p.zip
 where l.id = p.listing_id
   and (l.approx_lat is null or l.approx_lng is null);
