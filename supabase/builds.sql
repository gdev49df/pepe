-- ExLauncher: builds sent to a friend in the chat. Run after setup.sql.
create table if not exists public.shared_builds (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 64),
  manifest jsonb not null check (pg_column_size(manifest) < 200000),
  created_at timestamptz not null default now()
);
alter table public.shared_builds enable row level security;
revoke all on public.shared_builds from anon, authenticated;
grant select on public.shared_builds to authenticated;
grant insert (name, manifest) on public.shared_builds to authenticated;
drop policy if exists "share own build" on public.shared_builds;
create policy "share own build" on public.shared_builds for insert to authenticated with check (owner = auth.uid());
-- A shared build can be read by its owner and by whoever got it in a message.
drop policy if exists "read builds sent to me" on public.shared_builds;
create policy "read builds sent to me" on public.shared_builds for select to authenticated using (
  owner = auth.uid() or exists (
    select 1 from public.messages m
    where m.receiver_id = auth.uid() and m.sender_id = shared_builds.owner
      and m.content like '%[build:' || shared_builds.id::text || ']'
  )
);
