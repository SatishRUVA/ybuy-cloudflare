-- Restore the public app configuration fields dropped by later get_app_config replacements.
create or replace function public.get_app_config()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'environment', c.environment,
    'auth', jsonb_build_object(
      'providers', jsonb_build_array(
        jsonb_build_object('id', 'google', 'enabled', c.auth_google_enabled),
        jsonb_build_object('id', 'facebook', 'enabled', c.auth_facebook_enabled),
        jsonb_build_object('id', 'email', 'enabled', c.auth_email_enabled),
        jsonb_build_object('id', 'apple', 'enabled', c.auth_apple_enabled)),
      'emailResendSeconds', c.email_resend_seconds),
    'legal', jsonb_build_object('termsVersion', c.terms_version, 'termsUrl', c.legal_terms_url,
                                'privacyUrl', c.legal_privacy_url),
    'features', jsonb_build_object(
      'bidMaxCap', c.auction_cap_enabled,
      'bidStartFloor', c.auction_floor_enabled,
      'aiListingDraft', public.flag_enabled('ai_listing_draft', auth.uid())),
    'featureFlags', coalesce((select jsonb_object_agg(f.key, public.flag_enabled(f.key, null))
                                from public.feature_flags f), '{}'::jsonb),
    'security', jsonb_build_object('staffMfaRequired', true, 'reauthMinutes', c.staff_reauth_minutes,
                                   'idleTimeoutMinutes', c.staff_idle_timeout_minutes),
    'avatar', jsonb_build_object('maxInputBytes', c.avatar_max_input_bytes, 'minEdgePx', c.avatar_min_edge_px,
                                 'outputPx', c.avatar_output_px, 'acceptedTypes', to_jsonb(c.photo_accepted_types)),
    'listing', jsonb_build_object(
      'photos', jsonb_build_object(
        'min', greatest(c.min_listing_photos, 1), 'max', c.max_listing_photos, 'maxBytes', c.max_photo_bytes,
        'minEdgePx', c.min_photo_edge_px, 'acceptedTypes', to_jsonb(c.photo_accepted_types)),
      'pricing', jsonb_build_object(
        'maxRentalDays', c.max_rental_days, 'weeklyDiscountMinDays', c.weekly_discount_min_days,
        'monthlyDiscountMinDays', c.monthly_discount_min_days, 'maxDiscountBps', c.max_discount_bps,
        'suggestedRateBps', c.suggested_rate_bps, 'suggestedRateMinCents', c.suggested_rate_min_cents,
        'ownerFeeBps', c.owner_fee_bps),
      'window', jsonb_build_object(
        'maxAdvanceDays', c.listing_max_advance_days, 'maxOpenDays', c.listing_max_open_days,
        'noticeOptions', to_jsonb(c.listing_notice_options), 'sameDayMinLeadMinutes', c.same_day_min_lead_minutes,
        'closeReminderDays', c.listing_close_reminder_days, 'maxBlockedRanges', c.max_blocked_ranges),
      'handoff', jsonb_build_object(
        'presets', c.handoff_presets, 'pickupSlotMinutes', c.pickup_window_minutes,
        'deliverySlotMinutes', c.delivery_slot_minutes, 'defaultSlotCapacity', c.default_slot_capacity,
        'maxSlotCapacity', c.max_slot_capacity, 'maxTurnaroundDays', c.max_turnaround_days,
        'maxDeliveryFeeCents', c.max_delivery_fee_cents,
        'defaultDeliveryRadiusMiles', c.default_delivery_radius_miles,
        'maxDeliveryRadiusMiles', c.max_delivery_radius_miles,
        'maxInstallationFeeCents', c.max_installation_fee_cents),
      'review', jsonb_build_object('newOwnerListings', c.new_owner_review_listings,
                                   'newOwnerValueCents', c.new_owner_review_value_cents),
      'bidding', jsonb_build_object(
        'minStartDays', c.bid_min_start_days, 'floorBps', c.bid_floor_bps, 'capBps', c.bid_cap_bps,
        'incrementCents', c.bid_increment_cents, 'stepBps', c.bid_step_bps,
        'stepMinCents', c.bid_step_min_cents, 'maxBidsPerBidder', c.auction_max_bids_per_bidder,
        'autoBidEnabled', c.auction_auto_bid_enabled, 'visibility', c.auction_visibility,
        'closeBeforePickupHours', c.bid_close_before_pickup_hours,
        'paymentMinutes', c.auction_payment_minutes,
        'antiSnipeWindowSeconds', c.auction_extension_window_seconds,
        'antiSnipeExtensionSeconds', c.auction_extension_seconds,
        'antiSnipeMaxSeconds', c.auction_max_extension_seconds)),
    'places', jsonb_build_object('minChars', c.places_min_chars, 'debounceMs', c.places_debounce_ms,
                                 'countries', to_jsonb(c.places_country_codes)))
  from public.platform_config c limit 1;
$$;
