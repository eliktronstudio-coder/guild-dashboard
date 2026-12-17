import {
  Client,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
  ApplicationCommandType,
  ApplicationCommandOptionType,
  PermissionFlagsBits,
} from "discord.js";
import { sharedReviewInteraction } from "./shared-review-interaction.mjs";
import { automaticRenames } from "./renames.mjs";
import { automaticImports } from "./automatic.mjs";
import { createVisionRecognizer } from "./vision.mjs";
import { siteClient } from "./site.mjs";
import { draftStore } from "./store.mjs";
import { ImportWorkflow } from "./workflow.mjs";
import { gameNickname } from "./nickname-memory.mjs";
import { downloadImage, prepareEvidence } from "./images.mjs";
const origin = process.env.XD_SITE_ORIGIN ?? "https://xd-guild.ru",
  secret = process.env.DISCORD_IMPORT_SECRET ?? "";
if (secret.length < 32) throw Error("DISCORD_IMPORT_SECRET is not configured");
const site = siteClient(origin, secret),
  store = draftStore(process.env.XD_DISCORD_STATE ?? "/var/lib/xd-discord-bot");
const flow = new ImportWorkflow({
  site,
  store,
  download: downloadImage,
  ocr: createVisionRecognizer({ store }),
  prepareEvidence,
  fetchMessage: async (context, id) => {
    const channel = await client.channels.fetch(context.channel);
    if (!allowed(channel)) throw Error("DISCORD_CHANNEL_FORBIDDEN");
    return channel.messages.fetch({ message: id, force: true });
  },
});
let client = null,
  fingerprint = "",
  current = null,
  polling = false;
