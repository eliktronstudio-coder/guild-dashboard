# Discord activity import

The Discord.js worker connects XD to the website and Supabase. It uses GPT Vision through the configured transport for roster and loot. See `apps/discord-bot/OPENAI.md` for the shared monthly budget. Recognition failures leave the draft available for manual correction.

## Connect a new bot

1. Open Discord Developer Portal → Applications → New Application → Bot. Enable **Message Content Intent** and generate its token. Do not paste tokens into GitHub issues or chat.
2. Open `https://xd-guild.ru/admin/discord` as a website administrator. Enter server ID, activity channel ID and the new bot token. Enable import. Tokens are verified using Discord's read-only `users/@me` endpoint and encrypted using AES-256-GCM before storage in the private schema. They are not returned to the browser.
3. Install the application into the guild using Guild Install, `bot` + `applications.commands`. Grant only View Channels, Send Messages, Send Messages in Threads, Read Message History, Attach Files and Embed Links. No administrator permission is needed. The site displays an invite link after the worker first connects.
4. Anyone who can post in the configured channel or a thread under that channel can contribute. The worker rechecks the server, channel and active connection owner. The import records the ID of the confirming Discord user or the bot on automatic publication.

## Adding activities

- Post a PNG, JPEG or WebP of the roster with a name such as **АГЛ**, **Марли Т2** or **Дракон ×2**. The first image is the roster. Further images are loot. A single clear roster with an unambiguous title can be saved immediately. The worker edits its reply with a link, title, coefficient and the original screenshot time in Moscow.
- An exact image filename can supply a missing name. The author can also edit the caption, reply to their original post or send the name as the next human message within one minute in that channel. A delayed caption reuses existing readings and checks the latest registry. Manual edits take precedence.
- The worker accepts only reviewed aliases from `src/automatic-activity.mjs` matching exactly one current catalog entry. For example, **Левик** means **Левиафан** (Прайм), **Левик Т2** means **Разъярённый Левиафан**, and **Змея Т2** means **АГЛ Т2** (Мини РБ). It uses the registry weight unless an explicit coefficient such as **×1,5** is supplied. Amounts such as **АГЛ 1000х3** do not set the weight or add loot. Contradictions, incomplete readings, duplicate players, extra loot images and potential duplicate activities stay in the shared review.
- Use the existing reply to select the activity, PvP/PvE, Prime/Mini-RB and coefficient. Check the names and loot there, then use **Сохранить на сайт** and confirm. Use the context menu **Добавить на сайт** or `/activity message_id:...` to start a manual review of an existing post.
- Eligible members missing from a confirmed roster count as absent. Guests are informational. Automatic publication sends one roster image and zero items, never trains nickname memory and creates no payouts or sales. Register loot separately in the activity card when needed.

## Backfilling reviewed history

The worker does not blindly publish old channel history on startup. From the configured worker directory, pass a private JSON array to `node scripts/reconcile-activities.mjs` over standard input for a dry run. Inspect the aggregate counts and one-based row numbers, then use `--apply` with that same array. Keep manifests, player names, screenshots, credentials and Discord URLs out of source control and logs.

Each row contains a string `message` ID. With no `decision`, only an exact site mapping can restore a missing reply, including a link to an archived event. A new roster requires an explicitly reviewed `decision` object containing these fields.

- `caption` is the exact trimmed source caption, `timestamp` the Discord upload time in Unix milliseconds, `images` the number of screenshots and `sha` the lowercase SHA-256 of the first file's original bytes.
- `title`, `version` and `weight` identify a current registry entry with the reviewed base weight in hundredths.
- `members` contains objects with `id` and `nickname`, `guests` contains strings and `size` is the combined headcount.

This path makes no vision requests. The script rechecks the source, catalog, roster identities, draft and bot reply. Failure to update Discord after a successful import can be retried safely. The exact mapping is recovered first. The same screenshot in another message or a matching title within five minutes requires manual review. The SQL function repeats the check under the guild lock so concurrent posts cannot both pass it. A human-confirmed publication retains its existing conflict and retry handling.

## Deployment

Apply the website migrations through 063, including the service-only lookup, automatic publication functions and Mini RB attendance rules, before deploying the worker. Generate a strong server-only `DISCORD_IMPORT_SECRET` shared by web and worker, never a `NEXT_PUBLIC_` variable. Worker API routes use constant-time bearer authentication, bounded bodies, private/no-store responses and service-only database functions. The worker receives only its narrowly scoped bridge credential, not the Supabase service key. API runtime responses containing a bot token are never cached.

