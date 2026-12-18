import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { automaticImports } from "../src/automatic.mjs";
import { ImportWorkflow } from "../src/workflow.mjs";
import { draftStore } from "../src/store.mjs";

const event = {
  event_id: randomUUID(),
  url: "https://xd-guild.ru/events/example",
  weight: 50,
  title: "АГЛ",
  startsAt: "2026-11-25T07:16:07",
};
const word = {
  text: "Ронин",
  kind: "raid-cell",
  confidence: 96,
  line: "0",
  engine: "gpt",
  unbiased: true,
  slotKey: "slot",
};
function setup(t, content = "АГЛ", overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "xd-autosave-"));
  const store = draftStore(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const catalog = {
    members: [{ id: randomUUID(), nickname: "Ронин" }],
    activities: [{ name: "АГЛ", id: randomUUID(), weight: 50, version: 1 }],
    drops: [],
  };
  const writes = [],
    edits = [],
    scans = [],
    errors = [],
    messages = new Map();
  const channel = {
    id: "channel",
    guildId: "server",
    isThread: () => false,
    messages: { fetch: async ({ message: id }) => messages.get(id) },
  };
  const source = {
    id: "source",
    content,
    guildId: "server",
    channelId: "channel",
    channel,
    createdTimestamp: Date.parse("2026-11-25T07:16:07.478Z"),
    author: { id: "author" },
    client: { user: { id: "bot" } },
    attachments: new Map([
      ["img", { name: "img.png", url: "img", size: 111, id: "img" }],
    ]),
    async reply(payload) {
      edits.push(payload);
      const reply = {
        id: "reply",
        author: { id: "bot", bot: true },
        reference: { messageId: "source" },
        edit: async (body) => edits.push(body),
      };
      messages.set(reply.id, reply);
      return reply;
    },
  };
  messages.set("source", source);
  function text({
    delay = 2000,
    author = "author",
    reply = false,
    content = "АГЛ",
  } = {}) {
    const m = {
      ...source,
      content,
      attachments: new Map(),
      author: { id: author },
      id: randomUUID(),
      createdTimestamp: source.createdTimestamp + delay,
      ...(reply ? { reference: { messageId: "source" }, type: 19 } : {}),
    };
    messages.set(m.id, m);
    return m;
  }
  const flow = new ImportWorkflow({
    store,
    site: async (op, payload) => {
      if (op === "context") return catalog;
      if (op === "lookup")
        return (
          overrides.lookup?.(payload, writes) ?? {
            event_id: null,
            conflict: false,
          }
        );
      if (op !== "import") throw Error("unexpected operation");
      writes.push(payload);
      return overrides.import ? overrides.import(payload) : event;
    },
    fetchMessage: async () => overrides.fetch?.(source) ?? source,
    download: async (url) => Buffer.from(url),
    prepareEvidence: async () => "data:image/jpeg;base64,/9j/2Q==",
    ocr: async (_, opts) => {
      scans.push(opts);
      return {
        words: opts.roster ? [word] : [],
        text: "",
        ...overrides.vision,
      };
    },
  });
  const incoming = automaticImports({
    flow,
    store,
    allowed: (c) => c.id === "channel",
    onError: () => errors.push(true),
  });
  const draft = () => store.get(store.automaticDraft("server", "source"));
  return {
    source,
    flow,
    store,
    draft,
    catalog,
    text,
    incoming,
    writes,
    edits,
    errors,
    scans,
  };
}

