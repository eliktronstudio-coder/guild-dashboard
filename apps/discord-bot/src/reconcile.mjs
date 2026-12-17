import { createHash, randomUUID } from "node:crypto";
import { Routes } from "discord.js";
import {
  scanActivityChannel,
  draftIdFromReply,
  discordSource,
} from "./history.mjs";
import { isScreenshot, inferActivity } from "./automatic-activity.mjs";
import { renderDraft } from "./workflow.mjs";
import { registeredMatch } from "./matching.mjs";
import { nicknameKey } from "./nickname-memory.mjs";

function check(ok, code = "REVIEW_CHANGED") {
  if (!ok) throw Error(code);
}
function getDraft(flow, id) {
  if (!id) return;
  try {
    return flow.store.get(id);
  } catch (e) {
    if (e.message !== "DRAFT_EXPIRED") throw e;
  }
}

// Explicitly reviewed rows only. A plain message ID can restore an exact link
// but can never publish a new roster. No vision provider is called on this path.
async function reviewedActivity(flow, d, post, decision, catalog, previous) {
  const { message, caption } = post;
  check(
    decision.caption === caption &&
      decision.timestamp === Date.parse(message.timestamp),
  );
  check(
    !previous?.event && !previous?.publication && previous?.step !== "confirm",
  );
  const selected = inferActivity({
    content: decision.title,
    activities: catalog.activities,
  });
  check(
    selected?.activity.name === decision.title &&
      selected.activity.version === decision.version &&
      selected.weight === decision.weight,
    "CATALOG_STALE",
  );
  const { activity, mode, source, weight } = selected;
  check(!previous?.activity || previous.activity.id === activity.id);
  check(!previous?.mode || previous.mode === mode);
  check(!previous?.source || previous.source === source);
  check(!previous?.coefficientWeight || previous.coefficientWeight === weight);
  const files = message.attachments.filter(isScreenshot);
  check(files.length === decision.images && files.length > 0);
  const buffer = await flow.download(files[0].url);
  check(
    createHash("sha256").update(buffer).digest("hex") === decision.sha,
    "IMAGE_CHANGED",
  );
  const members = decision.members.map(({ id, nickname }) => {
    const current = catalog.members.find((m) => m.id === id);
    check(current && current.nickname === nickname, "INVALID_ROSTER");
    return current;
  });
  const guests = decision.guests;
  check(
    members.length > 0 &&
      new Set(members.map((m) => m.id)).size === members.length &&
      Array.isArray(guests) &&
      guests.length <= 50 &&
      new Set(guests.map(nicknameKey)).size === guests.length &&
      guests.every(
        (g) =>
          typeof g === "string" &&
          g.trim() &&
          g.length <= 80 &&
          !registeredMatch(g, catalog.members),
      ),
    "INVALID_ROSTER",
  );
  check(members.length + guests.length === decision.size, "INVALID_ROSTER");
  Object.assign(d, {
    activity,
    mode,
    source,
    coefficientWeight: weight,
    step: "confirm",
    analyzed: true,
    rosterOnly: true,
    roster: { members, guests, unresolved: [] },
    loot: { items: [], unresolved: [] },
    lootRequests: {},
    evidence: [
      {
        id: randomUUID(),
        kind: "roster",
        image: await flow.prepareEvidence(buffer),
      },
    ],
  });
}

async function verifySource(rest, message) {
  const current = await rest.get(
    Routes.channelMessage(message.channel_id, message.id),
  );
  const images = (m) =>
    m.attachments.filter(isScreenshot).map((file) => [file.id, file.filename]);
  check(
    current.id === message.id &&
      current.channel_id === message.channel_id &&
      current.author.id === message.author.id &&
      !current.author.bot &&
      !current.webhook_id &&
      current.edited_timestamp === message.edited_timestamp &&
      current.content === message.content &&
      JSON.stringify(images(current)) === JSON.stringify(images(message)),
    "SOURCE_CHANGED",
  );
}

async function currentReply(rest, post, context) {
  const { message, reply } = post;
  if (!reply) return null;
  const current = await rest.get(
    Routes.channelMessage(context.channel, reply.id),
  );
  check(
    current.id === reply.id &&
      current.channel_id === context.channel &&
      current.author.id === context.user &&
      current.message_reference?.message_id === message.id &&
      current.content === reply.content &&
      current.edited_timestamp === reply.edited_timestamp &&
      draftIdFromReply(current) === draftIdFromReply(reply),
    "REPLY_CHANGED",
  );
  return current;
}

