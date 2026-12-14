-- Caché persistente de snapshot para ActiveCard MCP (aislada por RLS).
-- No modifica activecard_sync, activecard_commit ni el bucket activecard-private.
create table if not exists public.activecard_mcp_cache (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null check (revision between 0 and 9007199254740991),
  document jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.activecard_mcp_cache enable row level security;
revoke all on public.activecard_mcp_cache from public, anon, authenticated;
grant select, insert, update on public.activecard_mcp_cache to authenticated;

create policy activecard_mcp_cache_select on public.activecard_mcp_cache
  for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.activecard_access()));

create policy activecard_mcp_cache_insert on public.activecard_mcp_cache
  for insert to authenticated
  with check (owner_id = (select auth.uid()) and (select public.activecard_access()));

create policy activecard_mcp_cache_update on public.activecard_mcp_cache
  for update to authenticated
  using (owner_id = (select auth.uid()) and (select public.activecard_access()))
  with check (owner_id = (select auth.uid()) and (select public.activecard_access()));