test("a named roster saves once, using the original timestamp, website category, bot identity and no loot", async (t) => {
  const a = setup(t, "АГЛ х1,5");
  await a.incoming(a.source);
  await a.incoming(a.source);
  assert.deepEqual(a.errors, []);
  assert.equal(a.scans.length, 1);
  assert.equal(a.writes.length, 1, a.edits.at(-1)?.content);
  const { activity, context, automatic, message } = a.writes[0];
  assert.equal(automatic, true);
  assert.equal(context.user, "bot");
  assert.equal(message, a.source.id);
  assert.equal(activity.startsAt, event.startsAt);
  assert.equal(activity.coefficient, "1.50");
  assert.equal(activity.kind, "raid");
  assert.equal(activity.source, "mini_rb");
  assert.deepEqual(activity.members, [a.catalog.members[0].id]);
  assert.deepEqual(activity.loot, []);
  assert.equal(activity.evidence.length, 1);
  assert.equal(a.draft().event.event_id, event.event_id);
  assert.deepEqual(a.store.knownNicknames("server"), []);
  const last = a.edits.at(-1);
  assert.match(last.content, /Активность сохранена: https:/);
  assert.match(last.content, /10:16 \(МСК\)/);
  assert.match(last.content, /×1,5/);
  assert.deepEqual(last.components, []);
  assert.ok(
    a.edits.every(
      (e) => !e.allowedMentions.repliedUser && !e.allowedMentions.parse.length,
    ),
  );
});
for (const method of ["edit", "reply", "next"])
  test(
    "an author's " + method + " supplies the missing name without another scan",
    async (t) => {
      const a = setup(t, "");
      await a.incoming(a.source);
      assert.equal(a.draft().step, "choose");
      if (method === "edit") {
        a.source.content = "АГЛ";
        await a.incoming.update(a.source);
      } else
        await a.incoming(
          a.text({
            reply: method === "reply",
            delay: method === "reply" ? 120000 : 60000,
          }),
        );
      assert.deepEqual(a.errors, []);
      assert.equal(a.writes.length, 1, a.edits.at(-1).content);
      assert.equal(a.writes[0].activity.coefficient, "0.50");
      assert.equal(a.scans.length, 1);
      assert.equal(
        a.edits.filter((p) => p.content.startsWith("Распознаю скриншоты:"))
          .length,
        1,
      );
    },
  );
test("unrelated captions, expired adjacency and manual edits cannot publish someone else's draft", async (t) => {
  const a = setup(t, "");
  await a.incoming(a.source);
  await a.incoming(a.text({ delay: 60001 }));
  await a.incoming(a.text({ author: "stranger", reply: true }));
  const d = a.draft();
  d.manuallyEdited = true;
  a.store.put(d);
  await a.incoming(a.text({ reply: true }));
  assert.equal(a.writes.length, 0);
  assert.equal(a.draft().step, "choose");
});
test("a changed nickname or alias on the site cannot silently assign a delayed caption to someone else", async (t) => {
  const a = setup(t, "");
  await a.incoming(a.source);
  a.catalog.members[0].nickname = "Другой";
  await a.incoming(a.text({ reply: true }));
  assert.equal(a.writes.length, 0);
  assert.match(a.edits.at(-1).content, /Состав сайта изменился/);
});
for (const [label, overrides] of [
  ["uncertain", { vision: { words: [{ ...word, uncertain: true }] } }],
  [
    "unreadable",
    { vision: { words: [word, { ...word, slotKey: "second", text: "??" }] } },
  ],
  [
    "duplicate player",
    { vision: { words: [word, { ...word, slotKey: "second" }] } },
  ],
  ["vision unavailable", { vision: { failed: true, words: [] } }],
  ["image changed", { fetch: (s) => ({ ...s, attachments: new Map() }) }],
  ["name changed", { fetch: (s) => ({ ...s, content: "Кракен" }) }],
  [
    "duplicate image or nearby event",
    { lookup: (p) => ({ event_id: null, conflict: !!p.title }) },
  ],
  [
    "lost response without a site record",
    {
      import: () => {
        throw Error("timeout");
      },
    },
  ],
])
  test(
    label + " stays in the same review without a success link",
    async (t) => {
      const a = setup(t, "АГЛ", overrides);
      await a.incoming(a.source);
      assert.equal(a.writes.length, overrides.import ? 1 : 0);
      assert.equal(a.draft().step, "review");
      assert.equal(a.draft().event, undefined);
      assert.doesNotMatch(a.edits.at(-1).content, /Активность сохранена/);
      assert.ok(a.edits.at(-1).components.length);
    },
  );
