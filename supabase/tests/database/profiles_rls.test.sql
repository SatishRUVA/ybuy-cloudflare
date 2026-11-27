-- pgTAP: run with `supabase test db` against a local Supabase stack (Docker).
-- The same rules run without Docker in supabase/tests/rls.test.ts (PGlite).
begin;
select plan(9);

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-4000-8000-00000000000a', 'alice@example.com', now(), '{"given_name":"Alice","family_name":"Ng"}'),
  ('00000000-0000-4000-8000-00000000000b', 'bob@example.com', now(), '{"full_name":"Bob van Dyke"}');

select is((select count(*) from public.profiles)::int, 2, 'a profile is created per auth user');

set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}';

select results_eq('select id::text from public.profiles',
  array['00000000-0000-4000-8000-00000000000a'], 'user reads only their own profile');

select lives_ok($$update public.profiles set city = 'Omaha' where id = '00000000-0000-4000-8000-00000000000a'$$,
  'user updates own profile');

update public.profiles set city = 'Elsewhere' where id = '00000000-0000-4000-8000-00000000000b';
reset role;
select is((select city from public.profiles where id = '00000000-0000-4000-8000-00000000000b'), null,
  'user cannot update another profile');
set local role authenticated;

select throws_ok($$update public.profiles set onboarding_completed_at = now()$$, '42501', null,
  'server-managed columns are not writable');
select throws_ok($$delete from public.profiles$$, '42501', null, 'clients cannot delete profiles');
select is(public.account_email_conflict(), false, 'no linking conflict for a unique email');

select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('avatars', '00000000-0000-4000-8000-00000000000b/x.webp')$$,
  '42501', null, 'cannot upload into another user''s avatar folder');

set local role anon;
select throws_ok($$select * from public.profiles$$, '42501', null, 'anonymous users cannot read profiles');

select * from finish();
rollback;
