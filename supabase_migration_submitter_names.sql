-- Credit Card Hub — History "Submitted By": names of the users who submitted on the web.
-- Returns only id + display name (no email/role), and only to signed-in Admin / Operator / Visitor.
create or replace function public.submitter_names()
returns table(id uuid, full_name text)
language sql stable security definer set search_path = public as $$
  select p.id, coalesce(nullif(trim(p.full_name),''), split_part(p.email,'@',1))
    from public.profiles p
   where public.my_role() in ('admin','officer','visitor');
$$;
revoke all on function public.submitter_names() from public, anon;
grant execute on function public.submitter_names() to authenticated;
