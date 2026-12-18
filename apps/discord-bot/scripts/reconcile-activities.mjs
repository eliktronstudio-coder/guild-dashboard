import { readFileSync } from "node:fs";
import { REST, Routes } from "discord.js";
import { siteClient } from "../src/site.mjs";
import { draftStore } from "../src/store.mjs";
import { ImportWorkflow } from "../src/workflow.mjs";
import { downloadImage, prepareEvidence } from "../src/images.mjs";
import { reconcileActivities } from "../src/reconcile.mjs";

// Read the reviewed manifest over stdin. Only aggregate counts and row
// numbers are safe to send to an operator log.
let store;
try {
  const records = JSON.parse(readFileSync(0, "utf8"));
  const site = siteClient(
    process.env.XD_SITE_ORIGIN ?? "https://xd-guild.ru",
    process.env.DISCORD_IMPORT_SECRET,
  );
  const { server, channel, token, enabled } = await site("runtime");
  if (!enabled || !token) throw Error("DISCORD_DISABLED");
  const rest = new REST({ version: "10" }).setToken(token);
  const { id: user } = await rest.get(Routes.user("@me"));
  store = draftStore(process.env.XD_DISCORD_STATE ?? "/var/lib/xd-discord-bot");
  const flow = new ImportWorkflow({
    store,
    site,
    download: downloadImage,
    prepareEvidence,
  });
  const apply = process.argv.length === 3 && process.argv[2] === "--apply";
  const { screenshots, marked, results } = await reconcileActivities({
    rest,
    flow,
    context: { server, channel, user, parent: null },
    records,
    apply,
  });
  const counts = {};
  for (const { outcome, index } of results)
    (counts[outcome] ??= []).push(index + 1);
  console.log(JSON.stringify({ apply, screenshots, marked, counts }));
} catch {
  console.error("Could not reconcile Discord activities.");
  process.exitCode = 1;
} finally {
  store?.close();
}
