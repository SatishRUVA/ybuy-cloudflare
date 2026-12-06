#!/usr/bin/env node
// Generate a new migration after updating disposable-email-domains; never overwrite an applied migration.
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { domainToASCII } from "node:url";

const require = createRequire(import.meta.url);
const target = process.argv[2];
if (!target || !/^supabase[\\/]+migrations[\\/]+\d{14}_[a-z0-9_]+\.sql$/.test(target)) {
  throw new Error("Provide a new migration path under supabase\\migrations.");
}
const normalise = (values) => [...new Set(values.map((value) => {
  const domain = domainToASCII(value.toLowerCase());
  if (!domain || !/^[a-z0-9.-]+$/.test(domain)) throw new Error(`Invalid domain: ${value}`);
  return domain;
}))].sort();
const domains = normalise(require("disposable-email-domains"));
const wildcards = normalise(require("disposable-email-domains/wildcard.json"));
const version = require("disposable-email-domains/package.json").version;
const sql = `-- Generated from disposable-email-domains ${version} (MIT), https://github.com/ivolo/disposable-email-domains.
-- Source license: https://github.com/ivolo/disposable-email-domains/blob/master/Readme.md#license
-- Regenerate as a NEW migration with scripts/auth/generate-disposable-domains.mjs.
create table if not exists public.disposable_email_domain_lists (
  id boolean primary key default true check (id),
  exact_domains text not null,
  wildcard_domains text not null
);
alter table public.disposable_email_domain_lists enable row level security;
revoke all on public.disposable_email_domain_lists from public, anon, authenticated;
insert into public.disposable_email_domain_lists (id, exact_domains, wildcard_domains)
values (true, $exact$
${domains.join("\n")}
$exact$, $wildcard$
${wildcards.join("\n")}
$wildcard$)
on conflict (id) do update set exact_domains = excluded.exact_domains,
  wildcard_domains = excluded.wildcard_domains;

create or replace function public.hook_block_disposable_email(event jsonb)
returns jsonb language sql stable security definer set search_path = '' as $$
  with address as (
    select lower(split_part(event -> 'user' ->> 'email', '@', 2)) as domain
  )
  select case when exists (
    select 1 from public.disposable_email_domain_lists l, address a
    where a.domain <> '' and (
      strpos(l.exact_domains, E'\\n' || a.domain || E'\\n') > 0
      or exists (
        select 1 from unnest(string_to_array(l.wildcard_domains, E'\\n')) w(domain)
        where w.domain <> '' and (a.domain = w.domain or right(a.domain, length(w.domain) + 1) = '.' || w.domain)
      )
    )
  ) then jsonb_build_object('error', jsonb_build_object(
    'http_code', 400, 'message', 'Please use a permanent email address.'
  )) else '{}'::jsonb end;
$$;
revoke all on function public.hook_block_disposable_email(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_block_disposable_email(jsonb) to supabase_auth_admin;
`;
writeFileSync(target, sql, { flag: "wx" });
console.log(`Generated ${target} from ${domains.length} domains and ${wildcards.length} wildcard domains.`);
