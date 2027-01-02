-- ExLauncher: roles shown in the public profile, and the pixel star before the nick.
-- Players cannot change them; the owner does it in Supabase -> Table Editor -> profiles
-- (columns "roles" and "star"). Run after setup.sql.
alter table public.profiles
  add column if not exists roles text[] not null default '{Игрок}',
  add column if not exists star boolean not null default false;
