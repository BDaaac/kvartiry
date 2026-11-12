-- Почасовая аренда: режим hourly, время начала и конца, цена за час у квартиры.
-- Запустить один раз: Supabase → SQL Editor → New query → Run.
alter table properties add column if not exists rate_hourly numeric(12,0);

alter table bookings add column if not exists start_time time;
alter table bookings add column if not exists end_time time;

alter table bookings drop constraint if exists bookings_mode_check;
alter table bookings add constraint bookings_mode_check check (mode in ('daily','monthly','hourly'));

alter table bookings drop constraint if exists dates_ok;
alter table bookings add constraint dates_ok check (
  check_out is null or
  (mode = 'hourly' and check_out + end_time > check_in + start_time) or
  (mode <> 'hourly' and check_out > check_in)
);

alter table bookings drop constraint if exists hourly_has_times;
alter table bookings add constraint hourly_has_times check (
  mode <> 'hourly' or (start_time is not null and end_time is not null and check_out is not null)
);

-- Пересечение теперь считаем по времени: посуточно — заезд в 14:00, выезд в 12:00,
-- почасово — по указанным часам. Так почасовую бронь можно поставить в день выезда/заезда.
alter table bookings drop constraint if exists no_overlap;
alter table bookings add constraint no_overlap exclude using gist (
  property_id with =,
  tsrange(check_in + coalesce(start_time, time '14:00'), check_out + coalesce(end_time, time '12:00'), '[)') with &&
) where (status <> 'cancelled');
