-- ExLauncher: the battle pass, free and paid.
-- Run setup.sql and rooms.sql first. This script can be run again at any time.
-- Experience, rewards and purchases are kept here, so a player cannot forge them.

create table if not exists public.pass_seasons (
  id integer primary key,
  name text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  price numeric(10, 2) not null check (price > 0), -- roubles
  level_xp integer not null default 1000,
  levels integer not null default 30
);

create table if not exists public.pass_rewards (
  season integer not null references public.pass_seasons (id) on delete cascade,
  level integer not null,
  premium boolean not null,
  kind text not null check (kind in ('roubles', 'frame', 'color', 'title', 'button')),
  item text not null,
  name text not null,
  amount integer not null default 0,
  primary key (season, level, premium)
);

create table if not exists public.pass_progress (
  user_id uuid not null references public.profiles (id) on delete cascade,
  season integer not null references public.pass_seasons (id) on delete cascade,
  xp integer not null default 0,
  premium boolean not null default false,
  primary key (user_id, season)
);

-- What was done today. A day begins at midnight in Astana.
create table if not exists public.pass_days (
  user_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  seconds integer not null default 0,
  together integer not null default 0,
  wrote boolean not null default false,
  primary key (user_id, day)
);

create table if not exists public.pass_claims (
  user_id uuid not null references public.profiles (id) on delete cascade,
  season integer not null,
  level integer not null,
  premium boolean not null,
  claimed_at timestamptz not null default now(),
  primary key (user_id, season, level, premium),
  foreign key (season, level, premium) references public.pass_rewards (season, level, premium) on delete cascade
);

create table if not exists public.pass_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  season integer not null references public.pass_seasons (id),
  amount numeric(10, 2) not null,
  status text not null default 'new' check (status in ('new', 'paid', 'closed', 'refunded')),
  pay_url text,
  created_at timestamptz not null default now()
);
create index if not exists pass_orders_user_idx on public.pass_orders (user_id, created_at desc);
create index if not exists pass_orders_season_idx on public.pass_orders (season);
create index if not exists pass_progress_season_idx on public.pass_progress (season);
create index if not exists pass_claims_reward_idx on public.pass_claims (season, level, premium);

-- Nobody reads or writes these tables directly, only through the functions below.
alter table public.pass_seasons enable row level security;
alter table public.pass_rewards enable row level security;
alter table public.pass_progress enable row level security;
alter table public.pass_days enable row level security;
alter table public.pass_claims enable row level security;
alter table public.pass_orders enable row level security;
revoke all on public.pass_seasons, public.pass_rewards, public.pass_progress, public.pass_days, public.pass_claims, public.pass_orders from anon, authenticated;

-- What a player wears; friends see it. Only pass_equip changes these columns.
alter table public.profiles
  add column if not exists frame text,
  add column if not exists name_color text,
  add column if not exists title text,
  add column if not exists launch_skin text,
  add column if not exists badge text;

insert into public.pass_seasons (id, name, starts_at, ends_at, price)
values (1, 'Зима', '2027-01-01 00:00+05', '2027-03-01 00:00+05', 299)
on conflict (id) do nothing;

alter table public.pass_rewards drop constraint if exists pass_rewards_kind_check;
alter table public.pass_rewards add constraint pass_rewards_kind_check check (kind in ('roubles', 'frame', 'color', 'title', 'button', 'badge'));

insert into public.pass_rewards (season, level, premium, kind, item, name, amount) values
  (1,1,false,'title','newcomer','Новичок зимы',0),
  (1,3,false,'badge','snowflake','Снежинка',0),
  (1,5,false,'title','icebreaker','Ледокол',0),
  (1,6,false,'color','frost','Иней',0),
  (1,9,false,'badge','apple','Яблоко',0),
  (1,10,false,'color','sky','Небо',0),
  (1,12,false,'frame','snow','Снежинка',0),
  (1,15,false,'badge','pickaxe','Кирка',0),
  (1,17,false,'title','polar','Полярник',0),
  (1,18,false,'title','villager','Снежный житель',0),
  (1,21,false,'color','rose','Роза',0),
  (1,23,false,'badge','heart','Сердце',0),
  (1,24,false,'button','ice','Лёд',0),
  (1,27,false,'frame','oak','Дубовая',0),
  (1,29,false,'title','legend','Легенда севера',0),
  (1,30,false,'frame','veteran','Ветеран зимы',0),
  (1,1,true,'frame','icy','Ледяная',0),
  (1,2,true,'badge','sword','Меч',0),
  (1,3,true,'color','turquoise','Бирюза',0),
  (1,4,true,'button','frostbite','Мороз',0),
  (1,5,true,'badge','potion','Зелье',0),
  (1,6,true,'color','sunset','Закат',0),
  (1,7,true,'frame','pine','Хвойная',0),
  (1,8,true,'badge','bomb','Динамит',0),
  (1,9,true,'color','mint','Мята',0),
  (1,10,true,'button','aurora','Северное сияние',0),
  (1,11,true,'badge','ghost','Призрак',0),
  (1,12,true,'frame','garland','Гирлянда',0),
  (1,13,true,'color','lavender','Лаванда',0),
  (1,14,true,'badge','diamond','Алмаз',0),
  (1,15,true,'frame','crystal','Кристалл',0),
  (1,16,true,'color','lava','Лава',0),
  (1,17,true,'button','ember','Уголёк',0),
  (1,18,true,'badge','fire','Огонь',0),
  (1,19,true,'color','gold','Золото',0),
  (1,20,true,'frame','glow','Сияние',0),
  (1,21,true,'badge','crown','Корона',0),
  (1,22,true,'button','gold','Золото',0),
  (1,23,true,'color','neon','Неон',0),
  (1,24,true,'frame','stars','Звёздная ночь',0),
  (1,25,true,'badge','skull','Череп',0),
  (1,26,true,'color','aurora','Северное сияние',0),
  (1,27,true,'button','night','Звёздная ночь',0),
  (1,28,true,'frame','flame','Пламя',0),
  (1,29,true,'color','rainbow','Радуга',0),
  (1,30,true,'frame','crown','Корона зимы',0)