test("a second image remains editable as loot, never silently dropped", async (t) => {
  const a = setup(t);
  a.source.attachments.set("loot", {
    id: "loot",
    name: "loot.jpg",
    url: "loot",
    size: 99,
  });
  await a.incoming(a.source);
  assert.equal(a.writes.length, 0);
  assert.equal(a.draft().source, "mini_rb");
  assert.equal(a.draft().step, "review");
  assert.equal(a.scans.length, 2);
  assert.match(a.edits.at(-1).content, /скриншоты дропа/);
});
test("an exact archived import restores the original link before OCR", async (t) => {
  const a = setup(t, "АГЛ", { lookup: () => ({ ...event, archived: true }) });
  await a.incoming(a.source);
  assert.equal(a.writes.length, 0);
  assert.equal(a.scans.length, 0);
  assert.match(a.edits.at(-1).content, /в архиве/);
});
test("a lost HTTP response recovers the exact site's link without a second write", async (t) => {
  const a = setup(t, "АГЛ", {
    lookup: (_, w) => (w.length ? event : null),
    import: () => {
      throw Error("timeout");
    },
  });
  await a.incoming(a.source);
  assert.equal(a.writes.length, 1);
  assert.ok(a.draft().alreadySaved);
  assert.match(a.edits.at(-1).content, /Активность сохранена/);
});
test("an unavailable preflight leaves a review and cannot be bypassed with a caption", async (t) => {
  const a = setup(t, "АГЛ", {
    lookup: () => {
      throw Error("LOOKUP_FAILED");
    },
  });
  await a.incoming(a.source);
  await a.incoming.update(a.source);
  assert.equal(a.writes.length, 0);
  assert.match(a.edits.at(-1).content, /сверить/);
});

function reviewedDraft(t, { content = "АГЛ", extraWords = [] } = {}) {
  const label = {
    ...word,
    text: "Moonf..",
    imageKey: "current",
    clipped: true,
    uncertain: true,
    confidence: 30,
  };
  const a = setup(t, content, { vision: { words: [label, ...extraWords] } });
  a.catalog.members[0].nickname = "Moonflower";
  for (const [imageKey, variant] of [
    ["one", "Moonf_"],
    ["two", "Moonf..."],
  ]) {
    a.store.rememberNicknames({
      scope: "server",
      id: imageKey,
      actor: "human",
      source: imageKey,
      corrections: [
        { key: imageKey, imageKey, name: "Moonflower", variants: [variant] },
      ],
    });
  }
  return a;
}
test("a corroborated prefix can auto-save a complete roster without teaching itself", async (t) => {
  const a = reviewedDraft(t);
  const before = a.store.nicknameMemoryStats("server");
  await a.incoming(a.source);
  assert.deepEqual(a.errors, []);
  assert.equal(a.writes.length, 1, a.edits.at(-1)?.content);
  assert.deepEqual(a.writes[0].activity.members, [a.catalog.members[0].id]);
  assert.equal(a.draft().roster.readings[0].origin, "confirmed-prefix");
  assert.deepEqual(a.store.nicknameMemoryStats("server"), before);
});
test("a new competing alias invalidates a reviewed prefix before a delayed caption", async (t) => {
  const a = reviewedDraft(t, { content: "" });
  await a.incoming(a.source);
  a.catalog.members.push({
    id: "other",
    nickname: "Other",
    aliases: ["Moonfall"],
  });
  await a.incoming(a.text({ reply: true }));
  assert.deepEqual(a.errors, []);
  assert.equal(a.writes.length, 0);
  assert.equal(a.scans.length, 1);
  assert.deepEqual(a.draft().roster.unresolved, ["Moonf.."]);
  assert.match(a.edits.at(-1).content, /Состав сайта изменился/);
});
test("a second reading of the same player still blocks automatic publication", async (t) => {
  const a = reviewedDraft(t, {
    extraWords: [{ ...word, text: "Moonflower", slotKey: "second" }],
  });
  await a.incoming(a.source);
  assert.deepEqual(a.errors, []);
  assert.equal(a.writes.length, 0);
  assert.match(a.edits.at(-1).content, /повторяющиеся ники/);
});
test("a clipped two-letter label opens a choice in the same Discord reply", async (t) => {
  const a = setup(t, "АГЛ", {
    vision: {
      words: [{ ...word, text: "Са..", uncertain: true, confidence: 30 }],
    },
  });
  a.catalog.members.push(
    { id: "a", nickname: "Camera" },
    { id: "b", nickname: "Carpet" },
  );
  await a.incoming(a.source);
  assert.equal(a.writes.length, 0);
  assert.deepEqual(a.errors, []);
  const options = a.edits.at(-1).components[1].components[0].options;
  assert.deepEqual(
    options.slice(0, 2).map((o) => o.value),
    ["a", "b"],
  );
  assert.equal(
    a.edits.filter((p) => p.content.startsWith("Распознаю скриншоты")).length,
    1,
  );
});

