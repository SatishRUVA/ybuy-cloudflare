-- Run against PostgreSQL as a superuser so the safeupdate module can be loaded.
begin;
load 'safeupdate';
do $$
declare
  result jsonb;
begin
  result := public.config_validate(jsonb_build_object('ai_draft_model', 'google/gemini-3.1-flash-lite'));
  if result->>'ok' <> 'true' then raise exception 'valid configuration rejected: %', result; end if;
  result := public.config_validate(jsonb_build_object('ai_draft_model', 'google/gemini-3.1-flash-lite'));
  if result->>'ok' <> 'true' then raise exception 'repeat validation rejected: %', result; end if;
  result := public.config_validate(jsonb_build_object('ai_draft_model', ''));
  if result->>'code' <> 'validation_failed' then raise exception 'invalid value accepted: %', result; end if;
end $$;
rollback;
