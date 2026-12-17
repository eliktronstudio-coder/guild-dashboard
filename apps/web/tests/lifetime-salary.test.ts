import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { memberDatabase, readyForSaleFixture, guild } from "./support/database";
import { payrollDue, type LifetimePayrollReport } from "../src/lib/payroll";
import { dashboardPeriod } from "../src/lib/dashboard";
const primeMigration = "202612160061_full_prime_revenue.sql";
const miniMigration = "202612170063_mini_boss_attendance.sql";
async function setup(legacy: boolean | "beforeMini" = false) {
  const c = await memberDatabase();
  await c.db.exec("create role service_role");
  for (const f of (await readdir("supabase/migrations"))
    .sort()
    .filter(
      (f) =>
        f.endsWith(".sql") &&
        f > "202610310002_members.sql" &&
        (!legacy ||
          f < (legacy === "beforeMini" ? miniMigration : primeMigration)),
    ))
    await c.db.exec(await readFile("supabase/migrations/" + f, "utf8"));
  await readyForSaleFixture(c.db);
  await c.db.query(
    "update public.memberships set joined_at='2020-01-01',payout_weight=case when id=$1 then 125 else 100 end",
    [c.members[2]],
  );
  const date = dashboardPeriod({ period: "previous" }).from;
  async function event(
    present: string[],
    weight = 100,
    source = "prime",
    when = date + "T12:00:00Z",
    title = source === "prime" ? "Анталлон" : "АГЛ",
    kind = "raid",
  ) {
    await c.as(1);
    await c.db.query("select public.record_activity($1,$2::jsonb)", [
      randomUUID(),
      JSON.stringify({
        title,
        starts_at: when,
        status: "completed",
        kind,
        source,
        weight,
        reward_units: null,
        difficulty: "normal",
        night: false,
        counts: true,
        members: present,
        guests: [],
        evidence: [],
        loot: [],
        facts: {},
      }),
    ]);
  }
  async function sale(source = "prime", amount = 300003) {
    await c.as(1);
    const item = randomUUID(),
      receipt = randomUUID();
    await c.db.query("select public.save_drop_registry($1,$2,0,$3,'',10000)", [
      guild,
      item,
      "Предмет " + item,
    ]);
    await c.db.query(
      "select public.add_registry_inventory($1,null,$2,1,$3,10000,1,'')",
      [receipt, item, source],
    );
    const saleId = randomUUID();
    await c.db.query(
      "select public.sell_treasury_loot($1,$2,1,1,$3,'Продажа для ЗП')",
      [saleId, receipt, amount],
    );
    return saleId;
  }
  const report = () =>
    c.scalar<LifetimePayrollReport>("select public.lifetime_payroll_report()");
  const pay = (
    request: string,
    member: string,
    source: string,
    signature: string | null,
  ) =>
    c.db.query("select public.pay_lifetime_salary($1,$2,$3,$4)", [
      request,
      member,
      source,
      signature,
    ]);
  const count = async (table: string) => {
    await c.db.exec("reset role");
    const n = await c.scalar<number>(
      `select count(*)::int from public.${table}`,
    );
    await c.as(1);
    return n;
  };
  async function seed() {
    for (const source of ["prime", "mini_rb"])
      for (let i = 0; i < 10; i++)
        await event(
          [
            ...(i < 2 ? [c.members[2]] : []),
            ...(i < 5 ? [c.members[3]] : []),
            ...(i < 1 ? [c.members[4]] : []),
          ],
          100,
          source,
        );
    await sale();
    await sale("mini_rb", 100007);
    // Historical receipts fixture only. No production guard is changed by the feature.
    await c.db.exec(
      "reset role;alter table public.treasury_sales disable trigger sale_period",
    );
    await c.db.query(
      "update public.treasury_sales set accounting_period=$1,created_at=$2",
      [date, date + "T13:00:00Z"],
    );
    await c.db.exec(
      "alter table public.treasury_sales enable trigger sale_period",
    );
    await c.as(1);
  }
  return { ...c, event, sale, report, pay, count, seed };
}
test("lifetime salary: exact 20% qualification, coefficients, both sources, durable separate paid state, retries and new-sale topups", async () => {
  const c = await setup();
  try {
    await c.seed();
    let r = await c.report();
    let m = r.rows.find((r) => r.id === c.members[2])!;
    assert.equal(m.percentage, 20);
    assert.equal(m.eligible, true);
    assert.equal(r.rows.find((r) => r.id === c.members[4])!.eligible, false);
    assert.equal(m.prime_projection, "100001");
    assert.equal(m.mini_projection, "33336");
    assert.equal(
      r.rows.reduce((n, r) => n + BigInt(r.prime_projection), 0n),
      300003n,
    );
    assert.equal(
      r.rows.reduce((n, r) => n + BigInt(r.mini_projection), 0n),
      100007n,
    );
    const request = randomUUID(),
      old = r.signature!;
    await c.pay(request, m.id, "prime", old);
    r = await c.report();
    m = r.rows.find((r) => r.id === m.id)!;
    assert.equal(payrollDue(m, "prime"), "0");
    assert.equal(m.prime_paid, "100001");
    assert.equal(payrollDue(m, "mini"), "33336");
    assert.equal(m.mini_paid, "0");
    const cash = await c.scalar<Record<string, string>>(
      "select public.treasury_lifetime_summary()",
    );
    assert.equal(cash.prime_units, "200002");
    assert.equal(cash.mini_units, "100007");
    assert.equal(cash.guild_units, "0");
    await c.pay(request, m.id, "prime", old);
    assert.equal(await c.count("salary_payment_requests"), 1);
    assert.equal(await c.count("treasury_payouts"), 1);
    await assert.rejects(
      c.pay(randomUUID(), m.id, "prime", old),
      /CALCULATION_CHANGED/,
    );
    await assert.rejects(
      c.pay(request, c.members[3], "prime", old),
      /REQUEST_CONFLICT/,
    );
    await assert.rejects(
      c.pay(randomUUID(), m.id, "prime", r.signature),
      /NOTHING_TO_PAY/,
    );
    await c.pay(randomUUID(), m.id, "mini_rb", r.signature);
    r = await c.report();
    m = r.rows.find((r) => r.id === m.id)!;
    assert.equal(payrollDue(m, "mini"), "0");
    assert.equal(m.mini_paid, "33336");
    assert.equal(m.prime_paid, "100001");
    const otherBefore = r.rows.find((r) => r.id === c.members[3])!.prime_fixed;
    await c.sale("prime", 300000);
    r = await c.report();
    m = r.rows.find((r) => r.id === m.id)!;
    assert.equal(m.prime_paid, "100001");
    assert.ok(BigInt(payrollDue(m, "prime")) > 0n);
    assert.equal(
      r.rows.find((r) => r.id === c.members[3])!.prime_fixed,
      otherBefore,
    );
    await c.pay(randomUUID(), m.id, "prime", r.signature);
    r = await c.report();
    m = r.rows.find((r) => r.id === m.id)!;
    assert.equal(payrollDue(m, "prime"), "0");
    assert.ok(BigInt(m.prime_paid) > 100001n);
    const paidBefore = BigInt(m.prime_paid);
    const firstPayout = await c.scalar<string>(
      "select p.id from public.treasury_payouts p join public.treasury_awards w on w.id=p.award_id join public.treasury_allocations a on a.id=w.allocation_id join public.treasury_sales s on s.id=a.sale_id where w.membership_id=$1 and s.source='prime' and p.amount_units=100001 limit 1",
      [m.id],
    );
    await c.db.query(
      "select public.void_treasury_payout($1,'Исправление выплаты')",
      [firstPayout],
    );
    r = await c.report();
    m = r.rows.find((r) => r.id === m.id)!;
    assert.equal(payrollDue(m, "prime"), "100001");
    assert.equal(BigInt(m.prime_paid), paidBefore - 100001n);
    const countBefore = await c.count("treasury_payouts");
    await c.pay(request, m.id, "prime", old);
    assert.equal(await c.count("treasury_payouts"), countBefore);
    await c.pay(randomUUID(), m.id, "prime", r.signature);
    r = await c.report();
    m = r.rows.find((r) => r.id === m.id)!;
    assert.equal(payrollDue(m, "prime"), "0");
    assert.equal(BigInt(m.prime_paid), paidBefore);
  } finally {
    await c.db.close();
  }
});
test("lifetime salary: stale snapshots, wrong source/member and missing permissions create no payments", async () => {
  const c = await setup();
  try {
    await c.seed();
    let r = await c.report();
    await assert.rejects(
      c.pay(randomUUID(), c.members[4], "prime", r.signature),
      /NOT_ELIGIBLE/,
    );
    await assert.rejects(
      c.pay(randomUUID(), randomUUID(), "prime", r.signature),
      /NOT_ELIGIBLE/,
    );
    await assert.rejects(
      c.pay(randomUUID(), c.members[2], "guild", r.signature),
      /INVALID_INPUT/,
    );
    const old = r.signature;
    await c.sale("prime", 10000);
    await assert.rejects(
      c.pay(randomUUID(), c.members[2], "prime", old),
      /CALCULATION_CHANGED/,
    );
    assert.equal(await c.count("salary_payment_requests"), 0);
    assert.equal(await c.count("treasury_payouts"), 0);
    assert.equal(await c.count("treasury_allocations"), 0);
    r = await c.report();
    await c.as(2);
    await assert.rejects(
      c.pay(randomUUID(), c.members[2], "prime", r.signature),
      /FORBIDDEN/,
    );
    await c.db.exec(
      "reset role;delete from public.role_permissions where permission='members.read' and role_id in(select id from public.roles where code='member')",
    );
    await c.as(2);
    const own = await c.report();
    assert.deepEqual(
      own.rows.map((r) => r.id),
      [c.members[2]],
    );
    assert.equal(own.signature, null);
    assert.ok(!("points" in own) && !("sales" in own));
    await assert.rejects(
      c.db.query("select * from public.salary_payment_requests"),
      /permission denied/,
    );
    await c.db.exec("reset role;set role anon");
    await assert.rejects(c.report(), /permission denied/);
  } finally {
    await c.db.close();
  }
});
test("lifetime salary: failed payment rolls back allocations, awards, batch, request and cash; retry succeeds", async () => {
  const c = await setup();
  try {
    await c.seed();
    const r = await c.report(),
      request = randomUUID();
    await c.db.exec(
      "reset role;create function private.fixture_reject_salary() returns trigger language plpgsql as $$begin raise exception 'SIMULATED_PAYOUT_FAILURE';end$$;create trigger fixture_reject_salary before insert on public.treasury_payouts for each row execute function private.fixture_reject_salary()",
    );
    await c.as(1);
    await assert.rejects(
      c.pay(request, c.members[2], "prime", r.signature),
      /SIMULATED_PAYOUT_FAILURE/,
    );
    for (const table of [
      "salary_payment_requests",
      "treasury_payouts",
      "treasury_allocations",
      "treasury_awards",
      "payroll_batches",
    ])
      assert.equal(await c.count(table), 0, table);
    assert.equal(
      (
        await c.scalar<Record<string, string>>(
          "select public.treasury_lifetime_summary()",
        )
      ).prime_units,
      "300003",
    );
    await c.db.exec(
      "reset role;drop trigger fixture_reject_salary on public.treasury_payouts",
    );
    await c.as(1);
    await c.pay(request, c.members[2], "prime", r.signature);
    assert.equal(await c.count("salary_payment_requests"), 1);
  } finally {
    await c.db.close();
  }
});
test("lifetime salary: rounded 20% below exact threshold is not eligible; funds stay unallocated when nobody qualifies", async () => {
  const c = await setup();
  try {
    for (let i = 0; i < 51; i++) await c.event(i < 10 ? [c.members[2]] : []);
    await c.sale();
    const r = await c.report(),
      m = r.rows.find((r) => r.id === c.members[2])!;
    assert.equal(m.percentage, 20);
    assert.equal(m.eligible, false);
    assert.equal(m.prime_projection, "0");
    await assert.rejects(
      c.pay(randomUUID(), m.id, "prime", r.signature),
      /NOT_ELIGIBLE/,
    );
    assert.equal(await c.count("treasury_allocations"), 0);
  } finally {
    await c.db.close();
  }
});