async function markSaved(rest, post, d) {
  const { content, embeds, attachments, components } = renderDraft(d);
  const body = {
    content,
    embeds,
    attachments,
    components,
    allowed_mentions: { parse: [], replied_user: false },
  };
  const current = await currentReply(rest, post, d.context);
  const channel = d.context.channel;
  const saved = current
    ? await rest.patch(Routes.channelMessage(channel, current.id), { body })
    : await rest.post(Routes.channelMessages(channel), {
        body: {
          ...body,
          message_reference: {
            message_id: d.message,
            fail_if_not_exists: true,
          },
          nonce: d.message,
          enforce_nonce: true,
        },
      });
  check(
    saved.author?.id === d.context.user &&
      saved.content === body.content &&
      saved.message_reference?.message_id === d.message,
    "REPLY_FAILED",
  );
}

export async function reconcileActivities({
  rest,
  flow,
  context,
  records,
  apply = false,
}) {
  check(context.parent === null && Array.isArray(records), "INVALID_INPUT");
  const channel = await rest.get(Routes.channel(context.channel));
  check(
    channel.id === context.channel && channel.guild_id === context.server,
    "DISCORD_CHANNEL_FORBIDDEN",
  );
  const catalog = await flow.site("context", { context });
  const { posts } = await scanActivityChannel({
    rest,
    channel,
    botId: context.user,
  });
  const byId = new Map(posts.map((p) => [p.message.id, p]));
  const seen = new Set();
  const results = [];
  for (const [index, row] of records.entries()) {
    let outcome;
    try {
      check(!seen.has(row.message), "DUPLICATE_REQUEST");
      seen.add(row.message);
      const post = byId.get(row.message);
      check(post, "SOURCE_MISSING");
      if (post.alreadyMarked) {
        results.push({ index, outcome: "marked" });
        continue;
      }
      const { message, reply } = post;
      const original = discordSource(message, context.server);
      const draftId = draftIdFromReply(reply);
      const previous = getDraft(flow, draftId);
      check(
        !previous ||
          (previous.message === message.id &&
            previous.context.server === context.server &&
            previous.context.channel === context.channel),
        "REPLY_CHANGED",
      );
      const d = {
        id: randomUUID(),
        request: randomUUID(),
        owner: message.author.id,
        context,
        message: message.id,
        startsAt: new Date(original.createdTimestamp)
          .toISOString()
          .slice(0, 19),
      };
      const exists = await flow.lookup(d, context.user, true);
      if (!exists) {
        if (!row.decision) {
          results.push({ index, outcome: "review" });
          continue;
        }
        await reviewedActivity(flow, d, post, row.decision, catalog, previous);
        if (apply) {
          await verifySource(rest, message);
          await currentReply(rest, post, context);
          await flow.publishAutomatic(d, context.user);
        } else await flow.lookup(d, context.user);
      }
      if (apply) {
        check(d.event?.event_id && d.event.url, "IMPORT_FAILED");
        await markSaved(rest, post, d);
        // Keep the original OCR and item data for existing local drafts.
        if (previous) {
          const latest = getDraft(flow, draftId);
          if (latest && latest.message === message.id && !latest.event) {
            Object.assign(latest, {
              event: d.event,
              savedAt: d.savedAt,
              startsAt: d.startsAt,
              publication: d.publication,
              alreadySaved: d.alreadySaved,
              autoSaved: d.autoSaved,
              rosterOnly: d.rosterOnly,
            });
            flow.store.put(latest);
          }
        }
      }
      outcome = d.alreadySaved ? "restore" : "import";
    } catch (error) {
      outcome = [
        "INVALID_ROSTER",
        "REVIEW_CHANGED",
        "REPLY_CHANGED",
        "SOURCE_MISSING",
        "SOURCE_CHANGED",
        "IMAGE_CHANGED",
        "REPLY_FAILED",
        "DUPLICATE_REQUEST",
        "CATALOG_STALE",
        "LOOKUP_FAILED",
        "IMPORT_FAILED",
        "DUPLICATE_ACTIVITY",
        "REQUEST_CONFLICT",
        "DISCORD_CHANNEL_FORBIDDEN",
        "INVALID_INPUT",
        "ROSTER_EVIDENCE_REQUIRED",
        "INVALID_IMAGE",
        "IMAGE_TOO_LARGE",
      ].includes(error?.message)
        ? error.message
        : "ERROR";
    }
    results.push({ index, outcome });
  }
  return {
    screenshots: posts.length,
    marked: posts.filter((p) => p.alreadyMarked).length,
    results,
  };
}
