-- Restore listing-rules quote inputs overwritten by the later config-engine definition.
create or replace function public.get_quote_inputs(target uuid, start_date date, end_date date,
                                                    delivery_zip text default null)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'listingId', l.id,
    'bookingRuleError', public.listing_booking_rule_error(l.id, start_date, end_date),
    'dailyRateCents', pr.daily_rate_cents,
    'totalUnits', pr.quantity,
    'unitsAvailable', public.listing_units_available(l.id, start_date, end_date),
    'itemValueCents', l.item_value_cents,
    'discountTiers', public.listing_discount_tiers_json(l.id),
    'deliveryEnabled', h.delivery_enabled and public.flag_enabled('delivery_enabled', auth.uid()),
    'tripFeeCents', coalesce(h.delivery_fee_cents, h.trip_fee_cents),
    'deliveryRoundTrip', h.delivery_fee_cents is not null,
    'roundTripDiscountBps', nullif(h.round_trip_discount_bps, 0),
    'installationOffered', h.installation_offered,
    'installationFeeCents', h.installation_fee_cents,
    'deliveryZipCheck', case when delivery_zip is null then null
                             else public.listing_delivery_zip_check(l.id, delivery_zip) end,
    'blockedRanges', coalesce((select jsonb_agg(jsonb_build_object('startsOn', a.starts_on, 'endsOn', a.ends_on)
                                                order by a.starts_on)
                                 from public.listing_availability a
                                where a.listing_id = l.id and a.kind = 'blocked'
                                  and a.starts_on <= public.rental_last_day(start_date, end_date)
                                  and a.ends_on >= start_date), '[]'::jsonb),
    'config', jsonb_build_object(
      'serviceFeeBps', cfg.service_fee_bps,
      'serviceFeeMinCents', cfg.service_fee_min_cents,
      'serviceFeeMaxCents', cfg.service_fee_max_cents,
      'taxRateBps', cfg.tax_rate_bps,
      'taxBase', cfg.tax_base,
      'taxIncludesProtection', cfg.tax_includes_protection,
      'taxIncludesInstallation', cfg.tax_includes_installation,
      'holdAmountCents', public.hold_for_item_value(l.item_value_cents),
      'maxRentalDays', cfg.max_rental_days,
      'maxDeliveryFeeCents', cfg.max_delivery_fee_cents,
      'protectionRateBps', cfg.protection_rate_bps,
      'protectionCoverageCents', cfg.protection_coverage_cents,
      'protectionOffered', cfg.protection_offered,
      'protectionPricingMode', cfg.protection_pricing_mode,
      'protectionItemValueBps', cfg.protection_item_value_bps,
      'protectionMinCents', cfg.protection_min_cents,
      'damageWaiverDeductibleCents', cfg.damage_waiver_deductible_cents,
      'bookingHoldMinutes', cfg.booking_hold_minutes,
      'cancelFullRefundHours', cfg.cancel_full_refund_hours,
      'holdLeadHours', cfg.hold_lead_hours)
  )
  from public.listings l
  join public.listing_pricing pr on pr.listing_id = l.id
  join public.listing_handoff h on h.listing_id = l.id
  cross join public.platform_config cfg
  where l.id = target and l.status = 'published';
$$;
