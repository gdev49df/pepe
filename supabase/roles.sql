-- ExLauncher: roles shown in the public profile.
-- Players cannot change them; the owner does it in Supabase -> Table Editor -> profiles
-- (column "roles"). Run after setup.sql.
alter table public.profiles
  add column if not exists roles text[] not null default '{Игрок}';
