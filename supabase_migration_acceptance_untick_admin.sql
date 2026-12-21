-- Credit Card Hub — only an Admin may untick the Acceptance form on Customer Data.
-- Operation and Visitor can still tick it. (SQL Editor / server jobs are not affected.)
create or replace function public.acceptance_untick_guard()
returns trigger language plpgsql as $$
begin
  if coalesce(old.acceptance_received,false) and not coalesce(new.acceptance_received,false)
     and auth.uid() is not null and coalesce(public.my_role(),'') <> 'admin' then
    raise exception 'Only an admin can untick the Acceptance form.';
  end if;
  return new;
end $$;

drop trigger if exists trg_1_acceptance_untick_guard on public.merchant_card_detail;
create trigger trg_1_acceptance_untick_guard before update on public.merchant_card_detail
  for each row execute function public.acceptance_untick_guard();