test("lifetime salary preserves payments recorded by the existing period workflow", async () => {
  const c = await setup();
  try {
    await c.seed();
    const previous = dashboardPeriod({ period: "previous" });
    const old = await c.scalar<import("../src/lib/payroll").PayrollReport>(
      "select public.period_payroll_report($1)",
      [previous.from],
    );
    await c.db.query(
      "select public.pay_period_member($1,$2,$3,'prime',$4,'Ранее проведённая выплата')",
      [randomUUID(), previous.from, c.members[2], old.signature],
    );
    const original = await c.db.query<{ id: string; amount_units: string }>(
      "select id,amount_units::text from public.treasury_payouts order by id",
    );
    let r = await c.report(),
      m = r.rows.find((r) => r.id === c.members[2])!;
    assert.equal(m.prime_paid, "100001");
    assert.equal(payrollDue(m, "prime"), "0");
    await assert.rejects(
      c.pay(randomUUID(), m.id, "prime", r.signature),
      /NOTHING_TO_PAY/,
    );
    assert.equal(await c.count("salary_payment_requests"), 0);
    await c.pay(randomUUID(), m.id, "mini_rb", r.signature);
    r = await c.report();
    m = r.rows.find((r) => r.id === m.id)!;
    assert.equal(m.prime_paid, "100001");
    assert.equal(m.mini_paid, "33336");
    for (const originalRow of original.rows) {
      const current = await c.db.query(
        "select id,amount_units::text from public.treasury_payouts where id=$1",
        [originalRow.id],
      );
      assert.deepEqual(current.rows[0], originalRow);
    }
  } finally {
    await c.db.close();
  }
});

