import { test } from "node:test";
import assert from "node:assert/strict";
import { sharedReviewInteraction } from "../src/shared-review-interaction.mjs";
import { ImportWorkflow } from "../src/workflow.mjs";
function input() {
  const edits = [];
  const raw = {
    customId: "xd:lost:images",
    user: { id: "participant" },
    guildId: "guild",
    channelId: "channel",
    message: {
      content: "Исходный разбор",
      components: [{ type: 1, components: [] }],
      reference: { messageId: "123456789012345678" },
    },
    async deferUpdate() {
      assert.equal(this, raw);
      this.deferred = true;
    },
    async editReply(p) {
      assert.equal(this, raw);
      edits.push(p);
      this.message.content = p.content;
      return p;
    },
    async reply() {
      throw Error("must not send a separate reply");
    },
    async followUp() {
      throw Error("must not send a separate followup");
    },
    async showModal(p) {
      assert.equal(this, raw);
      return p;
    },
  };
  return { raw, edits };
}
test("validation feedback uses the same message and preserves controls without duplicating uploads", async () => {
  const { raw, edits } = input(),
    ui = sharedReviewInteraction(raw);
  await ui.reply({ content: "Выберите параметры", flags: 64 });
  assert.equal(raw.deferred, true);
  assert.equal(edits.length, 1);
  assert.match(edits[0].content, /Выберите параметры/);
  assert.equal(edits[0].components, raw.message.components);
  assert.equal(edits[0].flags, undefined);
  await ui.editReply({
    content: "Текущий разбор",
    components: [{ type: 1, components: [] }],
    files: [{ name: "review.txt" }],
    attachments: [],
  });
  await ui.followUp({ content: "Проверьте ник", flags: 64 });
  assert.equal(edits.at(-1).content, "Проверьте ник\n\nТекущий разбор");
  assert.equal(edits.at(-1).files, undefined);
  assert.equal(edits.at(-1).attachments, undefined);
  assert.equal(await ui.showModal("modal"), "modal");
});
test("a deleted review restores its source into the original bot message with stable button IDs and no inference", async () => {
  const { raw, edits } = input();
  let draft,
    work = 0,
    fetches = 0;
  const source = {
    id: "123456789012345678",
    guildId: "guild",
    channelId: "channel",
    channel: { isThread: () => false },
    createdTimestamp: Date.now() - 4 * 86400000,
    attachments: new Map([
      [
        "photo",
        {
          id: "photo",
          name: "roster.png",
          url: "fresh-url",
          size: 10,
          contentType: "image/png",
        },
      ],
    ]),
  };
  const flow = new ImportWorkflow({
    store: {
      get: (id) => {
        if (!draft) throw Error("DRAFT_EXPIRED");
        assert.equal(id, "lost");
        return structuredClone(draft);
      },
      put: (d) => {
        draft = structuredClone(d);
      },
    },
    fetchMessage: async (context, id) => {
      fetches++;
      assert.equal(context.channel, "channel");
      assert.equal(id, source.id);
      return source;
    },
    site: async (op) => {
      assert.equal(op, "context");
      return {
        members: [],
        activities: [{ id: "a", name: "Рейд", weight: 100 }],
        drops: [],
      };
    },
    ocr: async () => {
      work++;
    },
    download: async () => {
      work++;
    },
  });
  await flow.handle(sharedReviewInteraction(raw));
  assert.equal(fetches, 1);
  assert.equal(work, 0);
  assert.equal(draft.id, "lost");
  assert.equal(draft.message, source.id);
  assert.equal(draft.attachments[0].url, "fresh-url");
  assert.equal(draft.step, "choose");
  assert.equal(edits.length, 2);
  assert.match(edits.at(-1).content, /этом же сообщении/);
  assert.ok(
    edits
      .at(-1)
      .components.flatMap((r) => r.components)
      .some((c) => c.custom_id === "xd:lost:images"),
  );
  raw.deferred = false;
  raw.customId = "xd:lost:images";
  await flow.handle(sharedReviewInteraction(raw));
  assert.match(edits.at(-1).content, /три поля/);
  assert.equal(work, 0);
  assert.equal(fetches, 1);
});
