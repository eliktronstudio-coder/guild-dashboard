"use client";
import { useState } from "react";
import {
  parseGold,
  sourceName,
  formatGold,
  type TreasurySource,
} from "@/lib/treasury";
export function SaleAmount({
  source,
  label = "Общая сумма этой продажи, золото",
}: {
  source: TreasurySource;
  label?: string;
}) {
  const [value, setValue] = useState("");
  const amount = parseGold(value);
  return (
    <>
      <label>
        {label}
        <input
          name="amount"
          inputMode="decimal"
          required
          maxLength={16}
          pattern="[0-9]+([.,][0-9]{1,4})?"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Например, 100000"
        />
      </label>
      <p className="notice" aria-live="polite">
        {amount === null
          ? `Вся сумма поступит в казну «${sourceName(source)}».`
          : `В казну «${sourceName(source)}» поступит ${formatGold(amount)} зол.`}
      </p>
    </>
  );
}