on conflict (season, level, premium) do update set kind = excluded.kind, item = excluded.item, name = excluded.name, amount = excluded.amount;

-- ---------------------------------------------------------------------------
-- Experience
-- ---------------------------------------------------------------------------

create or replace function public.pass_today() returns date
language sql stable set search_path = ''
as $$ select (now() at time zone 'Asia/Almaty')::date $$;

create or replace function public.pass_add(who uuid, points integer) returns void
language sql security definer set search_path = ''
as $$
  insert into public.pass_progress as p (user_id, season, xp)
  select who, s.id, points from public.pass_seasons s where now() >= s.starts_at and now() < s.ends_at
  on conflict (user_id, season) do update set xp = p.xp + excluded.xp;
$$;

-- The database itself counts the time in the game (touch_profile), so the
-- experience grows no faster than the clock: 10 points a minute, 3 hours a day.
create or replace function public.pass_played() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  passed integer := new.play_seconds - old.play_seconds;
  day_row public.pass_days;
  counted integer;
  with_friend boolean;
  points integer;
begin
  if passed <= 0 then return null; end if;
  insert into public.pass_days (user_id, day) values (new.id, public.pass_today()) on conflict do nothing;
  select * into day_row from public.pass_days where user_id = new.id and day = public.pass_today() for update;
  with_friend := exists (
    select 1 from public.friendships f
    join public.profiles p on p.id = case when f.sender_id = new.id then f.receiver_id else f.sender_id end
    where f.status = 'accepted' and new.id in (f.sender_id, f.receiver_id)
      and p.status = 'playing' and p.updated_at > now() - interval '150 seconds'
  );
  counted := least(passed, greatest(10800 - day_row.seconds, 0));
  points := counted / 6;
  if day_row.seconds < 1800 and day_row.seconds + passed >= 1800 then points := points + 300; end if;
  if with_friend and day_row.together < 900 and day_row.together + passed >= 900 then points := points + 200; end if;
  update public.pass_days
    set seconds = seconds + passed, together = together + case when with_friend then passed else 0 end
    where user_id = new.id and day = day_row.day;
  if points > 0 then perform public.pass_add(new.id, points); end if;
  return null;
exception when others then
  raise warning 'pass_played: %', sqlerrm; -- the status must be saved anyway
  return null;
end;
$$;

create or replace function public.pass_wrote() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  first_today boolean;
begin
  insert into public.pass_days as d (user_id, day, wrote) values (new.sender_id, public.pass_today(), true)
  on conflict (user_id, day) do update set wrote = true where not d.wrote;
  first_today := found;
  if first_today then perform public.pass_add(new.sender_id, 100); end if;
  return null;
exception when others then
  raise warning 'pass_wrote: %', sqlerrm;
  return null;
end;
$$;

drop trigger if exists pass_played on public.profiles;
create trigger pass_played after update on public.profiles for each row
  when (new.play_seconds > old.play_seconds) execute function public.pass_played();
drop trigger if exists pass_wrote on public.messages;
create trigger pass_wrote after insert on public.messages for each row execute function public.pass_wrote();

-- ---------------------------------------------------------------------------
-- What the launcher asks for
-- ---------------------------------------------------------------------------

