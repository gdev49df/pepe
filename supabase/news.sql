-- ExLauncher: news on the home page. Everyone can read, only the owner writes:
-- Supabase -> Table Editor -> news -> Insert row (tag, title, body, image_url, link).
create table if not exists public.news (
  id bigint generated always as identity primary key,
  tag text not null default 'Обновление',
  title text not null,
  body text not null default '',
  image_url text,
  link text,
  created_at timestamptz not null default now()
);
alter table public.news enable row level security;
revoke all on public.news from anon, authenticated;
grant select on public.news to anon, authenticated;
drop policy if exists "news are public" on public.news;
create policy "news are public" on public.news for select to anon, authenticated using (true);