test("category salary: independent eligibility and automatic sale/void recalculation", async () => {
  const c = await setup();
  try {
    for (let i = 0; i < 10; i++) {
      await c.event([
        ...(i < 1 ? [c.members[2]] : []),
        ...(i < 5 ? [c.members[3]] : []),
      ]);
      await c.event(
        [...(i < 5 ? [c.members[2]] : []), ...(i < 1 ? [c.members[3]] : [])],
        100,
        "mini_rb",
      );
    }
    const prime = await c.sale("prime", 100000);
    await c.sale("mini_rb", 100000);
    let r = await c.report();
    const a = r.rows.find((r) => r.id === c.members[2])!,
      b = r.rows.find((r) => r.id === c.members[3])!;
    assert.equal(a.prime_eligible, false);
    assert.equal(a.mini_eligible, true);
    assert.equal(b.prime_eligible, true);
    assert.equal(b.mini_eligible, false);
    assert.equal(payrollDue(a, "prime"), "0");
    assert.equal(payrollDue(a, "mini"), "100000");
    assert.equal(payrollDue(b, "prime"), "100000");
    assert.equal(payrollDue(b, "mini"), "0");
    await assert.rejects(
      c.pay(randomUUID(), a.id, "prime", r.signature),
      /NOT_ELIGIBLE/,
    );
    const extra = await c.sale("mini_rb", 50000);
    r = await c.report();
    assert.equal(
      payrollDue(
        r.rows.find((r) => r.id === a.id)!,
        "mini",
      ),
      "150000",
    );
    await c.db.query(
      "select public.void_treasury_sale($1,'Отмена ошибочной продажи')",
      [extra],
    );
    r = await c.report();
    assert.equal(
      payrollDue(
        r.rows.find((r) => r.id === a.id)!,
        "mini",
      ),
      "100000",
    );
    await c.pay(randomUUID(), b.id, "prime", r.signature);
    await assert.rejects(
      c.db.query(
        "select public.void_treasury_sale($1,'Уже выплаченная продажа')",
        [prime],
      ),
      /FUNDS_SPENT/,
    );
    await c.as(2);
    await assert.rejects(
      c.db.query("select public.recalculate_category_salary()"),
      /FORBIDDEN/,
    );
  } finally {
    await c.db.close();
  }
});

