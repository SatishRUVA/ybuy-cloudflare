-- PostGIS powers distance search. Kept in its own file so the in-process PGlite test harness
-- (which has no PostGIS) can skip it and use a small stand-in; see supabase/tests/supabase-shim.sql.
create extension if not exists postgis with schema extensions;
