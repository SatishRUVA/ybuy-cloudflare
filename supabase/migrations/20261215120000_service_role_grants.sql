-- Hosted projects created after Supabase stopped auto-granting public objects to the API roles
-- give service_role no privileges on tables created by migrations (error 42501 on every
-- service-role query). Local stacks grant these by default, so this is a no-op there.
-- service_role bypasses RLS, so this adds no access for anon or authenticated users.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
