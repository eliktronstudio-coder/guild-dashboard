import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftStore } from "../src/store.mjs";
test("unfinished imports survive four days, unrelated writes and a restart; only old saved summaries are cleaned", (t) => {
  let now = Date.UTC(2026, 10, 20);
  t.mock.method(Date, "now", () => now);
  const dir = mkdtempSync(join(tmpdir(), "xd-retention-"));
  let store = draftStore(dir);
  try {
    const original = {
      id: "pending",
      roster: { members: [{ id: "member", nickname: "Игрок" }] },
      step: "choose",
      activity: { id: "chosen" },
      mode: "raid",
      source: "prime",
    };
    store.put(original);
    store.put({ id: "saved", event: { event_id: "actual-site-id" } });
    now += 4 * 86400000;
    store.put({ id: "other" });
    assert.deepEqual(store.get("pending"), original);
    store.close();
    store = draftStore(dir);
    assert.deepEqual(store.get("pending"), original);
    now += 40 * 86400000;
    store.put({ id: "later" });
    assert.deepEqual(store.get("pending"), original);
    assert.throws(() => store.get("saved"), /DRAFT_EXPIRED/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
