-- Credit Card Hub — Visitor role + simpler External assignee
-- Visitor: sees only Customer Data and Profile, with the same rights as Operation there
--   (add, upload, edit, tick Acceptance form; no remove, no change history).
-- External assignee: no more Team / Person choice — an external assignee is stored as 'External'.

-- 1) allow the new role value
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role = any (array['officer','admin','visitor']));

-- 2) Customer Data: add / upload / edit like Operation (remove stays admin-only)
drop policy if exists m_staff_insert on public.merchant_card_detail;
drop policy if exists m_staff_update on public.merchant_card_detail;
create policy m_staff_insert on public.merchant_card_detail for insert to authenticated
  with check (public.my_role() in ('officer','admin','visitor'));
create policy m_staff_update on public.merchant_card_detail for update to authenticated
  using (public.my_role() in ('officer','admin','visitor')) with check (public.my_role() in ('officer','admin','visitor'));

-- 3) Customer Data shows each card's latest delivery (status, date, staff) — read-only for Visitor
drop policy if exists s_read_visitor on public.submissions;
create policy s_read_visitor on public.submissions for select to authenticated
  using (public.my_role() = 'visitor');

-- 4) External assignee: single value 'External' (old Team / Person values still accepted)
alter table public.merchant_card_detail drop constraint if exists mcd_assignee_external_chk;
alter table public.merchant_card_detail add constraint mcd_assignee_external_chk
  check (assignee_external is null or assignee_external in ('External','Team','Person'));