Run the worker with Node >=22.13, install `deploy/xd-discord-bot.service` as a dedicated `xd-discord` OS user, and place its environment in `/etc/xd-discord-bot.env` (root 0600). The bot waits while site configuration is disabled or missing. State is a private SQLite file in `/var/lib/xd-discord-bot`, with persistent shared drafts, automatic message links, recognition usage, nickname memory and stable publication IDs. Drafts have no time-based expiry. Polling refreshes configuration every 30 seconds. Disabling channel settings stops further imports immediately. Blocking/removing the connection owner or revoking their required permissions also stops imports until an administrator saves the connection again.

`scripts/deploy-discord-timeweb.sh` installs an isolated versioned release, tests it, switches atomically and restarts the worker. The existing web deployment invokes it when the worker service is installed, so future foundation-branch updates deploy both. The web service remains on port 3001 and Supabase; the unrelated old SQLite website is not involved.

## Validation

`npm --prefix apps/web run check`: SQL migration, channel delegation boundary, normal browser isolation, forum scope, exact inventory/attendance/audit, replay and existing regression checks.

`npm --prefix apps/discord-bot test`: uncertain OCR matches, loot quantities, persistent drafts, concurrent edits, automatic and manual publication, history pagination and lost-response retry. Isolated tests do not send real Discord messages.

## Small raid-name labels

The roster recognizer uses local image geometry only to prepare enlarged nickname regions for GPT. The same request also checks occupied cells in the original image. A mismatch or a missing reading leaves the draft open for review. Loot screenshots are transcribed separately by GPT into occurrence-level structured rows. Missing or ambiguous data requires manual review; no local OCR subprocess is called. Legacy image/OCR refinement research is not part of the production worker.

A clear, isolated prefix can recover an ellipsized registered name. A five-character prefix must show at least three quarters of the name. Six or more characters must show at least half. Latin and Cyrillic lookalikes share a visual comparison. Two-letter fragments offer choices in the same Discord reply. A guild-specific rule can resolve a two-letter label when vision identifies the raid leader crown in that exact cell. Use the persistent store methods `setRaidLeader(scope, prefix, memberId)` and `clearRaidLeader(scope)` to administer the rule. Multiple crowns or a competing exact nickname require review. Players with competing names or aliases, unknown cells and duplicate readings need a human decision.

For uncertain or clipped labels, the worker checks prior human confirmations from the same guild. It pools common trailing clipping marks. An isolated prefix requires at least five letters or digits, at least half the registered nickname or alias and confirmations from two distinct other images. Repeated spelling errors need at least three distinct other images, at least six visible characters and a clear match in the current roster. A single conflicting correction prevents this shortcut. These checks use the existing private SQLite records without a new vision request. The review file identifies names accepted from earlier corrections.

Acceptance on the user's reported 360×262 raid image: 27 cells detected; 9 of 10 visually identified registered nicknames matched automatically, with no extra registered names selected, compared with 0 before the fix. The remaining registered name is ambiguous and must be selected by the user. This is a single-image regression check, not a general accuracy claim. The private screenshot and member dictionary were used locally and were not committed to the repository. Other nonregistered players still require explicit guest/name review.

## Independent nickname reading and correction memory

Nickname extraction is separate from website membership lookup. Each cell retains its visible reading, alternatives, confidence and clipping flag even when no website account matches it. Unregistered full names supported by independent OCR passes are proposed as informational guests; ambiguous names and unresolved clipped labels require review. Raw image readings appear separately in the review file. At least one OCR treatment ignores the registry dictionary, and stored game nicknames can help later dictionary-assisted passes without creating website accounts.

Use **Проверить все прочитанные ники** to correct any cell, including a name already accepted as a guest or registered player. **Исправить и запомнить ник** accepts the full game nickname regardless of website membership. A confirmed correction stores the full nickname, observed text variants, source/confirming Discord user, image hash and cell position key. Image pixels are not stored in this persistent memory. **Запомнить проверенные ники** also confirms a fully reviewed name list without creating a website activity, so a guest-only list can be remembered. A manually confirmed publication remembers full names as well, and a memory failure never hides an already created activity.

This is persistent correction memory and a recognition dictionary, **not neural-network weight training**. Memory lives alongside private drafts in the existing worker SQLite database and is separated by Discord guild. An exact previously corrected image/cell can reuse its correction immediately. Global text aliases need at least two distinct source images. Repeated copies do not increase that evidence. Conflicting mappings remain ambiguous, with remembered names offered as suggestions. Lists are bounded (5000 stored names and 50000 text examples per guild; the OCR dictionary uses 2000 recent names). Names are retained until forgotten or displaced by those bounds; reopening a draft does not erase learned names.

Administrators with Discord **Manage Server** permission can use `/nickname-memory` for counts or `/nickname-memory forget:<full nickname>` to delete a wrong name and its associated examples. This does not require extra permissions for the bot itself. Existing website accounts, attendance rules and financial operations remain unchanged. Guest names are informational and never receive attendance percentages or payouts. Entirely hidden or clipped unknown letters still cannot be inferred reliably without a confirmed example or human input.
