-- Exclusive Launcher: friends and chat.
-- Supabase -> SQL Editor -> New query -> paste everything -> Run.
-- The script can be run again at any time; players and messages stay.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null check (username ~ '^[A-Za-z0-9_]{3,16}$'),
  friend_code text not null unique check (friend_code ~ '^[1-9][0-9]{9}$'),
  status text not null default 'offline' check (status in ('online', 'offline', 'playing')),
  playing_version text check (char_length(playing_version) <= 20),
  play_seconds bigint not null default 0, -- time in the game, gives the level
  avatar_version integer not null default 0, -- grows with every new picture
  updated_at timestamptz not null default now()
);
-- "Steve" and "steve" are the same player.
create unique index if not exists profiles_username_key on public.profiles (lower(username));

-- Own pictures. They are separate, so that status updates stay small.
create table if not exists public.avatars (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  image text not null check (
    char_length(image) <= 40000 and image ~ '^data:image/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$'
  )
);

create table if not exists public.friendships (
  id bigint generated always as identity primary key,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  receiver_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  check (sender_id <> receiver_id)
);
-- Only one request or friendship between two players, in either direction.
create unique index if not exists friendships_pair_key
  on public.friendships (least(sender_id, receiver_id), greatest(sender_id, receiver_id));
create index if not exists friendships_sender_idx on public.friendships (sender_id);
create index if not exists friendships_receiver_idx on public.friendships (receiver_id);

create table if not exists public.messages (
  id bigint generated always as identity primary key,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  receiver_id uuid not null references public.profiles (id) on delete cascade,
  content text not null check (char_length(content) <= 2000 and btrim(content) <> ''),
  created_at timestamptz not null default now()
);
create index if not exists messages_chat_idx on public.messages (sender_id, receiver_id, created_at desc);
create index if not exists messages_inbox_idx on public.messages (receiver_id, created_at desc);

-- ---------------------------------------------------------------------------
-- A profile with a friend code is made for every new account
-- ---------------------------------------------------------------------------

create or replace function public.make_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  code text;
begin
  loop
    code := (1000000000 + floor(random() * 9000000000))::bigint::text;
    exit when not exists (select 1 from public.profiles where friend_code = code);
  end loop;
  insert into public.profiles (id, username, friend_code)
  values (new.id, new.raw_user_meta_data ->> 'username', code);
  return new;
end;
$$;
revoke all on function public.make_profile() from public, anon, authenticated;

drop trigger if exists make_profile on auth.users;
create trigger make_profile after insert on auth.users
  for each row execute function public.make_profile();

-- The database writes the time, so a wrong clock on a computer does no harm.
-- It also counts the time in the game: the launcher reports once a minute.
create or replace function public.touch_profile()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.play_seconds := old.play_seconds;
  if old.status = 'playing' then
    new.play_seconds := old.play_seconds + least(extract(epoch from now() - old.updated_at), 150)::bigint;
  end if;
  return new;
end;
$$;

drop trigger if exists touch_profile on public.profiles;
create trigger touch_profile before update on public.profiles
  for each row execute function public.touch_profile();

create or replace function public.new_avatar()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles set avatar_version = avatar_version + 1 where id = new.user_id;
  return new;
end;
$$;
revoke all on function public.new_avatar() from public, anon, authenticated;

drop trigger if exists new_avatar on public.avatars;
create trigger new_avatar after insert or update on public.avatars
  for each row execute function public.new_avatar();

-- ---------------------------------------------------------------------------
-- Search by exact username or friend code; shows nothing but id and name
-- ---------------------------------------------------------------------------

create or replace function public.find_player(query text)
returns table (id uuid, username text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.username
  from public.profiles p
  where auth.uid() is not null
    and (p.friend_code = query or lower(p.username) = lower(query))
  order by (p.friend_code = query) desc
  limit 1;
$$;
revoke all on function public.find_player(text) from public, anon;
grant execute on function public.find_player(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Who may do what (Row Level Security)
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.avatars enable row level security;
alter table public.friendships enable row level security;
alter table public.messages enable row level security;

revoke all on public.profiles, public.avatars, public.friendships, public.messages from anon, authenticated;
grant select on public.profiles, public.avatars, public.friendships, public.messages to authenticated;
grant insert (user_id, image), update (user_id, image) on public.avatars to authenticated;
grant update (status, playing_version, updated_at) on public.profiles to authenticated;
grant insert (sender_id, receiver_id) on public.friendships to authenticated;
grant update (status) on public.friendships to authenticated;
grant delete on public.friendships to authenticated;
grant insert (sender_id, receiver_id, content) on public.messages to authenticated;

drop policy if exists "See myself, friends and requests" on public.profiles;
create policy "See myself, friends and requests" on public.profiles
  for select to authenticated
  using (
    id = (select auth.uid())
    or exists (
      select 1 from public.friendships f
      where (f.sender_id = profiles.id and f.receiver_id = (select auth.uid()))
         or (f.receiver_id = profiles.id and f.sender_id = (select auth.uid()))
    )
  );

drop policy if exists "Change my status" on public.profiles;
create policy "Change my status" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- Whoever may see a profile may see its picture.
drop policy if exists "See pictures" on public.avatars;
create policy "See pictures" on public.avatars
  for select to authenticated
  using (exists (select 1 from public.profiles p where p.id = avatars.user_id));

drop policy if exists "Add my picture" on public.avatars;
create policy "Add my picture" on public.avatars
  for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "Change my picture" on public.avatars;
create policy "Change my picture" on public.avatars
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "See my friendships" on public.friendships;
create policy "See my friendships" on public.friendships
  for select to authenticated
  using ((select auth.uid()) in (sender_id, receiver_id));

drop policy if exists "Send requests" on public.friendships;
create policy "Send requests" on public.friendships
  for insert to authenticated
  with check (sender_id = (select auth.uid()) and status = 'pending');

drop policy if exists "Accept requests" on public.friendships;
create policy "Accept requests" on public.friendships
  for update to authenticated
  using (receiver_id = (select auth.uid()) and status = 'pending')
  with check (receiver_id = (select auth.uid()) and status = 'accepted');

drop policy if exists "Decline, cancel or unfriend" on public.friendships;
create policy "Decline, cancel or unfriend" on public.friendships
  for delete to authenticated
  using ((select auth.uid()) in (sender_id, receiver_id));

drop policy if exists "Read my messages" on public.messages;
create policy "Read my messages" on public.messages
  for select to authenticated
  using ((select auth.uid()) in (sender_id, receiver_id));

drop policy if exists "Write to friends" on public.messages;
create policy "Write to friends" on public.messages
  for insert to authenticated
  with check (
    sender_id = (select auth.uid())
    and exists (
      select 1 from public.friendships f
      where f.status = 'accepted'
        and ((f.sender_id = messages.sender_id and f.receiver_id = messages.receiver_id)
          or (f.sender_id = messages.receiver_id and f.receiver_id = messages.sender_id))
    )
  );

-- ---------------------------------------------------------------------------
-- Live updates in the launcher (Supabase Realtime)
-- ---------------------------------------------------------------------------

do $$
declare
  name text;
begin
  foreach name in array array['profiles', 'friendships', 'messages'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = name
    ) then
      execute format('alter publication supabase_realtime add table public.%I', name);
    end if;
  end loop;
end;
$$;

select 'Готово: друзья и чат настроены' as result;