create or replace function public.pass_state() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'season', s.id, 'name', s.name, 'ends_at', s.ends_at, 'active', now() < s.ends_at,
    'price', s.price, 'level_xp', s.level_xp, 'levels', s.levels,
    'xp', coalesce(p.xp, 0), 'premium', coalesce(p.premium, false),
    'today', jsonb_build_object('seconds', coalesce(d.seconds, 0), 'together', coalesce(d.together, 0), 'wrote', coalesce(d.wrote, false)),
    'rewards', (select jsonb_agg(jsonb_build_object('level', r.level, 'premium', r.premium, 'kind', r.kind, 'item', r.item, 'name', r.name) order by r.level, r.premium)
                from public.pass_rewards r where r.season = s.id),
    'claims', (select coalesce(jsonb_agg(jsonb_build_array(c.level, c.premium)), '[]') from public.pass_claims c where c.season = s.id and c.user_id = auth.uid()),
    'owned', (select coalesce(jsonb_agg(distinct jsonb_build_object('kind', r.kind, 'item', r.item, 'name', r.name)), '[]')
              from public.pass_claims c join public.pass_rewards r using (season, level, premium)
              where c.user_id = auth.uid() and r.kind <> 'roubles')
  )
  from public.pass_seasons s
  left join public.pass_progress p on p.season = s.id and p.user_id = auth.uid()
  left join public.pass_days d on d.user_id = auth.uid() and d.day = public.pass_today()
  where auth.uid() is not null and s.starts_at <= now()
  order by s.starts_at desc limit 1;
$$;

-- Takes every reward that is ready; returns the roubles that were among them.
create or replace function public.pass_claim() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  won integer;
begin
  with ready as (
    select r.* from public.pass_progress p
    join public.pass_seasons s on s.id = p.season
    join public.pass_rewards r on r.season = p.season and r.level <= p.xp / s.level_xp and (p.premium or not r.premium)
    where p.user_id = auth.uid()
      and p.season = (select id from public.pass_seasons where starts_at <= now() order by starts_at desc limit 1)
  ), taken as (
    insert into public.pass_claims (user_id, season, level, premium)
    select auth.uid(), season, level, premium from ready
    on conflict do nothing returning season, level, premium
  )
  select coalesce(sum(r.amount), 0) into won from taken join ready r using (season, level, premium);
  return won;
end;
$$;

-- Puts on an owned item; an empty item takes it off.
create or replace function public.pass_equip(what text, which text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  value text := null;
begin
  if auth.uid() is null or what not in ('frame', 'color', 'title', 'button', 'badge') then raise exception 'bad request'; end if;
  if coalesce(which, '') <> '' then
    -- Titles are stored as text, so that every launcher version can show them.
    select case when r.kind = 'title' then r.name else r.item end into value
    from public.pass_claims c join public.pass_rewards r using (season, level, premium)
    where c.user_id = auth.uid() and r.kind = what and r.item = which limit 1;
    if value is null then raise exception 'not owned'; end if;
  end if;
  update public.profiles set
    frame = case when what = 'frame' then value else frame end,
    name_color = case when what = 'color' then value else name_color end,
    title = case when what = 'title' then value else title end,
    launch_skin = case when what = 'button' then value else launch_skin end,
    badge = case when what = 'badge' then value else badge end
  where id = auth.uid();
end;
$$;

-- A report of the payment service, called only by the "pass" Edge Function.
-- The same report may come many times and in any order.
create or replace function public.pass_payment(order_id uuid, new_status text, paid_amount numeric) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  o public.pass_orders;
begin
  select * into o from public.pass_orders where id = order_id for update;
  if not found then return false; end if;
  if new_status in ('refunded', 'chargeback') then
    update public.pass_orders set status = 'refunded' where id = o.id;
    if o.status = 'paid' and not exists (select 1 from public.pass_orders where user_id = o.user_id and season = o.season and status = 'paid') then
      update public.pass_progress set premium = false where user_id = o.user_id and season = o.season;
      delete from public.pass_claims where user_id = o.user_id and season = o.season and premium;
      update public.profiles p set
        frame = case when p.frame in (select item from public.pass_rewards where season = o.season and premium and kind = 'frame') then null else frame end,
        name_color = case when p.name_color in (select item from public.pass_rewards where season = o.season and premium and kind = 'color') then null else name_color end,
        title = case when p.title in (select name from public.pass_rewards where season = o.season and premium and kind = 'title') then null else title end,
        launch_skin = case when p.launch_skin in (select item from public.pass_rewards where season = o.season and premium and kind = 'button') then null else launch_skin end,
        badge = case when p.badge in (select item from public.pass_rewards where season = o.season and premium and kind = 'badge') then null else badge end
      where id = o.user_id;
    end if;
  elsif new_status = 'paid' and o.status in ('new', 'closed') and paid_amount = o.amount then
    update public.pass_orders set status = 'paid' where id = o.id;
    insert into public.pass_progress (user_id, season, premium) values (o.user_id, o.season, true)
    on conflict (user_id, season) do update set premium = true;
  elsif new_status in ('expired', 'canceled') and o.status = 'new' then
    update public.pass_orders set status = 'closed' where id = o.id;
  end if;
  return true;
end;
$$;

revoke all on function public.pass_today(), public.pass_add(uuid, integer), public.pass_played(), public.pass_wrote(),
  public.pass_state(), public.pass_claim(), public.pass_equip(text, text), public.pass_payment(uuid, text, numeric) from public, anon, authenticated;
grant execute on function public.pass_state(), public.pass_claim(), public.pass_equip(text, text) to authenticated;
grant execute on function public.pass_payment(uuid, text, numeric) to service_role;
grant select, insert, update on public.pass_orders to service_role;
grant select on public.pass_seasons, public.pass_progress to service_role;
