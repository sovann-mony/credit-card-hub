-- Credit Card Hub — External assignee + card Remark
-- A card whose Assignee is not in Staff Information is "External" (Team or Person):
--   * it needs a Remark explaining who handles it
--   * it cannot be submitted as a delivery (web Submit form, Telegram mini app, or any other way)
-- Changes are recorded automatically in card_history by the existing trg_card_history trigger.

alter table public.merchant_card_detail
  add column if not exists assignee_external text,
  add column if not exists card_remark text;

alter table public.merchant_card_detail drop constraint if exists mcd_assignee_external_chk;
alter table public.merchant_card_detail add constraint mcd_assignee_external_chk
  check (assignee_external is null or assignee_external in ('Team','Person'));

alter table public.merchant_card_detail drop constraint if exists mcd_external_remark_chk;
alter table public.merchant_card_detail add constraint mcd_external_remark_chk
  check (assignee_external is null or length(trim(coalesce(card_remark,''))) > 0);

-- Block delivery submissions for External cards (historical file uploads are left alone).
create or replace function public.block_external_submission()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.source,'') <> 'upload' and new.card_ref ~ '^\d+$' and exists (
       select 1 from public.merchant_card_detail m
        where m.id = new.card_ref::bigint and m.assignee_external is not null) then
    raise exception 'This card is handled by another team — no submission needed.';
  end if;
  return new;
end $$;

drop trigger if exists trg_block_external_submission on public.submissions;
create trigger trg_block_external_submission before insert on public.submissions
  for each row execute function public.block_external_submission();
