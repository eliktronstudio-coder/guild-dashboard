import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Routes } from "discord.js";
import { ImportWorkflow } from "../src/workflow.mjs";
import { reconcileActivities } from "../src/reconcile.mjs";
import { scanActivityChannel } from "../src/history.mjs";

const context = {
  channel: "channel",
  server: "server",
  parent: null,
  user: "bot",
};
const channel = { id: context.channel, guild_id: context.server };
const event = {
  event_id: randomUUID(),
  title: "АГЛ",
  weight: 50,
  url: "https://xd-guild.ru/events/example",
  startsAt: "2026-11-25T07:16:07",
};
function fixture() {
  const member = { id: randomUUID(), nickname: "Ронин" };
  const catalog = {
    members: [member],
    activities: [{ name: "АГЛ", id: randomUUID(), weight: 50, version: 1 }],
    drops: [],
  };
  const source = {
    id: "source",
    author: { id: "author" },
    content: "Агл",
    channel_id: "channel",
    timestamp: "2026-11-25T07:16:07.478Z",
    attachments: [
      { id: "img", filename: "img.png", url: "roster" },
      { id: "loot", filename: "loot.png", url: "loot" },
    ],
  };
  const draft = randomUUID();
  const reply = {
    id: "reply",
    author: { id: "bot", bot: true },
    content: "Проверьте",
    channel_id: "channel",
    message_reference: { message_id: "source", channel_id: "channel" },
    components: [{ components: [{ custom_id: "xd:" + draft + ":activity" }] }],
  };
  const history = [reply, source],
    writes = [],
    edits = [],
    downloads = [],
    drafts = new Map();
  drafts.set(draft, {
    id: draft,
    context,
    message: source.id,
    step: "choose",
    loot: { items: ["existing"] },
  });
  const records = [
    {
      message: source.id,
      decision: {
        caption: source.content,
        title: "АГЛ",
        timestamp: Date.parse(source.timestamp),
        images: 2,
        weight: 50,
        version: 1,
        sha: createHash("sha256").update("roster").digest("hex"),
        members: [member],
        guests: ["Гость"],
        size: 2,
      },
    },
  ];
  const rest = {
    async get(path) {
      if (path === Routes.channel(channel.id)) return channel;
      if (path === Routes.channelMessages(channel.id))
        return structuredClone(history);
      if (path === Routes.channelMessage(channel.id, reply.id)) return reply;
      if (path === Routes.channelMessage(channel.id, source.id)) return source;
      throw Error("unexpected resource");
    },
    async patch(path, { body }) {
      assert.equal(path, Routes.channelMessage(channel.id, reply.id));
      edits.push(body);
      return Object.assign(reply, body);
    },
  };
  const flow = new ImportWorkflow({
    store: {
      get: (id) => structuredClone(drafts.get(id)),
      put: (d) => drafts.set(d.id, structuredClone(d)),
    },
    site: async (op, payload) => {
      if (op === "context") return catalog;
      if (op === "lookup")
        return state.saved ?? { event_id: null, conflict: false };
      if (op === "import") {
        writes.push(payload);
        state.saved = event;
        return event;
      }
      throw Error("unexpected operation");
    },
    download: async (url) => {
      downloads.push(url);
      return Buffer.from(url);
    },
    prepareEvidence: async () => "data:image/jpeg;base64,/9j/2Q==",
  });
  const state = {
    records,
    flow,
    rest,
    context,
    history,
    member,
    catalog,
    source,
    reply,
    drafts,
    draft,
    writes,
    edits,
    downloads,
    run: async (apply = true) =>
      (await reconcileActivities({ ...state, apply })).results.map(
        (r) => r.outcome,
      ),
  };
  return state;
}
test("a dry run evaluates the reviewed screenshot without mutating drafts, attendance, inventory or Discord", async () => {
  const a = fixture();
  const initial = structuredClone(a.drafts);
  assert.deepEqual(await a.run(false), ["import"]);
  assert.deepEqual(a.downloads, ["roster"]);
  assert.deepEqual(a.writes, []);
  assert.deepEqual(a.edits, []);
  assert.deepEqual(a.drafts, initial);
});
test("apply imports the checked roster once and edits the original bot reply without a ping", async () => {
  const a = fixture();
  assert.deepEqual(await a.run(), ["import"]);
  assert.deepEqual(await a.run(), ["marked"]);
  assert.equal(a.writes.length, 1);
  const { activity, automatic, context } = a.writes[0];
  assert.equal(automatic, true);
  assert.equal(context.user, "bot");
  assert.deepEqual(activity.members, [a.member.id]);
  assert.deepEqual(activity.guests, ["Гость"]);
  assert.equal(activity.startsAt, event.startsAt);
  assert.equal(activity.coefficient, "0.50");
  assert.deepEqual(activity.loot, []);
  assert.equal(activity.evidence.length, 1);
  assert.equal(a.edits.length, 1);
  assert.deepEqual(a.edits[0].allowed_mentions, {
    parse: [],
    replied_user: false,
  });
  assert.ok(a.edits[0].content.includes(event.url));
  assert.deepEqual(a.edits[0].components, []);
  assert.equal(a.drafts.get(a.draft).event.event_id, event.event_id);
  assert.deepEqual(a.drafts.get(a.draft).loot, { items: ["existing"] });
});
test("restoring an archived link does not re-import, reactivate or classify screenshots", async () => {
  const a = fixture();
  a.records[0].decision = null;
  assert.deepEqual(await a.run(), ["review"]);
  a.saved = { ...event, archived: true };
  assert.deepEqual(await a.run(), ["restore"]);
  assert.deepEqual(a.downloads, []);
  assert.deepEqual(a.writes, []);
  assert.match(a.edits[0].content, /в архиве/);
});
test("a failed Discord edit is repairable by exact lookup, with no second website import", async () => {
  const a = fixture(),
    patch = a.rest.patch;
  a.rest.patch = async () => {
    throw Error("offline");
  };
  assert.deepEqual(await a.run(), ["ERROR"]);
  assert.equal(a.writes.length, 1);
  assert.equal(a.edits.length, 0);
  a.rest.patch = patch;
  assert.deepEqual(await a.run(), ["restore"]);
  assert.equal(a.writes.length, 1);
  assert.equal(a.edits.length, 1);
});
for (const [label, mutate, outcome] of [
  ["changed source", (a) => (a.source.content = "Кошка"), "REVIEW_CHANGED"],
  [
    "different image",
    (a) => (a.source.attachments[0].url = "other"),
    "IMAGE_CHANGED",
  ],
  ["deleted screenshot", (a) => a.history.pop(), "SOURCE_MISSING"],
  [
    "new coefficient",
    (a) => (a.catalog.activities[0].weight = 150),
    "CATALOG_STALE",
  ],
  [
    "player rename",
    (a) => (a.catalog.members = [{ ...a.member, nickname: "Иной" }]),
    "INVALID_ROSTER",
  ],
  [
    "member as guest",
    (a) => (a.records[0].decision.guests = ["Ронин"]),
    "INVALID_ROSTER",
  ],
  [
    "impossible roster size",
    (a) => a.records[0].decision.size++,
    "INVALID_ROSTER",
  ],
  [
    "existing selection",
    (a) => (a.drafts.get(a.draft).mode = "pvp"),
    "REVIEW_CHANGED",
  ],
  [
    "website duplicate",
    (a) => (a.saved = { event_id: null, conflict: true }),
    "DUPLICATE_ACTIVITY",
  ],
  [
    "source edited after scan",
    (a) => {
      const get = a.rest.get;
      a.rest.get = async (path, ...args) =>
        path === Routes.channelMessage("channel", "source")
          ? { ...a.source, content: "other" }
          : get(path, ...args);
    },
    "SOURCE_CHANGED",
  ],
  [
    "changed bot response",
    (a) => {
      const get = a.rest.get;
      a.rest.get = async (path, ...args) =>
        path === Routes.channelMessage("channel", "reply")
          ? { ...a.reply, edited_timestamp: "later" }
          : get(path, ...args);
    },
    "REPLY_CHANGED",
  ],
])
  test(label + " stops both the import and its success mark", async () => {
    const a = fixture();
    mutate(a);
    assert.deepEqual(await a.run(), [outcome]);
    assert.deepEqual(a.writes, []);
    assert.deepEqual(a.edits, []);
  });
