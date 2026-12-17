import { isScreenshot } from "./automatic-activity.mjs";
import { Routes } from "discord.js";

const draftCustomId =
  /^xd:([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}):[^:]+/i;
const savedStatus =
  /^\s*(?:✅\s*)?Активность (?:сохранена|добавлена на сайт)(?:\s|:|$)/iu;
const expiredStatus = /черновик (?:уже )?(?:ист[её]к|удал[её]н)/iu;

function customIds(raw) {
  return (raw?.components ?? []).flatMap((row) =>
    (row.components ?? []).map((component) => component.custom_id),
  );
}

export function draftIdFromReply(raw) {
  const ids = new Set();
  for (const id of customIds(raw)) {
    const draft = draftCustomId.exec(id)?.[1];
    if (draft) ids.add(draft);
  }
  return ids.size === 1 ? ids.values().next().value : null;
}

function created(raw) {
  const timestamp = Date.parse(raw.timestamp);
  if (Number.isFinite(timestamp)) return timestamp;
  if (/^\d{17,22}$/.test(raw.id))
    return Number(BigInt(raw.id) >> 22n) + 1420070400000;
  throw Error("INVALID_DISCORD_TIMESTAMP");
}

export function discordSource(raw, server) {
  if (raw.guild_id && raw.guild_id !== server)
    throw Error("DISCORD_CHANNEL_FORBIDDEN");
  return {
    guildId: server,
    channelId: raw.channel_id,
    channel: { id: raw.channel_id, guildId: server, isThread: () => false },
    createdTimestamp: created(raw),
    author: raw.author,
    content: raw.content ?? "",
    id: raw.id,
    attachments: new Map(
      (raw.attachments ?? []).map(
        ({ id, filename, url, content_type, size }) => [
          id,
          { id, name: filename, url, contentType: content_type, size },
        ],
      ),
    ),
  };
}

function isText(raw) {
  return (
    raw?.content?.trim() &&
    !raw.attachments?.length &&
    !raw.embeds?.length &&
    !raw.sticker_items?.length &&
    !raw.message_snapshots?.length &&
    !raw.poll
  );
}

function captionFor(message, replies, next) {
  if (message.content?.trim()) return message.content.trim();
  const direct = replies.filter(
    (reply) => reply.author.id === message.author.id && isText(reply),
  );
  if (direct.length) return direct.length === 1 ? direct[0].content.trim() : "";
  // Only the next human message may supply an unthreaded caption.
  if (
    !isText(next) ||
    next.author.id !== message.author.id ||
    next.message_reference
  )
    return "";
  const delay = created(next) - created(message);
  return delay >= 0 && delay <= 60_000 ? next.content.trim() : "";
}

async function history(rest, channelId) {
  // Discord returns each page newest first. Index references after all pages
  // are present, since a draft can be much newer than the source attachment.
  const seen = new Map();
  let before;
  for (;;) {
    const query = new URLSearchParams({ limit: "100" });
    if (before) query.set("before", before);
    const page = await rest.get(Routes.channelMessages(channelId), { query });
    if (!Array.isArray(page)) throw Error("INVALID_DISCORD_HISTORY");
    for (const message of page) {
      if (!seen.has(message.id)) seen.set(message.id, message);
    }
    if (page.length < 100) break;
    const oldest = page.at(-1).id;
    if (!oldest || oldest === before)
      throw Error("DISCORD_HISTORY_CURSOR_STALLED");
    before = oldest;
  }
  return [...seen.values()].reverse();
}

export async function scanActivityChannel({ rest, channel, botId }) {
  const id = channel.id ?? channel;
  const server = channel.guild_id ?? channel.guildId;
  const messages = await history(rest, id);
  const humans = [];
  const replies = new Map();
  for (const message of messages) {
    if (
      message.channel_id !== id ||
      (server && message.guild_id && message.guild_id !== server) ||
      !message.author?.id ||
      message.webhook_id ||
      (message.author.bot && message.author.id !== botId) ||
      (message.type != null && ![0, 19].includes(message.type))
    )
      continue;
    if (message.author.id !== botId) humans.push(message);
    const ref = message.message_reference;
    if (
      !ref?.message_id ||
      (ref.type ?? 0) !== 0 ||
      (ref.channel_id && ref.channel_id !== id) ||
      (ref.guild_id &&
        (server ?? message.guild_id) &&
        ref.guild_id !== (server ?? message.guild_id))
    )
      continue;
    if (!replies.has(ref.message_id)) replies.set(ref.message_id, []);
    replies.get(ref.message_id).push(message);
  }
  const posts = [];
  for (const [index, message] of humans.entries()) {
    if (!message.attachments?.some(isScreenshot)) continue;
    const responses = replies.get(message.id) ?? [];
    const botReplies = responses.filter((raw) => raw.author.id === botId);
    const saved = botReplies.findLast((raw) => savedStatus.test(raw.content));
    const reply =
      saved ??
      botReplies.findLast(draftIdFromReply) ??
      botReplies.findLast(
        (raw) =>
          expiredStatus.test(raw.content) ||
          customIds(raw).includes("xdstart:" + message.id),
      ) ??
      null;
    posts.push({
      message,
      reply,
      alreadyMarked: Boolean(saved),
      caption: captionFor(message, responses, humans[index + 1]),
    });
  }
  return { posts, scanned: messages.length };
}