test("category salary: repair frozen awards preserves payouts and recalculates attendance changes", async () => {
  const c = await setup();
  try {
    await c.seed();
    await c.db.exec("reset role");
    await c.db.query(
      "select private.freeze_lifetime_sales($1,private.lifetime_payroll_before_categories($1))",
      [guild],
    );
    await c.as(1);
    const w = (
      await c.db.query<{ id: string; version: number }>(
        "select id,version from public.treasury_awards where membership_id=$1 order by id limit 1",
        [c.members[3]],
      )
    ).rows[0];
    await c.db.query(
      "select public.pay_treasury_award($1,$2,$3,10000,'Сохранённая выплата')",
      [randomUUID(), w.id, w.version],
    );
    const before = (
      await c.db.query("select * from public.treasury_payouts order by id")
    ).rows;
    await c.db.exec("reset role");
    await c.db.query(
      "update public.attendance set mark='present' where membership_id=$1",
      [c.members[4]],
    );
    await c.as(1);
    let r = await c.report();
    let m = r.rows.find((r) => r.id === c.members[4])!;
    assert.ok(BigInt(payrollDue(m, "prime")) > 0n);
    assert.ok(BigInt(payrollDue(m, "mini")) > 0n);
    const quote = r.rows.map((r) => [
      r.id,
      payrollDue(r, "prime"),
      payrollDue(r, "mini"),
    ]);
    assert.ok(
      (await c.scalar<number>("select public.recalculate_category_salary()")) >
        0,
    );
    assert.equal(
      await c.scalar<number>("select public.recalculate_category_salary()"),
      0,
    );
    assert.deepEqual(
      (await c.db.query("select * from public.treasury_payouts order by id"))
        .rows,
      before,
    );
    r = await c.report();
    assert.deepEqual(
      r.rows.map((r) => [r.id, payrollDue(r, "prime"), payrollDue(r, "mini")]),
      quote,
    );
    assert.equal(
      r.rows.reduce(
        (n, r) => n + BigInt(payrollDue(r, "prime")) + BigInt(r.prime_paid),
        0n,
      ),
      300003n,
    );
    assert.equal(
      r.rows.reduce(
        (n, r) => n + BigInt(payrollDue(r, "mini")) + BigInt(r.mini_paid),
        0n,
      ),
      100007n,
    );
    await c.pay(randomUUID(), m.id, "prime", r.signature);
    r = await c.report();
    assert.equal(
      payrollDue(
        r.rows.find((r) => r.id === m.id)!,
        "prime",
      ),
      "0",
    );
    await c.db.exec("reset role");
    await c.db.query(
      "update public.attendance set mark='absent' where membership_id=$1",
      [m.id],
    );
    await c.as(1);
    r = await c.report();
    m = r.rows.find((r) => r.id === m.id)!;
    assert.equal(m.prime_eligible, false);
    assert.equal(payrollDue(m, "prime"), "0");
    assert.ok(BigInt(m.prime_paid) > 0n);
    assert.equal(
      r.rows.reduce(
        (n, r) => n + BigInt(payrollDue(r, "prime")) + BigInt(r.prime_paid),
        0n,
      ),
      300003n,
    );
  } finally {
    await c.db.close();
  }
});

