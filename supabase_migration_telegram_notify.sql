-- =====================================================================
-- Migration: post every new delivery record to the team Telegram group
--   * submissions.tg_notified_at — when the record was announced (null = not yet)
--   * existing records are marked as already announced (no flood of old records)
--   * submissions.source — 'upload' for rows from a file upload (these are NOT announced)
--   * after an INSERT on submissions that contains a non-upload record, the database
--     calls the Edge Function "notify" (via pg_net); the function sends the message.
-- Safe to re-run. Run in Supabase: SQL Editor -> New query -> paste all -> Run.
-- =====================================================================

create extension if not exists pg_net;

alter table public.submissions add column if not exists tg_notified_at timestamptz;
alter table public.submissions add column if not exists source text;
update public.submissions set tg_notified_at = coalesce(created_at, now())
 where tg_notified_at is null;

create or replace function public.notify_new_submissions()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- File uploads are not announced.
  if not exists (select 1 from new_rows where coalesce(source, '') <> 'upload') then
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

drop trigger if exists trg_submissions_notify on public.submissions;
create trigger trg_submissions_notify
  after insert on public.submissions
  referencing new table as new_rows
  for each statement execute function public.notify_new_submissions();
