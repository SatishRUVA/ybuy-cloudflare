-- =============================================================================================
-- Platform configuration. Business values (fees, tax, hold, limits) live here and are read by
-- the server; components never hard-code them. Everyone may read; only service_role may write.
-- The single row below carries *placeholder defaults* to confirm before launch (see Phase 3a report).
-- =============================================================================================

create table public.platform_config (
  -- Single-row table: the primary key can only ever be `true`.
  id boolean primary key default true check (id),
  service_fee_bps integer not null default 1000 check (service_fee_bps between 0 and 5000),
  tax_rate_bps integer not null default 0 check (tax_rate_bps between 0 and 2500),
  hold_amount_cents integer not null default 5000 check (hold_amount_cents >= 0),
  min_listing_photos integer not null default 1 check (min_listing_photos >= 0),
  max_listing_photos integer not null default 4 check (max_listing_photos between 1 and 20),
  max_photo_bytes integer not null default 10485760 check (max_photo_bytes > 0),
  max_delivery_fee_cents integer not null default 5000 check (max_delivery_fee_cents >= 0),
  updated_at timestamptz not null default now(),
  check (min_listing_photos <= max_listing_photos)
);
comment on table public.platform_config is 'Single-row platform settings (fees in basis points, money in cents).';

insert into public.platform_config (id) values (true);

-- What happens when an owner publishes an item of a given value (design 07a:
-- up to $1,000 instantly, $1,000-$5,000 reviewed, above $5,000 not allowed).
create type public.listing_value_outcome as enum ('publish', 'review', 'reject');

create table public.listing_value_tiers (
  id smallint generated always as identity primary key,
  label text not null,
  min_value_cents integer not null check (min_value_cents >= 0),
  -- Exclusive upper bound; null = no upper bound.
  max_value_cents integer check (max_value_cents is null or max_value_cents > min_value_cents),
  outcome public.listing_value_outcome not null,
  unique (min_value_cents)
);

insert into public.listing_value_tiers (label, min_value_cents, max_value_cents, outcome) values
  ('Instant publish', 0, 100001, 'publish'),
  ('Needs review', 100001, 500001, 'review'),
  ('Not allowed', 500001, null, 'reject');

alter table public.platform_config enable row level security;
alter table public.listing_value_tiers enable row level security;

create policy "platform_config: public read" on public.platform_config
  for select to anon, authenticated using (true);
create policy "listing_value_tiers: public read" on public.listing_value_tiers
  for select to anon, authenticated using (true);

revoke all on public.platform_config, public.listing_value_tiers from anon, authenticated;
grant select on public.platform_config, public.listing_value_tiers to anon, authenticated;
