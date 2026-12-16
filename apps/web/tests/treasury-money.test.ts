import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseGold,
  formatGold,
  goldInput,
  inventorySaleTotal,
} from "../src/lib/treasury";
test("gold parsing is exact, accepts comma, rejects precision loss and invalid values", () => {
  assert.equal(parseGold("100000"), "1000000000");
  assert.equal(parseGold("0,0001"), "1");
  assert.equal(parseGold("10.205"), "102050");
  assert.equal(parseGold("10000000000"), "100000000000000");
  for (const v of [
    "",
    "-1",
    "1e5",
    "1.00001",
    "NaN",
    "1 000",
    "10000000000.0001",
    "Infinity",
    "1,2.3",
  ])
    assert.equal(parseGold(v), null, v);
});
test("large totals format without floating point", () => {
  assert.equal(goldInput("100000000000000000001"), "10000000000000000.0001");
  assert.equal(formatGold("1000000000"), "100\u202f000");
});

test("inventory quantity times price is exact for decimals, maximums and one-unit amounts", () => {
  assert.equal(inventorySaleTotal(5, "150"), "7500000");
  assert.equal(inventorySaleTotal("3", "0,1"), "3000");
  assert.equal(inventorySaleTotal(3, "0.0001"), "3");
  assert.equal(inventorySaleTotal(1000000, "10000"), "100000000000000");
  for (const q of ["", "NaN", "1.5", "1e3", "-1", "0", "1000001"])
    assert.equal(inventorySaleTotal(q, "150"), null);
  for (const price of [
    "",
    "0",
    "-1",
    "1.00001",
    "Infinity",
    "10000000000.0001",
  ])
    assert.equal(inventorySaleTotal(1, price), null);
  assert.equal(inventorySaleTotal(2, "10000000000"), null);
});