function allowed(channel) {
  return (
    channel?.guildId === current?.server &&
    (channel.id === current.channel ||
      (channel.isThread?.() && channel.parentId === current.channel))
  );
}
async function connect(config) {
  if (client) {
    client.destroy();
    client = null;
  }
  current = config;
  const next = new Client({
    partials: [Partials.Message],
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
    allowedMentions: { parse: [] },
  });
  client = next;
  async function register() {
    try {
      const rest = new REST({ version: "10" }).setToken(config.token);
      await rest.put(
        Routes.applicationGuildCommands(next.application.id, config.server),
        {
          body: [
            { name: "Добавить на сайт", type: ApplicationCommandType.Message },
            {
              name: "nickname-memory",
              description:
                "Память ников: статистика и удаление ошибочного имени",
              default_member_permissions: String(
                PermissionFlagsBits.ManageGuild,
              ),
              options: [
                {
                  type: ApplicationCommandOptionType.String,
                  name: "forget",
                  description: "Ник, исправления которого нужно забыть",
                  required: false,
                },
              ],
            },
            {
              name: "activity",
              description:
                "Добавить активность на сайт из сообщения этого канала",
              options: [
                {
                  type: ApplicationCommandOptionType.String,
                  name: "message_id",
                  description:
                    "ID сообщения со скрином состава и списком дропа",
                  required: true,
                },
              ],
            },
          ],
        },
      );
    } catch {
      console.error(
        "Discord command registration unavailable; check installation and guild ID",
      );
    }
  }
  next.once("clientReady", async () => {
    console.log("Discord bot connected");
    await site("runtime", null, next.application.id).catch(() => {});
    await register();
  });
  next.on("guildCreate", (guild) => {
    if (guild.id === config.server) void register();
  });
  const intake = automaticImports({
    flow,
    store,
    allowed,
    onError: () =>
      console.error(
        "Automatic screenshot analysis unavailable; use the message command to retry",
      ),
  });
  next.on("messageCreate", intake);
  const rename = automaticRenames({
    site,
    store,
    server: () => current?.server,
    onError: () => console.error("Nickname rename or reaction unavailable"),
  });
  next.on("messageCreate", rename);
  next.on("messageUpdate", async (_old, message) => {
    if (message.partial) return;
    if (!_old.partial) await rename(message);
    if (_old.content !== message.content) await intake.update(message);
  });
  next.on("interactionCreate", async (interaction) => {
    try {
      const channel =
        interaction.channel ??
        (await next.channels.fetch(interaction.channelId));
      if (!allowed(channel))
        return interaction.reply({
          content:
            "Импорт доступен только в настроенном канале «Активность» и его ветках.",
          flags: 64,
        });
      if (
        interaction.isChatInputCommand() &&
        interaction.commandName === "nickname-memory"
      ) {
        if (
          !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
        )
          return interaction.reply({
            content: "Управлять памятью может администратор Discord-сервера.",
            flags: 64,
          });
        const forget = interaction.options.getString("forget");
        if (forget) {
          const name = gameNickname(forget);
          if (!name)
            return interaction.reply({
              content: "Укажите корректный полный ник.",
              flags: 64,
            });
          const removed = store.forgetNickname(current.server, name);
          return interaction.reply({
            content: removed
              ? "Ник и связанные примеры удалены из памяти."
              : "Этот ник не найден в памяти.",
            flags: 64,
          });
        }
        const stats = store.nicknameMemoryStats(current.server);
        return interaction.reply({
          content: `В памяти: ${stats.names} ников; ${stats.examples} примеров исправлений. Это память подтверждённых имён, а не переобучение нейросети. Для удаления ошибочного имени укажите forget.`,
          flags: 64,
        });
      }
      if (
        interaction.isMessageContextMenuCommand() &&
        interaction.commandName === "Добавить на сайт"
      )
        await flow.start(interaction, interaction.targetMessage);
      else if (
        interaction.isChatInputCommand() &&
        interaction.commandName === "activity"
      ) {
        const id = interaction.options.getString("message_id", true);
        if (!/^\d{17,22}$/.test(id))
          return interaction.reply({
            content: "Укажите ID исходного сообщения.",
            flags: 64,
          });
        await interaction.deferReply({ flags: 64 });
        const message = await interaction.channel.messages.fetch({
          message: id,
          force: true,
        });
        await flow.start(interaction, message);
      } else if (
        interaction.isButton() &&
        interaction.customId.startsWith("xdstart:")
      ) {
        await interaction.deferUpdate();
        const message = await interaction.channel.messages.fetch({
          message: interaction.customId.split(":")[1],
          force: true,
        });
        await flow.start(sharedReviewInteraction(interaction), message);
      } else if (
        (interaction.isButton() ||
          interaction.isStringSelectMenu() ||
          interaction.isModalSubmit()) &&
        interaction.customId.startsWith("xd:")
      )
        await flow.handle(sharedReviewInteraction(interaction));
    } catch {
      const content =
        "Не удалось прочитать сообщение. Проверьте канал, историю сообщений и доступ бота.";
      if (!interaction.replied && !interaction.deferred)
        await interaction.reply({ content, flags: 64 }).catch(() => {});
      else
        await interaction
          .editReply({ content, components: [] })
          .catch(() => {});
    }
  });
  next.on("error", () => console.error("Discord connection error"));
  next.on("shardError", () =>
    console.error("Discord gateway temporarily unavailable"),
  );
  try {
    await next.login(config.token);
  } catch {
    next.destroy();
    if (client === next) client = null;
    fingerprint = "";
    console.error(
      "Discord login unavailable; check token and Message Content Intent",
    );
  }
}
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const config = await site(
      "runtime",
      null,
      client?.isReady() ? client.application.id : undefined,
    );
    if (!config.enabled) {
      if (client) client.destroy();
      client = null;
      fingerprint = "";
      current = null;
      return;
    }
    const value = JSON.stringify(config);
    if (value !== fingerprint || !client) {
      fingerprint = value;
      await connect(config);
    }
  } catch {
    console.error("Waiting for site configuration or connectivity");
  } finally {
    polling = false;
  }
}
await poll();
const timer = setInterval(poll, 30000);
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => {
    clearInterval(timer);
    client?.destroy();
    store.close();
    process.exit(0);
  });
