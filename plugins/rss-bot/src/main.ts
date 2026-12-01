// SPDX-License-Identifier: GPL-3.0-only

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { FeedStore } from "./feed-store.ts";
import { createRssBotServer, HttpRssBotSender, RssBotService } from "./rss-bot.ts";

const host = process.env.TENON_PLUGIN_HOST ?? process.env.RSS_BOT_HOST ?? "127.0.0.1";
const port = Number(process.env.TENON_BOT_PORT ?? process.env.TENON_PLUGIN_PORT ?? process.env.RSS_BOT_PORT ?? "41302");
const dataDir = process.env.TENON_DATA_DIR ?? join(process.cwd(), ".data");
const dbPath = process.env.RSS_BOT_DB ?? join(dataDir, "rss-bot.sqlite");
const tenonControlUrl = process.env.TENON_CONTROL_URL ?? "http://127.0.0.1:41100";
const tenonPluginToken = process.env.TENON_PLUGIN_TOKEN ?? "";
const tenonUiToken = process.env.TENON_UI_TOKEN ?? "";
const tenonWebhookSecret = process.env.TENON_WEBHOOK_SECRET ?? "";

const allowPrivateUrls = process.env.RSS_BOT_ALLOW_PRIVATE_URLS === "1";

if (dbPath !== ":memory:") {
  mkdirSync(dirname(dbPath), { recursive: true });
}

const store = new FeedStore(dbPath);
const sender = new HttpRssBotSender(tenonControlUrl, tenonPluginToken);
const service = new RssBotService(store, sender, { allowPrivateUrls });
const server = createRssBotServer(service, {
  uiToken: tenonUiToken,
  webhookSecret: tenonWebhookSecret,
});

server.listen(port, host, () => {
  console.log(`[rss-bot] listening on http://${host}:${port}/bot/event -> Tenon ${tenonControlUrl}`);
});

const shutdown = () => {
  server.close(() => {
    store.close();
    process.exit(0);
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
