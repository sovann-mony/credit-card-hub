-- Credit Card Hub — Visitor may not add customers (no Add new, no file upload) on Customer Data.
-- Operator and Admin keep adding; Visitor keeps editing Assignee / Assigned date / Remark.
drop policy if exists m_staff_insert on public.merchant_card_detail;
create policy m_staff_insert on public.merchant_card_detail for insert to authenticated
  with check (public.my_role() in ('officer','admin'));