test("weighted Prime and Mini RB use 0.5/1/1.5 difficulty consistently and preserve payouts", async () => {
  const c = await setup();
  try {
    for (const source of ["prime", "mini_rb"]) {
      await c.event([c.members[2]], 50, source);
      await c.event([c.members[2]], 100, source);
      await c.event([c.members[3]], 150, source);
    }
    await c.sale("mini_rb", 100000);
    let r = await c.report();
    const a = r.rows.find((r) => r.id === c.members[2])!,
      b = r.rows.find((r) => r.id === c.members[3])!;
    assert.equal(a.prime_percentage, 50);
    assert.equal(a.mini_percentage, 50);
    assert.equal(a.mini_present, 2);
    assert.equal(a.mini_total, 3);
    assert.equal(a.mini_eligible, true);
    assert.equal(a.mini_projection, "55556");
    assert.equal(b.mini_projection, "44444");
    const lifetime = await c.db.query<any>(
      "select * from public.all_time_attendance_report() where id=$1",
      [a.id],
    );
    assert.equal(Number(lifetime.rows[0].mini_percentage), 50);
    const when = dashboardPeriod({ period: "previous" });
    const category = await c.db.query<any>(
      "select * from public.attendance_category_report($1,$2) where membership_id=$3",
      [when.from + "T00:00:00Z", when.until, a.id],
    );
    assert.equal(Number(category.rows[0].mini_percentage), 50);
    await c.pay(randomUUID(), a.id, "mini_rb", r.signature);
    const paid = (
      await c.db.query("select * from public.treasury_payouts order by id")
    ).rows;
    await c.event([], 150, "mini_rb");
    r = await c.report();
    assert.equal(r.rows.find((r) => r.id === a.id)!.mini_percentage, 33);
    assert.deepEqual(
      (await c.db.query("select * from public.treasury_payouts order by id"))
        .rows,
      paid,
    );
  } finally {
    await c.db.close();
  }
});
test("weighted Mini RB uses exact 20% threshold rather than rounded display or event count", async () => {
  const c = await setup();
  try {
    await c.event([c.members[2]], 100, "mini_rb");
    await c.event([], 410, "mini_rb");
    await c.sale("mini_rb");
    const r = await c.report(),
      m = r.rows.find((r) => r.id === c.members[2])!;
    assert.equal(m.mini_percentage, 20);
    assert.equal(m.mini_eligible, false);
    assert.equal(m.mini_projection, "0");
    await assert.rejects(
      c.pay(randomUUID(), m.id, "mini_rb", r.signature),
      /NOT_ELIGIBLE/,
    );
  } finally {
    await c.db.close();
  }
});

test("guild join date independently excludes pre-join raids from weighted attendance and salary", async () => {
  const c = await setup();
  try {
    for (const source of ["prime", "mini_rb"])
      for (let i = 0; i < 4; i++) await c.event([], 100, source);
    const late = new Date(Date.now() - 86400000).toISOString(),
      date = late.slice(0, 10);
    for (const source of ["prime", "mini_rb"])
      for (let i = 0; i < 2; i++)
        await c.event([c.members[2]], 100, source, late);
    const before = await c.scalar<number>(
      "select count(*)::int from public.attendance",
    );
    await c.db.query(
      "select public.set_guild_join_date($1,1,$2,'Вступил позже старых рейдов')",
      [c.members[2], date],
    );
    let r = await c.report(),
      m = r.rows.find((r) => r.id === c.members[2])!;
    assert.equal(m.prime_percentage, 100);
    assert.equal(m.mini_percentage, 100);
    assert.equal(m.prime_total, 2);
    assert.equal(m.mini_total, 2);
    assert.equal(
      await c.scalar<number>("select count(*)::int from public.attendance"),
      before,
    );
    const d = await c.scalar<any>("select public.salary_breakdown($1)", [m.id]);
    assert.equal(d.guild_joined_on, date);
    assert.equal(d.activities.length, 4);
    const newcomer = r.rows.find((r) => r.id === c.members[3])!;
    assert.equal(newcomer.prime_total, 6);
    await c.as(2);
    await assert.rejects(
      c.db.query(
        "select public.set_guild_join_date($1,2,null,'Сам меняю дату')",
        [m.id],
      ),
      /FORBIDDEN/,
    );
    await c.as(1);
    await assert.rejects(
      c.db.query(
        "select public.set_guild_join_date($1,1,null,'Старая версия')",
        [m.id],
      ),
      /STALE_VERSION/,
    );
    await assert.rejects(
      c.db.query(
        "select public.set_guild_join_date($1,2,'2099-01-01','Дата из будущего')",
        [m.id],
      ),
      /INVALID_INPUT/,
    );
    await c.db.query(
      "select public.set_guild_join_date($1,2,null,'Дата пока не подтверждена')",
      [m.id],
    );
    r = await c.report();
    assert.equal(r.rows.find((r) => r.id === m.id)!.prime_percentage, 33);
  } finally {
    await c.db.close();
  }
});

