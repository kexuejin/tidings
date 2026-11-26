// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { FeedStore, parseFeedXml, type FeedItem } from "./feed-store.ts";

const A2UI_CATALOG_ID = "https://tenon.app/catalogs/relay-v0.9.json";
const MAX_BODY_BYTES = 256 * 1024;

export interface RssInboundEvent {
  schemaVersion: number;
  eventId: string;
  type: "command" | "message" | "callback";
  botId: string;
  conversationId: string;
  messageId: string;
  senderId: string;
  command?: string | null;
  args?: string[] | null;
  text?: string | null;
  ts: number;
}

export interface RssOutboundMessage {
  schemaVersion: 1;
  botId: string;
  conversationId: string;
  replyToMessageId?: string | null;
  text: string;
  a2ui?: unknown[];
  surfaceUpdate?: { surfaceId: string; rev: number };
  idempotencyKey: string;
}

export interface RssBotSender {
  send(message: RssOutboundMessage): Promise<void>;
}

export class HttpRssBotSender implements RssBotSender {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(baseUrl: string, token = "") {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.token = token;
  }

  async send(message: RssOutboundMessage): Promise<void> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const res = await fetch(`${this.baseUrl}/v1/bot/send`, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`POST /v1/bot/send failed (${res.status}): ${detail || res.statusText}`);
    }
  }
}

export class RssBotService {
  private readonly store: FeedStore;
  private readonly sender: RssBotSender;
  private latestItems: FeedItem[] = [];
  private lastUiNotice = "Add any RSS 2.0 or Atom feed URL";
  private lastUiTone: "muted" | "success" | "danger" = "muted";

  constructor(store: FeedStore, sender: RssBotSender) {
    this.store = store;
    this.sender = sender;
  }

  async handleEvent(event: RssInboundEvent): Promise<void> {
    if (event.senderId.startsWith("bot:")) return;

    let cmd = event.type === "command" ? (event.command ?? "").trim().toLowerCase() : "";
    let args = event.type === "command" ? (event.args ?? []) : [];
    const text = (event.text ?? "").trim();
    if (!cmd && text.startsWith("/")) {
      const parts = text.slice(1).trim().split(/\s+/);
      cmd = parts[0]?.toLowerCase() ?? "";
      args = parts.slice(1);
    }

    switch (cmd) {
      case "add": {
        const url = args[0] ?? "";
        const name = args.slice(1).join(" ").trim() || undefined;
        try {
          const added = this.store.addFeed(url, name);
          await this.reply(event, `Subscribed to **${added.name}** (\`${added.url}\`).`, "add-ok");
        } catch (err) {
          await this.reply(event, `Failed to add feed: ${err instanceof Error ? err.message : String(err)}`, "add-err");
        }
        return;
      }

      case "remove": {
        const key = args.join(" ").trim();
        const removed = this.store.removeFeed(key);
        await this.reply(
          event,
          removed > 0 ? `Removed subscription \`${key}\`.` : `No matching feed found for \`${key}\`.`,
          "rm",
        );
        return;
      }

      case "feeds": {
        const feeds = this.store.listFeeds();
        if (feeds.length === 0) {
          await this.reply(event, "No feeds subscribed yet. Use `/add <url> [name]`.", "feeds-empty");
          return;
        }
        const lines = ["**Subscribed Feeds**", ...feeds.map((f) => `- **${f.name}**: \`${f.url}\``)];
        await this.reply(event, lines.join("\n"), "feeds-list");
        return;
      }

      case "latest": {
        const items = await this.fetchAllLatest(6);
        if (items.length === 0) {
          await this.reply(event, "No entries fetched (subscribe first via `/add <url>`).", "latest-empty");
          return;
        }
        const fallbackText = [
          `**RSS Digest (${items.length} items)**`,
          ...items.map((it) => `- [${it.feedName}] ${it.title}${it.link ? ` (${it.link})` : ""}`),
        ].join("\n");
        const surfaceId = `rss-digest-${event.eventId}`;
        await this.reply(event, fallbackText, "latest-card", {
          a2ui: this.buildDigestCard(surfaceId, items),
          surfaceUpdate: { surfaceId, rev: 1 },
        });
        return;
      }

      default: {
        await this.reply(
          event,
          "RSS Bot ready (zero LLM required). Commands: `/feeds`, `/add <url> [name]`, `/remove <name>`, `/latest`.",
          "help",
        );
      }
    }
  }

  getUiSurface(pageId: string): unknown[] {
    if (pageId === "digest") {
      return this.buildDigestPage();
    }
    return this.buildSettingsPage();
  }

