-- =====================================================================
-- Migration: Customer Data — "Assigned to" and "Assigned date"
--   Filled in from the Edit button on a customer (not on Add new).
-- Safe to re-run. Run in Supabase: SQL Editor -> New query -> paste all -> Run.
-- =====================================================================

alter table public.merchant_card_detail add column if not exists assigned_to   text;
alter table public.merchant_card_detail add column if not exists assigned_date date;
