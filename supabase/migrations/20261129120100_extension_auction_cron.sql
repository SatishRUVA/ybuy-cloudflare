-- Auction jobs every minute (Supabase pg_cron). Correctness does not depend on them: place_bid
-- rejects bids by database time after ends_at, and get_auction_state / auction_offer_context
-- close and advance lazily on read. The jobs make sure winners are offered (and unpaid offers
-- move on) even when nobody is looking at the auction.
-- Kept in an _extension_ migration because PGlite (unit tests) has no pg_cron.
create extension if not exists pg_cron;

select cron.schedule('close-due-auctions', '* * * * *', $$select public.close_due_auctions()$$);
select cron.schedule('process-auction-offers', '* * * * *', $$select public.process_auction_offers()$$);