function withLeader(t, readings, server = "server") {
  const a = setup(t, "АГЛ", {
    vision: {
      words: readings.map((r, i) => ({
        ...word,
        slotKey: "slot-" + i,
        line: String(i),
        ...r,
      })),
    },
  });
  a.catalog.members.push(
    { id: "a", nickname: "Camera" },
    { id: "b", nickname: "Carpet" },
  );
  a.store.setRaidLeader(server, "Ca", "a");
  return a;
}
const short = { text: "Са..", uncertain: true, confidence: 30, clipped: true };
test("a crown belongs to its own slot even outside the first group", async (t) => {
  const a = withLeader(t, [word, { ...short, raidLeader: true, group: 4 }]);
  await a.incoming(a.source);
  assert.deepEqual(a.errors, []);
  assert.equal(a.writes.length, 1, a.edits.at(-1)?.content);
  assert.deepEqual(a.writes[0].activity.members, [
    a.catalog.members[0].id,
    "a",
  ]);
  assert.equal(a.draft().roster.readings[1].origin, "raid-leader");
  assert.deepEqual(a.store.knownNicknames("server"), []);
});
test("a short name in the first slot, a crown elsewhere, another guild and conflicting leaders all stay manual", async (t) => {
  for (const [words, scope] of [
    [[short]],
    [[short, { ...word, raidLeader: true }]],
    [[{ ...short, raidLeader: true }], "another"],
    [
      [
        { ...short, raidLeader: true },
        { ...word, raidLeader: true },
      ],
    ],
    [[{ ...short, text: "💰Ca❤" }]],
    [[{ ...short, text: "👑Ca…", raidLeader: false }]],
  ]) {
    const a = withLeader(t, words, scope);
    await a.incoming(a.source);
    assert.deepEqual(a.errors, []);
    assert.equal(a.writes.length, 0);
    const r = a.draft().roster.readings[0];
    assert.equal(r.pending, true);
    assert.deepEqual(
      r.suggestions.map((m) => m.id),
      ["a", "b"],
    );
  }
});
test("a crown never overrides a full different name or a competing exact short name", async (t) => {
  const a = withLeader(t, [{ ...word, text: "Carpet", raidLeader: true }]);
  await a.incoming(a.source);
  assert.deepEqual(a.writes[0].activity.members, ["b"]);
  for (const mutate of [
    (members) => members.push({ id: "c", nickname: "Ca" }),
    (members) => members.push({ id: "c", nickname: "Other", aliases: ["Са"] }),
    (members) => (members.find((m) => m.id === "a").nickname = "Piano"),
    (members) => members.splice(1, 1),
  ]) {
    const b = withLeader(t, [{ ...short, raidLeader: true }]);
    mutate(b.catalog.members);
    await b.incoming(b.source);
    assert.equal(b.writes.length, 0);
    assert.equal(b.draft().roster.readings[0].pending, true);
  }
});
test("a duplicated leader or differing image count also prevents automatic attendance", async (t) => {
  const a = withLeader(t, [{ ...short, raidLeader: true }, { text: "Camera" }]);
  await a.incoming(a.source);
  assert.equal(a.writes.length, 0);
  assert.match(a.edits.at(-1).content, /повторяющиеся ники/);
  const b = withLeader(t, [
    { ...short, raidLeader: true, countMismatch: true },
  ]);
  await b.incoming(b.source);
  assert.equal(b.writes.length, 0);
  assert.match(b.edits.at(-1).content, /Количество игроков/);
});
