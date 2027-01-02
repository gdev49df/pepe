-- ExLauncher: promo codes. A code gives roubles, once for every account.
-- The owner adds codes in Supabase -> Table Editor -> promo_codes:
--   code      what the player types (letter case does not matter)
--   roubles   how much it gives
--   max_uses  how many players can use it, empty = everyone
--   expires_at  the last moment, empty = always
create table if not exists public.promo_codes (
  code text primary key check (code ~ '^[A-Za-zА-Яа-яЁё0-9_-]{4,32}$'),
  roubles integer not null check (roubles between 1 and 100000),
  max_uses integer check (max_uses > 0),
  expires_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists promo_codes_upper_idx on public.promo_codes (upper(code));

create table if not exists public.promo_uses (
  code text not null references public.promo_codes (code) on delete cascade on update cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  used_at timestamptz not null default now(),
  primary key (code, user_id)
);
create index if not exists promo_uses_user_idx on public.promo_uses (user_id);

-- Wrong codes are counted, so that nobody can guess them one after another.
create table if not exists public.promo_misses (
  user_id uuid not null references public.profiles (id) on delete cascade,
  at timestamptz not null default now()
);
create index if not exists promo_misses_user_idx on public.promo_misses (user_id, at);

alter table public.promo_codes enable row level security;
alter table public.promo_uses enable row level security;
alter table public.promo_misses enable row level security;
revoke all on public.promo_codes, public.promo_uses, public.promo_misses from anon, authenticated;

create or replace function public.promo_redeem(promo text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c public.promo_codes;
  who uuid := auth.uid();
begin
  if who is null then raise exception 'bad request'; end if;
  perform pg_advisory_xact_lock(hashtext(who::text));
  if (select count(*) from public.promo_misses where user_id = who and at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'Слишком много попыток. Попробуйте через час.');
  end if;
  select * into c from public.promo_codes where upper(code) = upper(trim(promo)) for update;
  if not found then
    insert into public.promo_misses (user_id) values (who);
    return jsonb_build_object('error', 'Такого промокода нет.');
  end if;
  if c.expires_at < now() then return jsonb_build_object('error', 'Срок промокода закончился.'); end if;
  if exists (select 1 from public.promo_uses where code = c.code and user_id = who) then
    return jsonb_build_object('error', 'Вы уже использовали этот промокод.');
  end if;
  if (select count(*) from public.promo_uses where code = c.code) >= c.max_uses then
    return jsonb_build_object('error', 'Промокод уже разобрали.');
  end if;
  insert into public.promo_uses (code, user_id) values (c.code, who);
  return jsonb_build_object('roubles', c.roubles);
end;
$$;
revoke all on function public.promo_redeem(text) from public, anon, authenticated;
grant execute on function public.promo_redeem(text) to authenticated;
