import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { draftStore } from "../src/store.mjs";
import {
  recognizeIndependentRoster,
  manuallyReadRoster,
} from "../src/recognition.mjs";
const words = (image = "image-a", slot = "slot-a", text = "ClippedNa...") =>
  ["gray:rus+eng", "white:eng"].map((pass) => ({
    kind: "raid-cell",
    region: "0",
    imageKey: image,
    slotKey: slot,
    text,
    confidence: 95,
    pass,
    line: pass,
    unbiased: pass === "gray:rus+eng",
    clipped: text.endsWith("..."),
  }));
test("reading names does not depend on website membership and never fabricates account IDs", () => {
  const r = recognizeIndependentRoster(words("a", "a", "GuestFox"), []);
  assert.equal(r.members.length, 0);
  assert.deepEqual(r.guests, ["GuestFox"]);
  assert.equal(r.readings[0].visible, "GuestFox");
  assert.equal(r.readings[0].memberId, null);
  const clipped = recognizeIndependentRoster(words(), []);
  assert.equal(clipped.guests.length, 0);
  assert.equal(clipped.unresolved.length, 1);
  assert.equal(clipped.readings[0].visible, "ClippedNa...");
  const manual = manuallyReadRoster(
    "NewPlayer\n? CheckThis\nгость: Visitor",
    [],
  );
  assert.deepEqual(manual.guests, ["NewPlayer", "Visitor"]);
  assert.deepEqual(manual.unresolved, ["CheckThis"]);
});
test("confirmed names persist across restarts; clipped names retain memory suggestions but require review", () => {
  const dir = mkdtempSync(join(tmpdir(), "xd-names-"));
  let store = draftStore(dir);
  try {
    const reading = recognizeIndependentRoster(words(), []).readings[0];
    assert.equal(store.recallNickname("guild-a", reading).name, undefined);
    store.put({ id: "legacy", message: "preserved" });
    const confirmation = {
      scope: "guild-a",
      id: "manual-a",
      source: "message-a",
      actor: "user-a",
      names: ["ClippedNameFull"],
      corrections: [
        {
          key: reading.key,
          imageKey: reading.imageKey,
          name: "ClippedNameFull",
          variants: reading.variants,
        },
      ],
    };
    assert.equal(store.rememberNicknames(confirmation), true);
    assert.equal(store.rememberNicknames(confirmation), false);
    store.close();
    store = draftStore(dir);
    assert.equal(store.get("legacy").message, "preserved");
    const r = recognizeIndependentRoster(words(), [], {
      recall: (reading) => store.recallNickname("guild-a", reading),
    });
    assert.deepEqual(r.guests, []);
    assert.equal(r.readings[0].pending, true);
    assert.ok(r.readings[0].memoryCandidates.includes("ClippedNameFull"));
    assert.deepEqual(store.knownNicknames("guild-a"), ["ClippedNameFull"]);
    assert.deepEqual(store.knownNicknames("other-guild"), []);
    assert.equal(store.recallNickname("other-guild", reading).name, undefined);
  } finally {
    store.close();
    rmSync(dir, { recursive: true });
  }
});
test("repeated copies do not create independent training evidence, conflicts stay ambiguous and forgetting removes the bad mapping", () => {
  const dir = mkdtempSync(join(tmpdir(), "xd-aliases-")),
    store = draftStore(dir);
  try {
    const add = (id, image, name = "CorrectName") =>
      store.rememberNicknames({
        scope: "guild",
        id,
        source: id,
        actor: "human",
        names: [name],
        corrections: [
          {
            key: "slot-" + id,
            imageKey: image,
            name,
            variants: ["CorrcctName"],
          },
        ],
      });
    const reading = {
      key: "new-slot",
      imageKey: "new-image",
      visible: "CorrcctName",
      confidence: 90,
      variants: ["CorrcctName"],
    };
    add("a", "image-one");
    add("a-copy", "image-one");
    assert.equal(store.recallNickname("guild", reading).name, undefined);
    add("b", "image-two");
    assert.equal(store.recallNickname("guild", reading).name, "CorrectName");
    add("c", "image-three", "DifferentName");
    assert.equal(store.recallNickname("guild", reading).conflict, true);
    assert.equal(store.forgetNickname("guild", "DifferentName"), true);
    assert.equal(store.recallNickname("guild", reading).name, "CorrectName");
    assert.equal(store.nicknameMemoryStats("guild").names, 1);
    assert.equal(store.forgetNickname("guild", "CorrectName"), true);
    assert.equal(store.recallNickname("guild", reading).name, undefined);
    assert.equal(store.nicknameMemoryStats("guild").examples, 0);
  } finally {
    store.close();
    rmSync(dir, { recursive: true });
  }
});

function memoryFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "xd-confirmed-labels-"));
  const store = draftStore(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let confirmation = 0;
  const nickname = "Moonflower",
    members = [{ id: "moon", nickname }];
  function add(imageKey, variant, name = nickname, scope = "guild") {
    const id = "confirmed-" + ++confirmation;
    return store.rememberNicknames({
      scope,
      id,
      source: id,
      actor: "human",
      corrections: [{ key: id, imageKey, variants: [variant], name }],
    });
  }
  function read(text, extra = {}, current = members) {
    return recognizeIndependentRoster(
      [
        {
          text,
          kind: "raid-cell",
          slotKey: "fresh",
          imageKey: "current",
          uncertain: true,
          confidence: 30,
          unbiased: true,
          engine: "gpt",
          ...extra,
        },
      ],
      current,
      { recall: (r) => store.recallNickname("guild", r) },
    );
  }
  return { add, read, store, nickname, members };
}

