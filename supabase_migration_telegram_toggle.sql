-- =====================================================================
-- Migration: admin ON/OFF switch for the Telegram group alerts
--   * app_settings table (key/value); everyone signed in can read it,
--     only admins can change it.
--   * key 'tg_notify' = {"enabled": true|false}  (starts ON)
--   * while OFF, new records are marked as handled, so switching back ON
--     never posts records that came in while it was OFF.
-- Requires supabase_migration_telegram_notify.sql (run before).
-- Safe to re-run. Run in Supabase: SQL Editor -> New query -> paste all -> Run.
-- =====================================================================

create table if not exists public.app_settings (
  key        text primary key,
  value      jsonb not null default '{}'::jsonb,
  updated_at timestamptz default now(),
  updated_by uuid references auth.users(id)
);
alter table public.app_settings enable row level security;
drop policy if exists s_read  on public.app_settings;
create policy s_read  on public.app_settings for select to authenticated using (true);
drop policy if exists s_write on public.app_settings;
create policy s_write on public.app_settings for all to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');

insert into public.app_settings (key, value) values ('tg_notify', '{"enabled": true}')
on conflict (key) do nothing;

-- stamp who/when on every change
create or replace function public.app_settings_touch()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
drop trigger if exists trg_app_settings_touch on public.app_settings;
create trigger trg_app_settings_touch before insert or update on public.app_settings
  for each row execute function public.app_settings_touch();

-- the alert trigger now respects the switch
create or replace function public.notify_new_submissions()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- File uploads are not announced.
  if not exists (select 1 from new_rows where coalesce(source, '') <> 'upload') then
    return null;
  end if;
  -- Alerts switched OFF by an admin: mark these records as handled and stop.
  if coalesce((select (value->>'enabled')::boolean from public.app_settings where key = 'tg_notify'), true) is false then
    update public.submissions set tg_notified_at = now()
     where id in (select id from new_rows) and tg_notified_at is null;
    return null;
  end if;
  -- Fire-and-forget: never blocks or fails the insert, even if Telegram is down.
  perform net.http_post(
    url     := 'https://jfhqsxfkujbqqjwgmrff.supabase.co/functions/v1/notify',
    body    := '{}'::jsonb,
    headers := '{"Content-Type":"application/json"}'::jsonb,
    timeout_milliseconds := 2000
  );
  return null;
exception when others then
  return null;
end $$;