  async handleUiAction(payload: {
    surfaceId?: string;
    actionId?: string;
    dataModel?: Record<string, unknown>;
  }): Promise<{ ok: boolean; notice: string; a2ui: unknown[] }> {
    const actionId = typeof payload.actionId === "string" ? payload.actionId.trim() : "";
    const data = payload.dataModel && typeof payload.dataModel === "object" ? payload.dataModel : {};

    if (actionId === "add_feed") {
      try {
        const url = typeof data.newFeedUrl === "string" ? data.newFeedUrl : "";
        const name = typeof data.newFeedName === "string" ? data.newFeedName : undefined;
        const added = this.store.addFeed(url, name);
        this.lastUiNotice = `Added feed: ${added.name}`;
        this.lastUiTone = "success";
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        this.lastUiTone = "danger";
      }
      return { ok: this.lastUiTone === "success", notice: this.lastUiNotice, a2ui: this.buildSettingsPage() };
    }

    if (actionId === "remove_feed") {
      const target = typeof data.removeTarget === "string" ? data.removeTarget : "";
      const removed = this.store.removeFeed(target);
      this.lastUiNotice = removed > 0 ? `Removed: ${target}` : `Not found: ${target}`;
      this.lastUiTone = removed > 0 ? "success" : "danger";
      return { ok: removed > 0, notice: this.lastUiNotice, a2ui: this.buildSettingsPage() };
    }

    if (actionId === "fetch_digest") {
      const items = await this.fetchAllLatest(8);
      this.lastUiNotice = `Fetched ${items.length} entries`;
      this.lastUiTone = "success";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildDigestPage() };
    }

