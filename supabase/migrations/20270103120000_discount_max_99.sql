-- =============================================================================================
-- Owners can offer weekly and monthly discounts up to 99% (was 50%, hard ceiling 90%).
-- New migration only: earlier migrations stay as applied. Apply to the dev project first.
-- =============================================================================================

-- Raise the hard ceilings (unnamed column checks use Postgres' default <table>_<column>_check names).
alter table public.platform_config drop constraint if exists platform_config_max_discount_bps_check;
alter table public.platform_config
  add constraint platform_config_max_discount_bps_check check (max_discount_bps between 1 and 9900);

alter table public.listing_pricing drop constraint if exists listing_pricing_weekly_discount_bps_check;
alter table public.listing_pricing drop constraint if exists listing_pricing_monthly_discount_bps_check;
alter table public.listing_pricing
  add constraint listing_pricing_weekly_discount_bps_check check (weekly_discount_bps between 0 and 9900),
  add constraint listing_pricing_monthly_discount_bps_check check (monthly_discount_bps between 0 and 9900);

-- The configured maximum the wizard and RPCs read.
update public.platform_config set max_discount_bps = 9900, updated_at = now() where id;
