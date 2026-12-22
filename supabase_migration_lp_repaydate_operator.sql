-- Credit Card Hub — Late Payment: Operator (and Admin) may set the Repayment date.
-- Same rule as before otherwise: kept only while the status is Done repayment
-- (filled with today if left empty), cleared for any other status.
create or replace function public.late_payment_repaydate()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  if public.my_role() is distinct from 'admin' and public.my_role() is distinct from 'officer' then
    new.repayment_date := case when tg_op = 'UPDATE' then old.repayment_date else null end;
  end if;
  if new.status = 'Done repayment' then
    if new.repayment_date is null then new.repayment_date := (now() at time zone 'Asia/Bangkok')::date; end if;
  else
    new.repayment_date := null;
  end if;
  return new;
end; $function$;