test("history pagination joins old screenshots and replies by exact ID and author across page boundaries", async () => {
  const a = fixture();
  const noise = Array.from({ length: 99 }, (_, i) => ({
    id: "noise" + i,
    author: { id: "other" },
    channel_id: "channel",
    content: "hello",
  }));
  const other = {
    ...a.reply,
    id: "other",
    author: { id: "otherBot", bot: true },
    content: "Активность сохранена: bad",
  };
  const botCopy = {
    ...a.reply,
    id: "copy",
    message_reference: { message_id: a.source.id, channel_id: "elsewhere" },
    content: "Активность сохранена: bad",
  };
  const pages = [
    [a.reply, ...noise],
    [other, botCopy, a.source],
  ];
  const cursors = [];
  const rest = {
    get: async (_path, { query }) => {
      cursors.push(query.get("before"));
      return pages.shift();
    },
  };
  const { posts, scanned } = await scanActivityChannel({
    rest,
    channel,
    botId: "bot",
  });
  assert.equal(scanned, 103);
  assert.deepEqual(cursors, [null, "noise98"]);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].reply.id, a.reply.id);
  assert.equal(posts[0].alreadyMarked, false);
});
test("a bare screenshot accepts only an unambiguous same-author follow-up", async () => {
  const a = fixture();
  a.source.content = "";
  const response = {
    id: "name",
    content: "Агл",
    author: a.source.author,
    timestamp: "2026-11-25T07:16:09.000Z",
    channel_id: "channel",
  };
  a.history.unshift(response);
  const caption = async () =>
    (await scanActivityChannel({ rest: a.rest, channel, botId: "bot" }))
      .posts[0].caption;
  assert.equal(await caption(), "Агл");
  response.author = { id: "stranger" };
  assert.equal(await caption(), "");
  response.author = a.source.author;
  response.message_reference = { message_id: "source" };
  a.history.unshift({ ...response, id: "second", content: "Кошка" });
  assert.equal(await caption(), "");
});
