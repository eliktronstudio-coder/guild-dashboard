import test from "node:test";
import assert from "node:assert/strict";
import {
  recognizeIndependentRoster,
  refreshExactRoster,
} from "../src/recognition.mjs";
const recognize = (text, names, extra = {}) =>
  recognizeIndependentRoster(
    [
      {
        text,
        confidence: 96,
        engine: "gpt",
        kind: "raid-cell",
        slotKey: "one",
        unbiased: true,
        ...extra,
      },
    ],
    names.map((nickname, i) => ({ id: String(i), nickname })),
  );
test("clear isolated similar names and long unique prefixes auto-match without losing image text", () => {
  for (const [raw, nickname, extra] of [
    ["Potatoo", "Potatooo", {}],
    ["Cartell", "Cartelll", {}],
    ["Сертрал…", "Сертралин", { clipped: true }],
  ]) {
    const r = recognize(raw, [nickname], extra);
    assert.equal(r.members[0]?.nickname, nickname);
    assert.equal(r.unresolved.length, 0);
    assert.equal(r.readings[0].visible, raw.normalize("NFKC"));
    assert.equal(r.readings[0].origin, "automatic-similar");
    assert.equal(r.readings[0].status, "автосопоставлено");
  }
});
test("ambiguous candidates, poor readings and short prefixes stay unresolved", () => {
  for (const [raw, names, extra] of [
    ["Cartel", ["Cartell", "Cartelll"], {}],
    ["Сертрол_", ["Сертрал", "Сертралин"], { uncertain: true }],
    ["Cartell", ["Cartelll"], { confidence: 60 }],
    ["Cartell", ["Cartelll"], { uncertain: true }],
    ["Cartell", ["Cartelll"], { unbiased: false }],
    ["Cart…", ["Cartelll"], { clipped: true }],
    ["Cartell", ["Cartelll"], { engine: "tesseract" }],
  ]) {
    const r = recognize(raw, names, extra);
    assert.equal(r.members.length, 0);
    assert.equal(r.unresolved.length, 1);
  }
});

test("visual alphabet differences use the same skeleton for ranking and automatic acceptance", () => {
  const r = recognize("Pоtatoo", ["Potatooo"]); // Cyrillic о in a Latin name.
  assert.equal(r.members[0]?.nickname, "Potatooo");
  assert.equal(r.readings[0].origin, "automatic-similar");
  assert.equal(recognize("Pоtatoo", ["Potatoo", "Potatooo"]).members.length, 0);
});
test("current exact roster and rename aliases override stale remembered guest names", () => {
  const word = {
    text: "Слакислаки",
    confidence: 96,
    engine: "gpt",
    kind: "raid-cell",
    slotKey: "one",
    unbiased: true,
  };
  const r = recognizeIndependentRoster(
    [word],
    [{ id: "same-player", nickname: "Aniris", aliases: ["Слакислаки"] }],
    { recall: () => ({ name: "Слакислаки" }) },
  );
  assert.equal(r.members[0]?.id, "same-player");
  assert.equal(r.readings[0].name, "Aniris");
  assert.deepEqual(r.guests, []);
  const current = recognizeIndependentRoster(
    [{ ...word, text: "Aniris" }],
    [{ id: "same-player", nickname: "Aniris" }],
    { recall: () => ({ name: "Слакислаки" }) },
  );
  assert.equal(current.members[0]?.id, "same-player");
  assert.deepEqual(current.guests, []);
  const conflict = recognizeIndependentRoster(
    [word],
    [
      { id: "a", nickname: "FirstName", aliases: ["Слакислаки"] },
      { id: "b", nickname: "SecondName", aliases: ["Слакислаки"] },
    ],
  );
  assert.equal(conflict.members.length, 0);
  assert.equal(conflict.unresolved.length, 1);
});

