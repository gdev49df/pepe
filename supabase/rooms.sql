-- ExLauncher 2.0: where friends play, their rooms and the activity feed.
-- Supabase -> SQL Editor -> New query -> paste everything -> Run.
-- Run setup.sql first. This script can be run again at any time.

alter table public.profiles
  add column if not exists activity text check (char_length(activity) <= 80),
  add column if not exists room_code text check (room_code ~ '^[A-Z0-9]{8}$');
grant update (activity, room_code) on public.profiles to authenticated;

create table if not exists public.events (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  text text not null check (char_length(text) <= 100 and btrim(text) <> ''),
  created_at timestamptz not null default now()
);
create index if not exists events_user_idx on public.events (user_id, created_at desc);

-- Each player keeps only the last 30 events.
create or replace function public.trim_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.events where user_id = new.user_id and id not in (
    select id from public.events where user_id = new.user_id order by id desc limit 30
  );
  return new;
end;
$$;
revoke all on function public.trim_events() from public, anon, authenticated;
drop trigger if exists trim_events on public.events;
create trigger trim_events after insert on public.events
  for each row execute function public.trim_events();

alter table public.events enable row level security;
revoke all on public.events from anon, authenticated;
grant select on public.events to authenticated;
grant insert (text) on public.events to authenticated;

drop policy if exists "See events of me and my friends" on public.events;
create policy "See events of me and my friends" on public.events
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or exists (
      select 1 from public.friendships f
      where f.status = 'accepted'
        and ((f.sender_id = events.user_id and f.receiver_id = (select auth.uid()))
          or (f.receiver_id = events.user_id and f.sender_id = (select auth.uid())))
    )
  );

drop policy if exists "Write my events" on public.events;
create policy "Write my events" on public.events
  for insert to authenticated
  with check (user_id = (select auth.uid()));

select 'Готово: комнаты и лента включены' as result;
