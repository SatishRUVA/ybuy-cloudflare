-- Keep the config validation mirror aligned with the 99% platform discount ceiling.
alter table public.config_validation drop constraint if exists platform_config_max_discount_bps_check;
alter table public.config_validation
  add constraint config_validation_max_discount_bps_check check (max_discount_bps between 1 and 9900);
