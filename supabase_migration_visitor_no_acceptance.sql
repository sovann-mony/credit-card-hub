-- Credit Card Hub — Visitor may not tick the Acceptance form on Customer Data.
-- Visitor still changes only Assignee, Assigned date and Remark; anything else they send is kept as it was.
create or replace function public.visitor_card_guard()
returns trigger language plpgsql as $$
begin
  if public.my_role() = 'visitor' then
    new := jsonb_populate_record(old, jsonb_build_object(
      'assigned_to',       new.assigned_to,
      'assigned_date',     new.assigned_date,
      'card_remark',       new.card_remark,
      'assignee_external', new.assignee_external));
  end if;
  return new;
end $$;
