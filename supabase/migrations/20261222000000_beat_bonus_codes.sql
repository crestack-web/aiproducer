-- DB-backed beat bonus promo codes.
-- Replaces the hardcoded MAJNUN coupon: codes are looked up at signup
-- and grant bonus_beats extra free beat generations.

create table if not exists public.beat_bonus_codes (
  code text primary key,
  bonus_beats integer not null check (bonus_beats > 0),
  active boolean not null default true,
  note text,
  created_at timestamptz not null default now()
);

-- Seed the historical MAJNUN coupon (2 extra free beats).
insert into public.beat_bonus_codes (code, bonus_beats)
values ('MAJNUN', 2)
on conflict (code) do update
  set bonus_beats = excluded.bonus_beats,
      active = true;

alter table public.beat_bonus_codes enable row level security;

-- Writes only via service role (API); no insert/update policies for authenticated.
