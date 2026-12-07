-- CreativeRush AI — API Tokens for Hosted MCP Server, CLI, and External Agents
-- Stores only SHA-256 hex digests of `cr_live_...` tokens (never raw tokens).

begin;

create table if not exists public.api_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default 'Default MCP / CLI Token',
  token_prefix text not null,
  token_hash text not null unique,
  scopes text[] not null default array['mcp', 'cli', 'ads'],
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_api_tokens_user_created
  on public.api_tokens (user_id, created_at desc);

create index if not exists idx_api_tokens_active_hash
  on public.api_tokens (token_hash)
  where revoked_at is null;

alter table public.api_tokens enable row level security;

drop policy if exists api_tokens_select_own on public.api_tokens;
create policy api_tokens_select_own
  on public.api_tokens
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists api_tokens_revoke_own on public.api_tokens;
create policy api_tokens_revoke_own
  on public.api_tokens
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

revoke all on table public.api_tokens from public, anon;
grant select, update (revoked_at) on table public.api_tokens to authenticated;
grant all on table public.api_tokens to service_role;

commit;
