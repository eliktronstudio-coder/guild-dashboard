import {
  authorizeDiscord,
  boundedJson,
  decryptDiscordToken,
  discordAdmin,
  discordContext,
} from "@/lib/discord/server";
import { createHash } from "node:crypto";
import { parseActivityPayload, validEvidence } from "@/lib/activity-workspace";
import { utcInput } from "@/lib/events";
import { isUuid } from "@/lib/members";
export const runtime = "nodejs";
const response = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
export async function GET(
  request: Request,
  { params }: { params: Promise<{ operation: string }> },
) {
  if (!authorizeDiscord(request))
    return response({ error: "UNAUTHORIZED" }, 401);
  if ((await params).operation !== "runtime")
    return response({ error: "NOT_FOUND" }, 404);
  try {
    const application = new URL(request.url).searchParams.get("application");
    if (application && !/^\d{17,22}$/.test(application))
      return response({ error: "INVALID_INPUT" }, 400);
    const { data, error } = await discordAdmin().rpc("discord_runtime", {
      p_application: application,
    });
    if (error) return response({ error: "DISCORD_DATABASE_UNAVAILABLE" }, 503);
    return response(
      data?.enabled && data.encrypted_token
        ? {
            enabled: true,
            server: data.server,
            channel: data.channel,
            token: decryptDiscordToken(data.encrypted_token),
          }
        : { enabled: false },
    );
  } catch {
    return response({ error: "DISCORD_NOT_CONFIGURED" }, 503);
  }
}
export async function POST(
  request: Request,
  { params }: { params: Promise<{ operation: string }> },
) {
  if (!authorizeDiscord(request))
    return response({ error: "UNAUTHORIZED" }, 401);
  try {
    const operation = (await params).operation,
      body = await boundedJson(request),
      context = discordContext(body.context);
    if (operation === "rename") {
      if (
        context.p_channel !== "1211335490024771674" ||
        context.p_parent ||
        !/^\d{17,22}$/.test(body.message) ||
        typeof body.oldName !== "string" ||
        typeof body.newName !== "string" ||
        body.oldName.length > 32 ||
        body.newName.length > 32
      )
        return response({ error: "INVALID_RENAME" }, 400);
      const { data, error } = await discordAdmin().rpc(
        "rename_discord_member",
        {
          ...context,
          p_message: body.message,
          p_old: body.oldName,
          p_new: body.newName,
        },
      );
      return error
        ? response({ error: "RENAME_REJECTED" }, 409)
        : response(data);
    }
    if (operation === "context") {
      const { data, error } = await discordAdmin().rpc(
        "discord_import_context",
        context,
      );
      return error
        ? response(
            {
              error: [
                "DISCORD_CHANNEL_FORBIDDEN",
                "DISCORD_CONNECTION_OWNER_UNAVAILABLE",
              ].includes(error.message)
                ? error.message
                : "FORBIDDEN",
            },
            403,
          )
        : response(data);
    }
    if (operation !== "lookup" && operation !== "import")
      return response({ error: "NOT_FOUND" }, 404);
    if (typeof body.message !== "string" || !/^\d{17,22}$/.test(body.message))
      return response({ error: "INVALID_INPUT" }, 400);
    if (operation === "lookup") {
      const startsAt =
        typeof body.startsAt === "string" ? utcInput(body.startsAt) : null;
      const evidence = body.evidence ?? [];
      if (
        (body.startsAt != null && !startsAt) ||
        (body.title != null &&
          (typeof body.title !== "string" ||
            !body.title.trim() ||
            body.title.length > 120)) ||
        !Array.isArray(evidence) ||
        evidence.length > 8
      )
        return response({ error: "INVALID_INPUT" }, 400);
      const hashes: string[] = [];
      for (const item of evidence) {
        if (item?.kind === "loot") continue;
        if (
          item?.kind !== "roster" ||
          typeof item.image !== "string" ||
          !validEvidence(item.image)
        )
          return response({ error: "INVALID_INPUT" }, 400);
        hashes.push(createHash("sha256").update(item.image).digest("hex"));
      }
      const { data, error } = await discordAdmin().rpc(
        "discord_import_lookup",
        {
          ...context,
          p_message: body.message,
          p_starts_at: startsAt,
          p_title: body.title?.trim() ?? null,
          p_roster_hashes: hashes,
        },
      );
      if (error) {
        if (
          [
            "FORBIDDEN",
            "DISCORD_CHANNEL_FORBIDDEN",
            "DISCORD_CONNECTION_OWNER_UNAVAILABLE",
          ].includes(error.message)
        )
          return response({ error: error.message }, 403);
        return response({ error: "LOOKUP_FAILED" }, 503);
      }
      if (data?.event_id === null && typeof data.conflict === "boolean")
        return response({ event_id: null, conflict: data.conflict });
      if (!data?.event_id || !isUuid(data.event_id))
        return response({ error: "LOOKUP_FAILED" }, 503);
      return response({
        event_id: data.event_id,
        url: `${process.env.APP_ORIGIN}/events/${data.event_id}`,
        title: data.title,
        weight: data.weight,
        startsAt: data.startsAt,
        archived: data.archived === true,
      });
    }
    if (
      !isUuid(body.request) ||
      (body.automatic !== undefined && typeof body.automatic !== "boolean")
    )
      return response({ error: "INVALID_INPUT" }, 400);
    const parsed = parseActivityPayload(JSON.stringify(body.activity));
    if (!("payload" in parsed))
      return response(
        { error: "INVALID_ACTIVITY", message: parsed.error },
        400,
      );
    const { data, error } = await discordAdmin().rpc(
      body.automatic
        ? "record_automatic_discord_activity"
        : "record_discord_activity",
      {
        ...context,
        p_message: body.message,
        p_request: body.request,
        p_payload: parsed.payload,
      },
    );
    if (error) {
      const known = [
        "CATALOG_STALE",
        "DUPLICATE_ACTIVITY",
        "ROSTER_EVIDENCE_REQUIRED",
        "REQUEST_CONFLICT",
        "INVALID_ROSTER",
        "DISCORD_CHANNEL_FORBIDDEN",
        "DISCORD_CONNECTION_OWNER_UNAVAILABLE",
        "EVENT_IN_FUTURE",
        "ROSTER_CONFIRMATION_REQUIRED",
      ];
      return response(
        {
          error: known.includes(error.message)
            ? error.message
            : "IMPORT_FAILED",
        },
        409,
      );
    }
    return response({
      event_id: data,
      url: `${process.env.APP_ORIGIN}/events/${data}`,
    });
  } catch {
    return response({ error: "INVALID_REQUEST" }, 400);
  }
}
