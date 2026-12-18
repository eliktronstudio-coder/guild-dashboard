import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftStore } from "../src/store.mjs";
test("unfinished imports survive four days, unrelated writes and a restart; saved summaries and processed message markers also remain available", (t) => {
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
    assert.equal(store.claimAutomaticMessage("guild", "source"), true);
    store.put(original);
    store.put({ id: "saved", event: { event_id: "actual-site-id" } });
    now += 4 * 86400000;
    store.put({ id: "other" });
    assert.deepEqual(store.get("pending"), original);
    store.close();
    store = draftStore(dir);
    assert.deepEqual(store.get("pending"), original);
    now += 400 * 86400000;
    store.put({ id: "later" });
    assert.deepEqual(store.get("pending"), original);
    assert.equal(store.get("saved").event.event_id, "actual-site-id");
    assert.equal(store.claimAutomaticMessage("guild", "source"), false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
