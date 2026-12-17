begin;

-- Keep the site's live reports, salary quotes and explanations on the same
-- classification. These bosses also occur on old raids labelled PvP.
-- This function only classifies reads. No event, sale, payment or snapshot is rewritten.
create or replace function private.attendance_bucket(p_name text, p_kind text)
returns text language sql immutable set search_path = '' as $$
  select case
    when lower(coalesce(p_name,'')) ~ '(^|[^[:alnum:]])(кошка|секехмет|морфеос|морф|марли|марля)([^[:alnum:]]|$)' then 'mini_rb'
    when p_kind = 'pvp' then 'prime'
    when lower(coalesce(p_name,'')) ~ '(^|[^[:alnum:]])агл([^[:alnum:]]|$)' then 'mini_rb'
    else 'prime'
  end;
$$;

revoke all on function private.attendance_bucket(text,text) from public, anon, authenticated;
commit;
