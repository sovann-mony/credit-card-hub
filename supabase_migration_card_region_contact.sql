-- ============================================================================
-- Migration: Card Data — Address is no longer collected (sensitive data).
--   * Region becomes a normal, editable column (every existing value is kept).
--   * New Contact column (phone number; the app shows only the last 3 digits).
--   * A NEW card is unique per person = name + address + contact, so existing
--     cards keep their address-based identity and new cards (no address) are
--     told apart by contact. Reissues are never limited.
-- Existing addresses stay in the table; the app no longer shows them.
-- Safe to re-run. Run in Supabase: SQL Editor -> New query -> paste all -> Run.
-- ============================================================================

-- 1) Region: generated-from-address  ->  normal editable column (keeps values)
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'merchant_card_detail'
               and column_name = 'region' and is_generated = 'ALWAYS') then
    execute 'alter table public.merchant_card_detail alter column region drop expression';
  end if;
end $$;
alter table public.merchant_card_detail add column if not exists region  text;

-- 2) Contact (phone number, stored as digits)
alter table public.merchant_card_detail add column if not exists contact text;

-- 3) Fill Region for older cards that only have an Address (last part after the last comma)
update public.merchant_card_detail
   set region = nullif(initcap(btrim(regexp_replace(
         regexp_replace(
           regexp_replace(coalesce(address, ''), '(\s*,\s*(n/?a)?\s*)+$', '', 'i'),
           '^.*,', ''),
         '\s+', ' ', 'g'))), '')
 where (region is null or btrim(region) = '') and address is not null;
create index if not exists idx_mcd_region on public.merchant_card_detail (region);

-- 4) One NEW card per person (name + address + contact); reissues unlimited
drop index if exists public.uq_mcd_new;
drop index if exists public.uq_mcd_new_name_addr;
create unique index if not exists uq_mcd_new_person on public.merchant_card_detail (
  lower(regexp_replace(btrim(cardholder_name), '\s+', ' ', 'g')),
  lower(regexp_replace(btrim(coalesce(address, '')), '\s+', ' ', 'g')),
  regexp_replace(coalesce(contact, ''), '\D', '', 'g')
) where (reason_for_reissue is null or btrim(reason_for_reissue) = '');
