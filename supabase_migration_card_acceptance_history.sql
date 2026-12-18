-- =====================================================================
-- Migration: Customer Data — Acceptance form tick + change history
--   * merchant_card_detail.acceptance_received (+ when / by whom)
--   * card_history: every add / edit / tick / remove on Customer Data,
--     written automatically by a trigger (cannot be skipped by the app).
--     Only admins can read it. Contacts are stored masked (last 3 digits).
-- Safe to re-run. Run in Supabase: SQL Editor -> New query -> paste all -> Run.
-- =====================================================================

alter table public.merchant_card_detail add column if not exists acceptance_received    boolean not null default false;
alter table public.merchant_card_detail add column if not exists acceptance_received_at timestamptz;
alter table public.merchant_card_detail add column if not exists acceptance_received_by text;

create table if not exists public.card_history (
  id              bigserial primary key,
  card_id         bigint,
  customer        text,
  action          text not null,           -- Created / Edited / Removed
  changes         jsonb,                   -- { field: [old, new], ... }
  changed_by      uuid default auth.uid(),
  changed_by_name text,
  changed_at      timestamptz not null default now()
);
create index if not exists idx_card_history_card on public.card_history (card_id, changed_at desc);
create index if not exists idx_card_history_at   on public.card_history (changed_at desc);
alter table public.card_history enable row level security;
drop policy if exists ch_read on public.card_history;
create policy ch_read on public.card_history for select to authenticated using (public.my_role() = 'admin');

create or replace function public.log_card_history()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  d jsonb := '{}'::jsonb; k text; o jsonb; n jsonb; who text;
begin
  select full_name into who from public.profiles where id = auth.uid();
  if tg_op = 'INSERT' then
    insert into public.card_history (card_id, customer, action, changed_by, changed_by_name)
    values (new.id, new.cardholder_name, 'Created', auth.uid(), who);
    return new;
  elsif tg_op = 'DELETE' then
    insert into public.card_history (card_id, customer, action, changed_by, changed_by_name)
    values (old.id, old.cardholder_name, 'Removed', auth.uid(), who);
    return old;
  end if;
  o := to_jsonb(old); n := to_jsonb(new);
  for k in select jsonb_object_keys(n) loop
    continue when k in ('id','updated_at','address','acceptance_received_at','acceptance_received_by');
    if (o -> k) is distinct from (n -> k) then
      if k = 'contact' then
        d := d || jsonb_build_object(k, jsonb_build_array(
               case when coalesce(o->>k,'') = '' then null else '••• ••• ' || right(o->>k, 3) end,
               case when coalesce(n->>k,'') = '' then null else '••• ••• ' || right(n->>k, 3) end));
      else
        d := d || jsonb_build_object(k, jsonb_build_array(o -> k, n -> k));
      end if;
    end if;
  end loop;
  if d <> '{}'::jsonb then
    insert into public.card_history (card_id, customer, action, changes, changed_by, changed_by_name)
    values (new.id, new.cardholder_name, 'Edited', d, auth.uid(), who);
  end if;
  return new;
exception when others then
  return coalesce(new, old);   -- never block a change because of the log
end $$;

drop trigger if exists trg_card_history on public.merchant_card_detail;
create trigger trg_card_history after insert or update or delete on public.merchant_card_detail
  for each row execute function public.log_card_history();
