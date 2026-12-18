-- =====================================================================
-- Migration: Operation role gets full access to Staff Information
--   (in the database the Operation role is stored as 'officer')
--   * add / edit / upload / remove staff: Operation + Admin
--   * everything else in Settings stays Admin-only
-- Safe to re-run. Run in Supabase: SQL Editor -> New query -> paste all -> Run.
-- =====================================================================

drop policy if exists si_write on public.staff_info;
create policy si_write on public.staff_info for all to authenticated
  using (public.my_role() in ('officer','admin'))
  with check (public.my_role() in ('officer','admin'));