test("salary statement freezes quote without paying, keeps other salaries stable and defers new sales/attendance changes", async () => {
  const c = await setup();
  try {
    await c.seed();
    let r = await c.report();
    const id = randomUUID(),
      signature = r.signature!,
      other = c.members[3];
    const first = r.rows.find((r) => r.id === c.members[2])!,
      oldOther = r.rows.find((r) => r.id === other)!;
    await c.db.query("select public.lock_salary_statement($1,$2)", [
      id,
      signature,
    ]);
    await c.db.query("select public.lock_salary_statement($1,$2)", [
      id,
      signature,
    ]);
    assert.equal(await c.count("salary_statements"), 1);
    assert.equal(await c.count("treasury_payouts"), 0);
    assert.equal(await c.count("treasury_awards"), 0);
    r = await c.report();
    assert.equal(r.statement?.id, id);
    await assert.rejects(
      c.db.query("select public.lock_salary_statement($1,$2)", [
        randomUUID(),
        r.signature,
      ]),
      /STATEMENT_ALREADY_LOCKED/,
    );
    await c.pay(randomUUID(), first.id, "prime", r.signature);
    r = await c.report();
    assert.equal(
      payrollDue(
        r.rows.find((r) => r.id === other)!,
        "prime",
      ),
      payrollDue(oldOther, "prime"),
    );
    const payouts = (
      await c.db.query("select * from public.treasury_payouts order by id")
    ).rows;
    const fixedSignature = r.signature;
    await c.sale("prime", 300000);
    await c.sale("mini_rb", 100000);
    await c.db.query("select public.set_member_weight($1,1,20)", [other]);
    await c.db.query(
      "select public.set_guild_join_date($1,1,$2,'Уточнение даты вступления')",
      [other, new Date().toISOString().slice(0, 10)],
    );
    r = await c.report();
    assert.equal(
      r.signature,
      fixedSignature,
      "unrelated changes cannot invalidate a fixed quote",
    );
    const frozen = r.rows.find((r) => r.id === other)!;
    assert.equal(frozen.prime_percentage, oldOther.prime_percentage);
    assert.equal(frozen.payout_weight, oldOther.payout_weight);
    assert.equal(payrollDue(frozen, "mini"), payrollDue(oldOther, "mini"));
    const explanation = await c.scalar<any>(
      "select public.salary_breakdown($1)",
      [other],
    );
    assert.equal(explanation.statement.id, id);
    assert.equal(explanation.guild_joined_on, null);
    assert.equal(explanation.activities.length, 20);
    const originalSale = await c.scalar<string>(
      "select id from public.treasury_sales where source='mini_rb' order by created_at,id limit 1",
    );
    await assert.rejects(
      c.db.query(
        "select public.void_treasury_sale($1,'Отмена исходной продажи')",
        [originalSale],
      ),
      /SALARY_FUNDS_LOCKED/,
    );
    await assert.rejects(
      c.db.query("select public.close_salary_statement($1,'completed','')", [
        id,
      ]),
      /STATEMENT_UNPAID/,
    );
    const history = await c.scalar<any>(
      "select public.salary_change_history()",
    );
    assert.ok(
      history.entries.some((e: any) => e.action === "member.guild_join_date"),
    );
    assert.ok(
      history.entries.some(
        (e: any) =>
          e.action === "salary.calculation_changed" &&
          e.deferred === true &&
          e.changes.length > 0,
      ),
    );
    await c.db.query(
      "select public.close_salary_statement($1,'cancelled','Исправление открытого расчёта')",
      [id],
    );
    r = await c.report();
    assert.equal(r.statement, null);
    assert.equal(r.rows.find((r) => r.id === other)!.mini_eligible, false);
    assert.deepEqual(
      (await c.db.query("select * from public.treasury_payouts order by id"))
        .rows,
      payouts,
    );
    await c.db.exec("reset role");
    await assert.rejects(
      c.db.query(
        "update public.salary_statements set snapshot='{}' where id=$1",
        [id],
      ),
      /IMMUTABLE_STATEMENT/,
    );
  } finally {
    await c.db.close();
  }
});

test("salary statement completes only after separate source payments and new revenue becomes a new calculation", async () => {
  const c = await setup();
  try {
    await c.seed();
    let r = await c.report();
    const id = randomUUID();
    await c.db.query("select public.lock_salary_statement($1,$2)", [
      id,
      r.signature,
    ]);
    r = await c.report();
    for (const m of r.rows)
      for (const source of ["prime", "mini"] as const) {
        const current = await c.report(),
          row = current.rows.find((r) => r.id === m.id)!;
        if (BigInt(payrollDue(row, source)) > 0n)
          await c.pay(
            randomUUID(),
            m.id,
            source === "prime" ? "prime" : "mini_rb",
            current.signature,
          );
      }
    r = await c.report();
    assert.ok(
      r.rows.every(
        (m) =>
          BigInt(payrollDue(m, "prime")) + BigInt(payrollDue(m, "mini")) === 0n,
      ),
    );
    await c.db.query(
      "select public.close_salary_statement($1,'completed','')",
      [id],
    );
    await c.db.query(
      "select public.close_salary_statement($1,'completed','')",
      [id],
    );
    r = await c.report();
    assert.equal(r.statement, null);
    await c.sale("mini_rb", 100000);
    r = await c.report();
    assert.equal(
      r.rows.reduce((n, m) => n + BigInt(payrollDue(m, "mini")), 0n),
      100000n,
    );
  } finally {
    await c.db.close();
  }
});