test("only distinct historical images from this guild support a clipped or uncertain reading", (t) => {
  const { add, read, nickname, store, members } = memoryFixture(t);
  const pending = () => assert.equal(read("Moonf..").unresolved.length, 1);
  add("current", "Moonf..");
  add("one", "MOONF_");
  add("one", "Moonf.");
  add("other", "Moonf..", nickname, "elsewhere");
  pending();
  add("two", "Moonf...");
  const confirmed = read("Moonf..");
  assert.deepEqual(confirmed.members, members);
  assert.equal(confirmed.readings[0].origin, "confirmed-prefix");
  assert.equal(confirmed.readings[0].visible, "Moonf..");
  assert.equal(confirmed.readings[0].uncertain, true);
  assert.equal(confirmed.readings[0].status, "автосопоставлено");
  assert.equal(
    read("Moonf-", {}, [
      { id: "moon", nickname: "Sunshine", aliases: [nickname] },
    ]).members[0]?.nickname,
    "Sunshine",
  );
  for (const extra of [
    { confidence: 0 },
    { imageKey: "" },
    { unbiased: false },
    { kind: "header" },
    { engine: "tesseract" },
  ]) {
    assert.equal(read("Moonf..", extra).unresolved.length, 1);
  }
  for (const current of [
    [],
    [...members, { id: "second", nickname: "Moonfall" }],
    [...members, { id: "second", nickname: "Other", aliases: ["Moonfall"] }],
  ])
    assert.equal(read("Moonf..", {}, current).unresolved.length, 1);
  add("third", "Moonf--", "Moonfire");
  pending();
  store.forgetNickname("guild", "Moonfire");
  assert.deepEqual(read("Moonf-").members, members);
  store.forgetNickname("guild", nickname);
  pending();
});

test("several prior corrections of a repeated misreading must still match an isolated account", (t) => {
  const { add, read, members } = memoryFixture(t);
  for (const id of ["one", "two"]) add(id, "Moonflawer");
  assert.equal(read("Moonflawer").unresolved.length, 1);
  add("three", "Moonflawer");
  assert.deepEqual(read("Moonflawer").members, members);
  assert.equal(read("Moonflawer", { clipped: true }).unresolved.length, 1);
  assert.equal(
    read("Moonflawer", {}, [
      ...members,
      { id: "other", nickname: "Moonflywer" },
    ]).unresolved.length,
    1,
  );
  for (const id of ["one", "two", "three"]) add(id, "Different");
  assert.equal(read("Different").unresolved.length, 1);
});

test("a repeated one-letter prefix error still requires three human examples and a clear match", (t) => {
  const { add, read, members } = memoryFixture(t);
  for (const id of ["one", "two"]) add(id, "Moonfloq..");
  assert.equal(read("Moonfloq_").unresolved.length, 1);
  add("three", "Moonfloq-");
  assert.deepEqual(read("Moonfloq..").members, members);
  assert.equal(
    read("Moonfloq..", {}, [...members, { id: "other", nickname: "Moonfloss" }])
      .unresolved.length,
    1,
  );
});
test("a correction to a guest cannot fall back to automatic matching of a different current member", (t) => {
  const { add, read } = memoryFixture(t);
  add("one", "Moonflo..", "Moonfloss");
  const result = read("Moonflo..", { confidence: 96, uncertain: false });
  assert.equal(result.unresolved.length, 1);
  assert.deepEqual(result.members, []);
});

test("leader mapping survives restart, is restricted to the configured clipped prefix and can be removed", () => {
  const dir = mkdtempSync(join(tmpdir(), "xd-leader-rule-"));
  let store = draftStore(dir);
  try {
    const members = [
      { id: "a", nickname: "Camera" },
      { id: "b", nickname: "Carpet" },
    ];
    const cell = {
      slotKey: "k",
      kind: "raid-cell",
      confidence: 30,
      uncertain: true,
      engine: "gpt",
      unbiased: true,
      clipped: true,
      raidLeader: true,
      text: "Са..",
    };
    const read = (data, others = []) =>
      recognizeIndependentRoster([{ ...cell, ...data }, ...others], members, {
        recall: (r) => store.recallNickname("one", r),
      });
    assert.throws(
      () => store.setRaidLeader("one", "C", "a"),
      /INVALID_LEADER_RULE/,
    );
    store.setRaidLeader("one", "Ca", "a");
    store.close();
    store = draftStore(dir);
    for (const text of ["Ca..", "Са…", "ca", "Сa_", "👑💰Са.❤️", "Са❤️"]) {
      const result = read({ text });
      assert.equal(result.members[0]?.id, "a", text);
      assert.equal(result.readings[0].origin, "raid-leader");
    }
    assert.equal(
      read({ text: "👑💰Ca.❤", raidLeader: undefined }).members[0]?.id,
      "a",
    );
    for (const data of [
      { text: "C.." },
      { text: "Ca_2" },
      { text: "Cart.." },
      { text: "C.a" },
      { engine: "other" },
      { confidence: 29 },
      { confidence: NaN },
      { kind: "text" },
      { unbiased: false },
    ]) {
      assert.equal(read(data).members.length, 0, JSON.stringify(data));
    }
    assert.equal(read({}, [{ ...cell, text: "Car.." }]).members.length, 0);
    store.rememberNicknames({
      scope: "one",
      id: "choice",
      source: "historical",
      actor: "human",
      corrections: [
        { key: "k", name: "Carpet", variants: ["Са.."], imageKey: "different" },
      ],
    });
    assert.equal(read({}).members.length, 0);
    assert.equal(
      read({
        text: "Ca",
        uncertain: false,
        confidence: 96,
        clipped: false,
        raidLeader: false,
      }).members.length,
      0,
    );
    store.clearRaidLeader("one");
    assert.equal(read({ slotKey: "fresh" }).members.length, 0);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
