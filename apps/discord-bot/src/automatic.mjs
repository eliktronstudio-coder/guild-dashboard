import { isScreenshot } from "./automatic-activity.mjs";

const mentions = { parse: [], repliedUser: false };
const editor = (reply) => (payload) => {
  const { flags, ...body } = payload;
  return reply.edit({ ...body, allowedMentions: mentions });
};

// Only an untouched draft can accept a delayed caption. Never spend vision
// budget twice, and never let a later message overwrite a member's edits.
export function automaticImports({ flow, store, allowed, onError = () => {} }) {
  let queue = Promise.resolve();
  const previous = new Map();
  const eligible = (m) =>
    m.author?.id &&
    allowed(m.channel) &&
    !m.author.bot &&
    !m.webhookId &&
    !m.system &&
    !m.messageSnapshots?.size &&
    (m.type == null || [0, 19].includes(m.type));
  function enqueue(message, work) {
    queue = queue
      .then(() => {
        if (eligible(message)) return work();
      })
      .catch(() => onError());
    return queue;
  }
  function caption(message, sourceId) {
    if (!sourceId || !message.content?.trim() || !message.client?.user?.id)
      return;
    const text = message.content;
    return enqueue(message, async () => {
      const id = store.automaticDraft(message.guildId, sourceId);
      if (!id) return;
      const d = store.get(id);
      if (
        !d.automaticReply ||
        !d.automaticNeedsChoice ||
        d.event ||
        d.manuallyEdited ||
        d.context.channel !== message.channelId ||
        d.owner !== message.author.id
      )
        return;
      const fetch = (id) =>
        message.channel.messages.fetch({ message: id, force: true });
      const original = await fetch(sourceId);
      if (sourceId !== message.id && original.content?.trim()) return;
      const latest =
        sourceId === message.id ? original : await fetch(message.id);
      if (
        latest.content !== text ||
        latest.author.id !== d.owner ||
        latest.channelId !== d.context.channel
      )
        return;
      const reply = await fetch(d.automaticReply),
        actor = message.client.user.id;
      if (reply.author.id !== actor || reply.reference?.messageId !== sourceId)
        return;
      await flow.applyCaption({
        id,
        original,
        caption: text,
        actor,
        edit: editor(reply),
      });
    });
  }
  async function incoming(message) {
    if (!eligible(message)) return;
    const last = previous.get(message.channelId);
    previous.delete(message.channelId);
    if (![...message.attachments.values()].some(isScreenshot)) {
      if (
        message.attachments.size ||
        message.embeds?.length ||
        message.stickers?.size ||
        message.poll
      )
        return;
      let target = message.reference?.messageId;
      if (
        !message.reference &&
        last?.author === message.author.id &&
        message.createdTimestamp >= last.at &&
        message.createdTimestamp - last.at <= 60_000
      )
        target = last.id;
      return caption(message, target);
    }
    if (!store.claimAutomaticMessage(message.guildId, message.id)) return;
    if (!message.content?.trim())
      previous.set(message.channelId, {
        id: message.id,
        author: message.author.id,
        at: message.createdTimestamp,
      });
    return enqueue(message, async () => {
      const reply = await message.reply({
        content: "Распознаю скриншоты: первый — состав, остальные — дроп…",
        allowedMentions: mentions,
      });
      const edit = editor(reply);
      await flow.start(
        {
          user: { id: message.author.id },
          guildId: message.guildId,
          channelId: message.channelId,
          channel: message.channel,
          deferred: true,
          replied: true,
          deferUpdate: async () => {},
          editReply: edit,
          reply: edit,
          followUp: edit,
        },
        message,
        {
          automatic: true,
          actor: message.client?.user?.id ?? reply.author?.id,
          replyId: reply.id,
        },
      );
    });
  }
  incoming.update = async (message) => {
    if (
      eligible(message) &&
      [...message.attachments.values()].some(isScreenshot)
    )
      return caption(message, message.id);
  };
  return incoming;
}
