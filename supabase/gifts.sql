-- ExLauncher: gifts given by the owner, on top of the daily one.
-- To give a player one more gift: Supabase -> Table Editor -> gift_grants,
-- or in the SQL Editor:
--   insert into public.gift_grants (user_id, amount) select id, 1 from public.profiles where username = 'NICK'
--   on conflict (user_id) do update set amount = public.gift_grants.amount + 1;
create table if not exists public.gift_grants (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  amount integer not null default 1 check (amount >= 0)
);
alter table public.gift_grants enable row level security;
revoke all on public.gift_grants from anon, authenticated;

create or replace function public.gift_pending() returns integer
language sql stable security definer set search_path = ''
as $$ select coalesce((select amount from public.gift_grants where user_id = auth.uid()), 0) $$;

create or replace function public.gift_take() returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  update public.gift_grants set amount = amount - 1 where user_id = auth.uid() and amount > 0;
  return found;
end;
$$;
revoke all on function public.gift_pending(), public.gift_take() from public, anon, authenticated;
grant execute on function public.gift_pending(), public.gift_take() to authenticated;
