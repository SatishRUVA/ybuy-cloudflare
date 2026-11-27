-- =============================================================================================
-- Launch configuration values (data). Tax still needs a tax review (docs/api-gaps.md#tax).
--   tax 7% on rental + service fee · service fee 10% · refundable hold $15
--   listing photos 1–4, max 3 MB each (after browser compression), shortest edge at least 320 px
--   max delivery trip fee $25 · item value tiers: ≤ $1,000 publish, ≤ $5,000 review, above reject
-- =============================================================================================

alter table public.platform_config
  add column if not exists min_photo_edge_px integer not null default 320 check (min_photo_edge_px > 0);

update public.platform_config
   set tax_rate_bps = 700,
       tax_base = 'rental_and_service_fee',
       service_fee_bps = 1000,
       hold_amount_cents = 1500,
       min_listing_photos = 1,
       max_listing_photos = 4,
       max_photo_bytes = 3145728,
       min_photo_edge_px = 320,
       max_delivery_fee_cents = 2500,
       updated_at = now()
 where id;

-- Storage enforces the same per-photo cap as platform_config.max_photo_bytes.
update storage.buckets set file_size_limit = 3145728 where id = 'listing-photos';

-- Bounds are in cents; max is exclusive, so $1,000.00 exactly still publishes instantly.
insert into public.listing_value_tiers (label, min_value_cents, max_value_cents, outcome) values
  ('Instant publish', 0, 100001, 'publish'),
  ('Needs review', 100001, 500001, 'review'),
  ('Not allowed', 500001, null, 'reject')
on conflict (min_value_cents) do update
  set label = excluded.label,
      max_value_cents = excluded.max_value_cents,
      outcome = excluded.outcome;
