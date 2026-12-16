begin;
set local lock_timeout = '5s';

-- Serialize the cutover with sales, payouts, reversals and statement locks.
select id from public.guilds where slug = 'xd' for update;

-- Keep the original deduction for reconciliation. Newly created sales have
-- no deduction. The existing gross = fund + guild constraint still applies.
do $migration$
declare
  sale_function regprocedure := 'public.sell_treasury_loot_before_salary_history(uuid,uuid,integer,integer,bigint,text)'::regprocedure;
  definition text := pg_get_functiondef(sale_function);
  old_split text := $old$share:=case when l.source='prime' then p_gross_units*3/10 else 0 end;$old$;
begin
  if position(old_split in definition) > 0 then
    -- Direct and auction sales use this same writer inside the audit wrapper.
    execute replace(definition, old_split, 'share:=0;');
  elsif position('share:=0;' in definition) = 0 then
    raise exception 'UNEXPECTED_SALE_WRITER';
  end if;

  if not exists (select 1 from pg_attribute where attrelid = 'public.treasury_sales'::regclass
                 and attname = 'legacy_guild_units' and not attisdropped) then
    alter table public.treasury_sales add column legacy_guild_units bigint not null default 0;
    update public.treasury_sales set legacy_guild_units = guild_units where guild_units > 0;
    alter table public.treasury_sales drop constraint treasury_sales_check1,
      add constraint treasury_sales_prime_revenue check (
        guild_units <= legacy_guild_units and
        (legacy_guild_units = 0 or (source = 'prime' and legacy_guild_units = gross_units * 3 / 10))
      );
  end if;
end $migration$;

-- Only unspent gold is available. Keep expenses covered by the oldest receipts,
-- preferring open, unallocated sales for the transfer. Existing payouts, awards
-- and locked payroll snapshots stay intact. Monetary values are ten-thousandths.
create or replace function private.transfer_prime_reserve(g uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  available numeric;
  remaining numeric;
  prime_before numeric;
  before_calc jsonb;
  sale record;
  moved bigint;
begin
  perform 1 from public.guilds where id = g for update;
  available := private.fund_balance(g, 'guild');
  if available < 0 then raise exception 'NEGATIVE_GUILD_RESERVE'; end if;
  if available = 0 then return; end if;
  remaining := available;
  prime_before := private.fund_balance(g, 'prime');
  before_calc := private.live_payroll_before_statements(g);
  for sale in
    select s.id, s.guild_units from public.treasury_sales s
    where s.guild_id = g and s.source = 'prime' and s.voided_at is null and s.guild_units > 0
    order by private.live_salary_sale(s.id) desc,
      exists (select 1 from public.treasury_allocations a where a.sale_id = s.id and a.voided_at is null),
      s.created_at desc, s.id desc
    for update of s
  loop
    moved := least(remaining, sale.guild_units)::bigint;
    update public.treasury_sales set guild_units = guild_units - moved, fund_units = fund_units + moved
    where id = sale.id;
    insert into public.audit_log(guild_id, actor_id, action, target_id, detail)
    values (g, private.viewer_id(), 'salary.prime_transfer', sale.id,
            jsonb_build_object('source', 'prime', 'amount_units', moved::text));
    remaining := remaining - moved;
    exit when remaining = 0;
  end loop;
  if remaining <> 0 or private.fund_balance(g, 'guild') <> 0 or
     private.fund_balance(g, 'prime') <> prime_before + available then
    raise exception 'PRIME_TRANSFER_MISMATCH';
  end if;
  perform private.record_salary_impact(g, 'prime_transfer', g, before_calc, private.live_payroll_before_statements(g));
end $$;
revoke all on function private.transfer_prime_reserve(uuid) from public, anon, authenticated;

-- Stop new spending from the retired reserve. An authorized reversal of a
-- historical expense must also return its gold to Prime, exactly once.
revoke all on function public.record_treasury_expense(uuid,bigint,text) from public, anon, authenticated;
create or replace function private.refund_expense_to_prime()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.transfer_prime_reserve(new.guild_id);
  return new;
end $$;
revoke all on function private.refund_expense_to_prime() from public, anon, authenticated;
create or replace trigger refund_expense_to_prime after update of voided_at on public.treasury_expenses
  for each row when (old.voided_at is null and new.voided_at is not null)
  execute function private.refund_expense_to_prime();

select private.transfer_prime_reserve(id) from public.guilds where slug = 'xd';
commit;