    const page = payload.surfaceId === "rss-digest-page" ? "digest" : "settings";
    return { ok: true, notice: "Refreshed", a2ui: this.getUiSurface(page) };
  }

  async fetchAllLatest(maxTotal = 6): Promise<FeedItem[]> {
    const feeds = this.store.listFeeds();
    const collected: FeedItem[] = [];
    for (const feed of feeds) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 5000);
      try {
        const res = await fetch(feed.url, { method: "GET", signal: ac.signal });
        if (!res.ok) continue;
        const xml = await res.text();
        collected.push(...parseFeedXml(xml, feed.name, 4));
      } catch {
        // Ignore unreachable individual feed so healthy feeds still render.
      } finally {
        clearTimeout(timer);
      }
    }
    this.latestItems = collected.slice(0, maxTotal);
    return this.latestItems;
  }

  private buildDigestCard(surfaceId: string, items: FeedItem[]): unknown[] {
    const itemNodes = items.map((it, idx) =>
      it.link && /^https?:\/\//i.test(it.link)
        ? {
            id: `item_${idx}`,
            component: "Link",
            label: it.title,
            url: it.link,
            subtitle: it.feedName,
          }
        : {
            id: `item_${idx}`,
            component: "KeyValue",
            label: `[${it.feedName}]`,
            value: it.title,
          },
    );
    return [
      { createSurface: { surfaceId, catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      {
        updateComponents: {
          surfaceId,
          components: [
            {
              id: "root",
              component: "Card",
              title: "RSS Digest",
              children: ["count_badge", "div", ...itemNodes.map((n) => n.id)],
            },
            { id: "count_badge", component: "Badge", label: { path: "/countLabel" }, tone: "primary" },
            { id: "div", component: "Divider" },
            ...itemNodes,
          ],
        },
      },
      {
        updateDataModel: {
          surfaceId,
          value: { countLabel: `${items.length} latest items` },
        },
      },
    ];
  }

  private buildDigestPage(): unknown[] {
    const items = this.latestItems;
    const itemNodes =
      items.length > 0
        ? items.map((it, idx) =>
            it.link && /^https?:\/\//i.test(it.link)
              ? {
                  id: `dig_${idx}`,
                  component: "Link",
                  label: it.title,
                  url: it.link,
                  subtitle: it.feedName,
                }
              : {
                  id: `dig_${idx}`,
                  component: "KeyValue",
                  label: `[${it.feedName}]`,
                  value: it.title,
                },
          )
        : [{ id: "dig_empty", component: "Text", text: "No cached entries yet. Click Fetch Latest.", tone: "muted" }];
    return [
      { createSurface: { surfaceId: "rss-digest-page", catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      {
        updateComponents: {
          surfaceId: "rss-digest-page",
          components: [
            {
              id: "root",
              component: "Column",
              children: ["card", "btn_fetch"],
            },
            {
              id: "card",
              component: "Card",
              title: "RSS Digest Board",
              children: ["notice", ...itemNodes.map((n) => n.id)],
            },
            { id: "notice", component: "Text", text: { path: "/notice" }, style: "caption", tone: this.lastUiTone },
            ...itemNodes,
            { id: "btn_fetch", component: "Button", label: "Fetch Latest", actionId: "fetch_digest", tone: "primary" },
          ],
        },
      },
      {
        updateDataModel: {
          surfaceId: "rss-digest-page",
          value: { notice: this.lastUiNotice },
        },
      },
    ];
  }

  private buildSettingsPage(): unknown[] {
    const feeds = this.store.listFeeds();
    const feedNodes =
      feeds.length > 0
        ? feeds.map((f, idx) => ({
            id: `feed_${idx}`,
            component: "KeyValue",
            label: f.name,
            value: f.url,
          }))
        : [{ id: "feed_empty", component: "Text", text: "No feeds configured", tone: "muted" }];

    return [
      { createSurface: { surfaceId: "rss-settings-page", catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      {
        updateComponents: {
          surfaceId: "rss-settings-page",
          components: [
            {
              id: "root",
              component: "Column",
              children: ["list_card", "add_card"],
            },
            {
              id: "list_card",
              component: "Card",
              title: "Subscribed Feeds",
              children: ["notice", ...feedNodes.map((n) => n.id)],
            },
            { id: "notice", component: "Text", text: { path: "/notice" }, style: "caption", tone: this.lastUiTone },
            ...feedNodes,
            {
              id: "add_card",
              component: "Card",
              title: "Add Subscription",
              children: ["inp_url", "inp_name", "btn_add"],
            },
            {
              id: "inp_url",
              component: "TextInput",
              label: "Feed URL",
              bindingPath: "newFeedUrl",
              placeholder: "https://example.com/feed.xml",
              defaultValue: "",
            },
            {
              id: "inp_name",
              component: "TextInput",
              label: "Display Name (optional)",
              bindingPath: "newFeedName",
              defaultValue: "",
            },
            { id: "btn_add", component: "Button", label: "Add Feed", actionId: "add_feed", tone: "primary" },
          ],
        },
      },
      {
        updateDataModel: {
          surfaceId: "rss-settings-page",
          value: { notice: this.lastUiNotice, newFeedUrl: "", newFeedName: "" },
        },
      },
    ];
  }

  private async reply(
    event: RssInboundEvent,
    text: string,
    suffix: string,
    extras?: { a2ui?: unknown[]; surfaceUpdate?: { surfaceId: string; rev: number } },
  ): Promise<void> {
    const idempotencyKey = createHash("sha256")
      .update(`${event.eventId}|rss|${event.conversationId}|${suffix}`)
      .digest("hex")
      .slice(0, 32);
    await this.sender.send({
      schemaVersion: 1,
      botId: "rss",
      conversationId: event.conversationId,
      replyToMessageId: event.messageId,
      text,
      ...(extras?.a2ui ? { a2ui: extras.a2ui } : {}),
      ...(extras?.surfaceUpdate ? { surfaceUpdate: extras.surfaceUpdate } : {}),
      idempotencyKey,
    });
  }
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let over = false;
    req.on("data", (c: Buffer) => {
      if (over) return;
      total += c.length;
      if (total > maxBytes) {
        over = true;
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!over) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

export function createRssBotServer(service: RssBotService): Server {
  return createServer(async (req, res) => {
    const url = req.url ?? "/";
    const method = req.method ?? "GET";

    if (url === "/healthz" && method === "GET") {
      writeJson(res, 200, { ok: true, pluginId: "rss-bot" });
      return;
    }

    if (url.startsWith("/ui/surface") && method === "GET") {
      const parsedUrl = new URL(url, "http://127.0.0.1");
      const page = parsedUrl.searchParams.get("page") ?? "settings";
      writeJson(res, 200, service.getUiSurface(page));
      return;
    }

    if (url === "/ui/action" && method === "POST") {
      const raw = await readBoundedBody(req, MAX_BODY_BYTES);
      if (raw === null) {
        writeJson(res, 413, { ok: false, error: "payload_too_large" });
        return;
      }
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        writeJson(res, 400, { ok: false, error: "invalid_json" });
        return;
      }
      const outcome = await service.handleUiAction({
        surfaceId: typeof body.surfaceId === "string" ? body.surfaceId : undefined,
        actionId: typeof body.actionId === "string" ? body.actionId : undefined,
        dataModel:
          body.dataModel && typeof body.dataModel === "object"
            ? (body.dataModel as Record<string, unknown>)
            : undefined,
      });
      writeJson(res, 200, outcome);
      return;
    }

    if (url === "/bot/event" && method === "POST") {
      const raw = await readBoundedBody(req, MAX_BODY_BYTES);
      if (raw === null) {
        writeJson(res, 413, { ok: false, error: "payload_too_large" });
        return;
      }
      let event: RssInboundEvent;
      try {
        event = JSON.parse(raw) as RssInboundEvent;
      } catch {
        writeJson(res, 400, { ok: false, error: "invalid_json" });
        return;
      }
      writeJson(res, 202, { ok: true, accepted: true, eventId: event.eventId });
      void service.handleEvent(event).catch((err) => {
        console.error("[rss-bot] error handling event", event.eventId, err);
      });
      return;
    }

    writeJson(res, 404, { ok: false, error: "not_found" });
  });
}