test("statement and explanation APIs enforce current permissions, stale signatures and private immutable storage", async () => {
  const c = await setup();
  try {
    await c.seed();
    let r = await c.report(),
      old = r.signature;
    await c.sale();
    await assert.rejects(
      c.db.query("select public.lock_salary_statement($1,$2)", [
        randomUUID(),
        old,
      ]),
      /CALCULATION_CHANGED/,
    );
    assert.equal(await c.count("salary_statements"), 0);
    r = await c.report();
    await c.as(2);
    await assert.rejects(
      c.db.query("select public.lock_salary_statement($1,$2)", [
        randomUUID(),
        r.signature,
      ]),
      /FORBIDDEN/,
    );
    await assert.rejects(
      c.db.query("select public.salary_change_history()"),
      /FORBIDDEN/,
    );
    await assert.rejects(
      c.db.query("select * from public.salary_statements"),
      /permission denied/,
    );
    assert.equal(
      (
        await c.scalar<any>("select public.salary_breakdown($1)", [
          c.members[2],
        ])
      ).row.id,
      c.members[2],
    );
    await c.db.exec(
      "reset role;delete from public.role_permissions where permission='members.read' and role_id in(select id from public.roles where code='member')",
    );
    await c.as(2);
    await assert.rejects(
      c.db.query("select public.salary_breakdown($1)", [c.members[3]]),
      /FORBIDDEN/,
    );
    await c.db.exec("reset role;set role anon");
    await assert.rejects(
      c.db.query("select public.salary_breakdown($1)", [c.members[2]]),
      /permission denied/,
    );
  } finally {
    await c.db.close();
  }
});

test("failed frozen payout rolls back its ledger writes and retains the same locked quote for retry", async () => {
  const c = await setup();
  try {
    await c.seed();
    const initial = await c.report(),
      id = randomUUID();
    await c.db.query("select public.lock_salary_statement($1,$2)", [
      id,
      initial.signature,
    ]);
    const quoted = await c.report(),
      request = randomUUID();
    await c.db.exec(
      "reset role;create function private.fixture_reject_frozen() returns trigger language plpgsql as $$begin raise exception 'FROZEN_PAYOUT_FAILURE';end$$;create trigger fixture_reject_frozen before insert on public.treasury_payouts for each row execute function private.fixture_reject_frozen()",
    );
    await c.as(1);
    await assert.rejects(
      c.pay(request, c.members[2], "prime", quoted.signature),
      /FROZEN_PAYOUT_FAILURE/,
    );
    for (const t of [
      "treasury_payouts",
      "treasury_awards",
      "treasury_allocations",
      "salary_payment_requests",
    ])
      assert.equal(await c.count(t), 0, t);
    const after = await c.report();
    assert.equal(after.statement?.id, id);
    assert.equal(after.signature, quoted.signature);
    await c.db.exec(
      "reset role;drop trigger fixture_reject_frozen on public.treasury_payouts",
    );
    await c.as(1);
    await c.pay(request, c.members[2], "prime", quoted.signature);
    assert.equal(await c.count("treasury_payouts"), 1);
    const archive = await c.scalar<any>(
      "select public.salary_statement_report($1)",
      [id],
    );
    assert.equal(
      archive.rows.find((r: any) => r.id === c.members[2]).prime_paid,
      "0",
    );
    assert.equal(
      archive.rows.find((r: any) => r.id === c.members[2]).prime_projection,
      "100001",
    );
    await c.as(2);
    await assert.rejects(
      c.db.query("select public.salary_statement_report($1)", [id]),
      /FORBIDDEN/,
    );
  } finally {
    await c.db.close();
  }
});

test("Prime cutover transfers only unused gold, keeps locked wages and credits expense refunds exactly once", async () => {
  const c = await setup(true);
  try {
    const sql = await readFile("supabase/migrations/" + primeMigration, "utf8");
    const migrate = async () => {
      await c.db.exec("reset role");
      await c.db.exec(sql);
      await c.as(1);
    };
    const cash = () =>
      c.scalar<Record<string, string>>(
        "select public.treasury_lifetime_summary()",
      );
    const member = c.members[2],
      expense = randomUUID(),
      statement = randomUUID();
    const due = async () =>
      payrollDue(
        (await c.report()).rows.find((r) => r.id === member)!,
        "prime",
      );
    await c.event([member]);
    const paidSale = await c.sale("prime", 100000);
    await c.db.query(
      "select public.record_treasury_expense($1,30000,'Старый расход')",
      [expense],
    );
    await c.db.query("select public.lock_salary_statement($1,$2)", [
      statement,
      (await c.report()).signature,
    ]);
    await c.pay(randomUUID(), member, "prime", (await c.report()).signature);
    const pendingSale = await c.sale("prime", 150000000);
    await c.sale("mini_rb", 14567);
    assert.equal((await cash()).prime_units, "105000000");
    assert.equal((await cash()).guild_units, "45000000");
    assert.equal(await due(), "0");
    await migrate();
    await migrate();
    const totals = await cash();
    assert.equal(totals.prime_units, "150000000");
    assert.equal(totals.guild_units, "0");
    assert.equal(totals.guild_expense_units, "30000");
    assert.equal(totals.mini_units, "14567");
    assert.equal((await c.report()).statement?.id, statement);
    assert.equal(await due(), "0");
    assert.equal(await c.count("treasury_payouts"), 1);
    const split = (id: string) =>
      c.scalar<string>(
        "select fund_units || '/' || guild_units || '/' || legacy_guild_units from public.treasury_sales where id=$1",
        [id],
      );
    assert.equal(await split(paidSale), "70000/30000/30000");
    assert.equal(await split(pendingSale), "150000000/0/45000000");
    await c.db.query(
      "select public.close_salary_statement($1,'completed','')",
      [statement],
    );
    assert.equal(await due(), "150000000");
    const refund = () =>
      c.db.query("select public.void_treasury_expense($1,'Отмена расхода')", [
        expense,
      ]);
    await refund();
    await refund();
    assert.equal((await cash()).prime_units, "150030000");
    assert.equal((await cash()).guild_units, "0");
    assert.equal(await due(), "150030000");
    const fresh = await c.sale("prime", 33333);
    assert.equal(await split(fresh), "33333/0/0");
    assert.equal(await due(), "150063333");
    await c.db.query("select public.void_treasury_sale($1,'Отмена продажи')", [
      fresh,
    ]);
    assert.equal(await due(), "150030000");
    await c.pay(randomUUID(), member, "prime", (await c.report()).signature);
    assert.equal((await cash()).prime_units, "0");
    assert.equal((await cash()).mini_units, "14567");
    await assert.rejects(
      c.db.query("select private.transfer_prime_reserve($1)", [guild]),
      /permission denied/,
    );
  } finally {
    await c.db.close();
  }
});

