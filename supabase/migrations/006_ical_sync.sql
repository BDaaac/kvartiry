-- Синхронизация с Airbnb и Booking.com через iCal-ссылки.
-- Запустить один раз: Supabase → SQL Editor → New query → Run.

-- Ссылки на календари площадок (своя для каждой квартиры и площадки)
create table if not exists ical_feeds (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  property_id  uuid not null references properties on delete cascade,
  source       text not null default 'airbnb',   -- airbnb | booking | other
  url          text not null,
  last_sync    timestamptz,                       -- когда последний раз забрали календарь
  last_error   text,                              -- что пошло не так (или пересечения дат)
  created_at   timestamptz not null default now()
);

alter table ical_feeds enable row level security;
drop policy if exists own_rows on ical_feeds;
create policy own_rows on ical_feeds for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Брони, пришедшие с площадки: из какой ссылки и под каким номером события
alter table bookings add column if not exists feed_id uuid references ical_feeds on delete set null;
alter table bookings add column if not exists external_uid text;
create unique index if not exists bookings_feed_uid on bookings (feed_id, external_uid) where feed_id is not null;