test("low-confidence GPT names must be full, literal and isolated in the registry", () => {
  const flags = { uncertain: true, confidence: 30 };
  for (const [raw, names, extra] of [
    ["Cartell", ["Cartell", "Cartelll"], {}],
    ["Cartelll", ["Cartell", "Cartelll"], {}],
    ["Fаor", ["Faor"], {}], // Cyrillic а differs from registry spelling.
    ["Faor", ["Faor"], { clipped: true }],
    ["Faor", ["Faor"], { unbiased: false }],
    ["Faor", ["Faor"], { kind: "text" }],
    ["Faor", ["Faor"], { engine: "tesseract" }],
    ["Fa", ["Fa"], {}],
  ]) {
    const r = recognize(raw, names, { ...flags, ...extra });
    assert.deepEqual(r.unresolved, [raw]);
    assert.deepEqual(r.members, []);
    assert.deepEqual(r.guests, []);
  }
});

test("reopening a legacy draft resolves only pending exact readings, once per member", () => {
  const members = [{ id: "p", nickname: "Aniris", aliases: ["Слакислаки"] }];
  const raw = ["Слакислаки", "Aniris", "Aniri", "Manual", "Ignored"];
  const readings = raw.map((visible, i) => ({
    visible,
    key: String(i),
    pending: i < 3,
    ignored: i === 4,
    uncertain: true,
    confidence: 30,
    verifiedCell: true,
    engine: "gpt",
    unbiased: true,
  }));
  const roster = {
    members: [],
    guests: ["Manual"],
    readings,
    unresolved: raw.slice(0, 3),
    unresolvedKeys: ["0", "1", "2"],
  };
  const draft = { catalog: { members }, roster };
  refreshExactRoster(draft);
  refreshExactRoster(draft);
  assert.deepEqual(roster.members, members);
  assert.deepEqual(roster.guests, ["Manual"]);
  assert.deepEqual(roster.unresolved, ["Aniri"]);
  assert.deepEqual(roster.unresolvedKeys, ["2"]);
  assert.deepEqual(
    readings.slice(0, 2).map((r) => [r.memberId, r.name, r.status]),
    [
      ["p", "Aniris", "точно"],
      ["p", "Aniris", "точно"],
    ],
  );
  assert.equal(readings[2].pending, true);
  assert.equal(readings[3].origin, undefined);
  assert.equal(readings[4].ignored, true);
});

test("long and isolated clipped labels can cover half a name, never a competing alias", () => {
  const clipped = { clipped: true };
  const full = "Светочзвезды";
  const r = recognize("Светоч..", [full], clipped);
  assert.equal(r.members[0]?.nickname, full);
  for (const [text, names, flags] of [
    ["Светоч..", [full + "а"], clipped],
    ["Свето..", [full], clipped],
    ["Светоч..", [full, "Светочлуны"], clipped],
    ["Светоч..", [full, "Светоклуны"], clipped],
    ["Светоч..", [full], { ...clipped, uncertain: true, confidence: 30 }],
    ["Светоч..", [full], { ...clipped, unbiased: false }],
  ]) {
    const pending = recognize(text, names, flags);
    assert.deepEqual(pending.members, [], text + " " + names);
    assert.deepEqual(pending.unresolved, [text]);
  }
});

test("two visible letters provide manual choices even across alphabets and never choose a member", () => {
  for (const text of ["Ca..", "Са_", "👑Ca❤"]) {
    const r = recognize(text, ["Carpet", "Moonbeam", "Camera"], {
      uncertain: true,
    });
    assert.deepEqual(r.unresolved, [text]);
    assert.deepEqual(r.members, []);
    assert.deepEqual(
      r.readings[0].suggestions.map((m) => m.nickname),
      ["Camera", "Carpet"],
    );
  }
  assert.deepEqual(recognize("C..", ["Carpet"]).readings[0].suggestions, []);
});

test("a remembered spelling with equally similar current registered names still needs a choice", () => {
  const names = ["Лапилапи", "Лопалопа"];
  const members = names.map((nickname) => ({ nickname, id: nickname }));
  const r = recognizeIndependentRoster(
    [
      {
        kind: "raid-cell",
        text: "Лапалопи",
        engine: "gpt",
        confidence: 96,
        unbiased: true,
        slotKey: "test",
      },
    ],
    members,
    { recall: () => ({ name: names[0] }) },
  );
  assert.equal(r.unresolved.length, 1);
  assert.deepEqual(r.members, []);
});