test("Prime cutover keeps a partially spent deduction and ignores a voided sale", async () => {
  const c = await setup(true);
  try {
    await c.event([c.members[2]]);
    const sale = await c.sale("prime", 100003);
    await c.db.query(
      "select public.record_treasury_expense($1,5001,'Частичный расход')",
      [randomUUID()],
    );
    const cancelled = await c.sale("prime", 99999);
    await c.db.query("select public.void_treasury_sale($1,'Отмена продажи')", [
      cancelled,
    ]);
    await c.db.exec("reset role");
    await c.db.exec(
      await readFile("supabase/migrations/" + primeMigration, "utf8"),
    );
    assert.equal(
      await c.scalar(
        "select fund_units::text from public.treasury_sales where id=$1",
        [sale],
      ),
      "95002",
    );
    assert.equal(
      await c.scalar(
        "select guild_units::text from public.treasury_sales where id=$1",
        [cancelled],
      ),
      "29999",
    );
    assert.equal(
      await c.scalar(
        "select count(*)::int from public.audit_log where action='salary.prime_transfer'",
      ),
      1,
    );
    await c.as(1);
    const m = (await c.report()).rows.find((r) => r.id === c.members[2])!;
    assert.equal(payrollDue(m, "prime"), "95002");
  } finally {
    await c.db.close();
  }
});

test("already saved Mini bosses reclassify live attendance and salary, with previous payments intact", async () => {
  const c = await setup("beforeMini");
  try {
    const a = c.members[2],
      b = c.members[3];
    await c.event([b], 100, "prime");
    await c.event([b], 50, "mini_rb");
    await c.event([a], 100, "mini_rb", undefined, "Разъярённая Секехмет");
    await c.event([a], 100, "mini_rb", undefined, "Разъярённый Морфеос", "pvp");
    await c.event([b], 50, "mini_rb", undefined, "Разъярённая Марли");
    await c.sale("mini_rb", 100000);
    await c.sale("prime", 200000);
    const before = await c.report();
    const old = before.rows.find((r) => r.id === a)!;
    assert.equal(old.prime_total, 4);
    assert.equal(old.mini_total, 1);
    assert.equal(old.mini_eligible, false);
    await c.pay(randomUUID(), b, "prime", before.signature);
    const payments = async () =>
      (await c.db.query("select * from public.treasury_payouts order by id"))
        .rows;
    const paid = await payments();
    assert.ok(paid.length > 0);
    await c.db.exec("reset role");
    await c.db.exec(
      await readFile("supabase/migrations/" + miniMigration, "utf8"),
    );
    await c.as(1);
    const after = await c.report(),
      updated = after.rows.find((r) => r.id === a)!;
    assert.equal(updated.prime_total, 1);
    assert.equal(updated.mini_total, 4);
    assert.equal(updated.mini_present, 2);
    assert.equal(updated.prime_percentage, 0);
    assert.equal(updated.mini_percentage, 67);
    assert.equal(updated.prime_eligible, false);
    assert.equal(updated.mini_eligible, true);
    assert.equal(payrollDue(updated, "prime"), "0");
    assert.ok(BigInt(payrollDue(updated, "mini")) > 0n);
    const breakdown = await c.scalar<any>(
      "select public.salary_breakdown($1)",
      [a],
    );
    assert.equal(
      breakdown.activities.filter(
        (e: { source: string }) => e.source === "mini_rb",
      ).length,
      4,
    );
    assert.deepEqual(await payments(), paid);
  } finally {
    await c.db.close();
  }
});
