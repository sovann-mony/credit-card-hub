-- =====================================================================
-- Migration: Staff Information (Settings) + auto-fill on the Submit form
--   * staff_info: one row per staff — Staff ID, name, position, branch code, unit
--     (gender, joining date and phone in the source file are NOT stored)
--   * signed-in users can read it; only admins can change it;
--     the mini app reads it through the tg Edge Function (members only)
-- Safe to re-run.
-- Run in Supabase: SQL Editor -> New query -> paste all -> Run.
-- =====================================================================

create table if not exists public.staff_info (
  staff_id    text primary key check (staff_id ~ '^\d+$'),
  full_name   text not null,
  position    text,
  branch_code text,
  unit        text,
  active      boolean not null default true,
  created_at  timestamptz default now(),
  updated_at  timestamptz default now()
);
alter table public.staff_info enable row level security;
drop policy if exists si_read  on public.staff_info;
create policy si_read  on public.staff_info for select to authenticated using (true);
drop policy if exists si_write on public.staff_info;
create policy si_write on public.staff_info for all to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');

create or replace function public.staff_info_touch()
returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists trg_staff_info_touch on public.staff_info;
create trigger trg_staff_info_touch before update on public.staff_info
  for each row execute function public.staff_info_touch();

-- Staff are added in the app: Settings -> Staff Information -> Upload file
-- (the staff list is personal data, so it is NOT kept in this file or on GitHub).
