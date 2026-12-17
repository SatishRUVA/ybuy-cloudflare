-- Owner decision (2026-12-17): staff who sign in with Google skip YBuy's authenticator step and
-- rely on their Google account's own 2-step verification. Email-code sign-ins still need the
-- authenticator (AAL2). "Google" is proven by the signed access token (amr method 'oauth') plus a
-- Google identity on the account; staff Google sign-in is the only OAuth flow YBuy offers.

create function public.staff_google_session() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
           select 1 from jsonb_array_elements(
             case when jsonb_typeof(public.staff_claims() -> 'amr') = 'array'
                  then public.staff_claims() -> 'amr' else '[]'::jsonb end) m
            where m ->> 'method' = 'oauth')
     and exists (select 1 from auth.identities i where i.user_id = auth.uid() and i.provider = 'google');
$$;

-- A staff session is strong enough when it passed the authenticator (AAL2) or came from Google.
create function public.staff_strong_session() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.staff_claims() ->> 'aal', '') = 'aal2' or public.staff_google_session();
$$;
revoke all on function public.staff_google_session(), public.staff_strong_session() from public, anon;
grant execute on function public.staff_google_session(), public.staff_strong_session() to authenticated;

-- Patch the four checks from 20261225120000_admin_foundation.sql (applied; never edited).
do $$
declare
  src text := replace(pg_get_functiondef('public.is_staff()'::regprocedure), E'\r\n', E'\n');
  old_ text := 'coalesce(public.staff_claims() ->> ''aal'', '''') = ''aal2''';
begin
  if position(old_ in src) = 0 then raise exception 'public.is_staff(): check not found'; end if;
  execute replace(src, old_, 'public.staff_strong_session()');
end $$;
do $$
declare
  src text := replace(pg_get_functiondef('public.staff_assert(boolean,text,text)'::regprocedure), E'\r\n', E'\n');
  old_ text := 'coalesce(claims ->> ''aal'', '''') <> ''aal2''';
begin
  if position(old_ in src) = 0 then raise exception 'public.staff_assert(boolean,text,text): check not found'; end if;
  execute replace(src, old_, 'not public.staff_strong_session()');
end $$;
do $$
declare
  src text := replace(pg_get_functiondef('public.staff_record_sign_in(text)'::regprocedure), E'\r\n', E'\n');
  old_ text := 'coalesce(claims ->> ''aal'', '''') <> ''aal2''';
begin
  if position(old_ in src) = 0 then raise exception 'public.staff_record_sign_in(text): check not found'; end if;
  execute replace(src, old_, 'not public.staff_strong_session()');
end $$;
-- "Confirm it is you" for money and settings: a recent authenticator code, or a recent Google sign-in.
do $$
declare
  src text := replace(pg_get_functiondef('public.staff_reauth_ok()'::regprocedure), E'\r\n', E'\n');
  old_ text := 'select bool_or((m ->> ''method'') = ''totp''';
begin
  if position(old_ in src) = 0 then raise exception 'public.staff_reauth_ok(): check not found'; end if;
  execute replace(src, old_, 'select bool_or(((m ->> ''method'') = ''totp'' or (m ->> ''method'') = ''oauth'' and public.staff_google_session())');
end $$;
