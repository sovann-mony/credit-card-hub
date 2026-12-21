-- Credit Card Hub — Visitor may change only Assignee, Assigned date and Remark on Customer Data
-- (plus the Acceptance form tick). Any other column a Visitor sends in an update is kept as it was.
create or replace function public.visitor_card_guard()
returns trigger language plpgsql as $$
begin
  if public.my_role() = 'visitor' then
    new := jsonb_populate_record(old, jsonb_build_object(
      'assigned_to',            new.assigned_to,
      'assigned_date',          new.assigned_date,
      'card_remark',            new.card_remark,
      'assignee_external',      new.assignee_external,
      'acceptance_received',    new.acceptance_received,
      'acceptance_received_at', new.acceptance_received_at,
      'acceptance_received_by', new.acceptance_received_by));
  end if;
  return new;
end $$;

drop trigger if exists trg_0_visitor_card_guard on public.merchant_card_detail;
create trigger trg_0_visitor_card_guard before update on public.merchant_card_detail
  for each row execute function public.visitor_card_guard();
