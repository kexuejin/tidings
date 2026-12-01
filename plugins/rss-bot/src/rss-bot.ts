// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from "node:crypto";
import type { Server } from "node:http";
import {
  authorizeUiRequest,
  authorizeWebhookRequest,
  createSafeHttpServer,
  readBoundedBody,
  writeJson,
} from "../../../packages/plugin-core/src/index.ts";
import { assertPublicHttpUrl, FeedStore, parseFeedXml, type FeedItem } from "./feed-store.ts";

const A2UI_CATALOG_ID = "https://tenon.app/catalogs/relay-v0.9.json";
const MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_MAX_FEED_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECT_HOPS = 3;
const DEFAULT_FETCH_CONCURRENCY = 4;

export interface RssBotServiceOptions {
  /** Only for unit tests using loopback fake feed servers. Production always defaults to false. */
  allowPrivateUrls?: boolean;
  maxFeedBytes?: number;
  fetchConcurrency?: number;
}

export interface RssBotHttpOptions {
  uiToken?: string;
  webhookSecret?: string;
}

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string | null> {
  const cl = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(cl) && cl > maxBytes) {
    try {
      await res.body?.cancel();
    } catch {
      // ignore cancel errors
    }
    return null;
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function fetchFeedXmlSafely(
  initialUrl: string,
  signal: AbortSignal,
  allowPrivateUrls: boolean,
  maxBytes: number,
): Promise<string | null> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    if (!allowPrivateUrls) {
      await assertPublicHttpUrl(currentUrl);
    }
    const res = await fetch(currentUrl, { method: "GET", signal, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      if (!loc || hop === MAX_REDIRECT_HOPS) return null;
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }
    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      return null;
    }
    return readBoundedResponseText(res, maxBytes);
  }
  return null;
}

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
  private readonly allowPrivateUrls: boolean;
  private readonly maxFeedBytes: number;
  private readonly fetchConcurrency: number;
  private latestItems: FeedItem[] = [];
  private lastUiNotice = "支持任意 RSS 2.0 或 Atom 订阅源，零大模型依赖";
  private lastUiTone: "muted" | "success" | "danger" = "muted";

  constructor(store: FeedStore, sender: RssBotSender, options: RssBotServiceOptions = {}) {
    this.store = store;
    this.sender = sender;
    this.allowPrivateUrls = options.allowPrivateUrls === true;
    this.maxFeedBytes = options.maxFeedBytes ?? DEFAULT_MAX_FEED_BYTES;
    this.fetchConcurrency = Math.max(1, options.fetchConcurrency ?? DEFAULT_FETCH_CONCURRENCY);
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
          if (!this.allowPrivateUrls) {
            await assertPublicHttpUrl(url);
          }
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
        if (!this.allowPrivateUrls) {
          await assertPublicHttpUrl(url);
        }
        const added = this.store.addFeed(url, name);
        this.lastUiNotice = `已添加订阅源：${added.name}`;
        this.lastUiTone = "success";
      } catch (err) {
        this.lastUiNotice = err instanceof Error ? err.message : String(err);
        this.lastUiTone = "danger";
      }
      return { ok: this.lastUiTone === "success", notice: this.lastUiNotice, a2ui: this.buildSettingsPage() };
    }

    if (actionId === "remove_feed") {
      const target = typeof data.removeTarget === "string" ? data.removeTarget.trim() : "";
      const removed = target ? this.store.removeFeed(target) : 0;
      this.lastUiNotice = removed > 0 ? `已移除订阅源：${target}` : `未找到订阅源：${target || "未选择"}`;
      this.lastUiTone = removed > 0 ? "success" : "danger";
      return { ok: removed > 0, notice: this.lastUiNotice, a2ui: this.buildSettingsPage() };
    }

    if (actionId === "fetch_digest") {
      const items = await this.fetchAllLatest(8);
      this.lastUiNotice = `已拉取最新 ${items.length} 条资讯`;
      this.lastUiTone = "success";
      return { ok: true, notice: this.lastUiNotice, a2ui: this.buildDigestPage() };
    }

    const page = payload.surfaceId === "rss-digest-page" ? "digest" : "settings";
    return { ok: true, notice: "已刷新", a2ui: this.getUiSurface(page) };
  }

  async fetchAllLatest(maxTotal = 6): Promise<FeedItem[]> {
    const feeds = this.store.listFeeds();
    if (feeds.length === 0) {
      this.latestItems = [];
      return this.latestItems;
    }
    const perFeed: FeedItem[][] = new Array(feeds.length);
    let cursor = 0;
    const workerCount = Math.min(this.fetchConcurrency, feeds.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < feeds.length) {
          const idx = cursor++;
          const feed = feeds[idx];
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), 5000);
          try {
            const xml = await fetchFeedXmlSafely(
              feed.url,
              ac.signal,
              this.allowPrivateUrls,
              this.maxFeedBytes,
            );
            perFeed[idx] = xml ? parseFeedXml(xml, feed.name, 4) : [];
          } catch {
            // Ignore unreachable or forbidden individual feed so healthy feeds still render.
            perFeed[idx] = [];
          } finally {
            clearTimeout(timer);
          }
        }
      }),
    );
    const collected = perFeed.flat();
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
        : [{ id: "dig_empty", component: "Text", text: "暂无缓存资讯，点击下方「立即拉取最新」获取。", tone: "muted" }];
    return [
      { createSurface: { surfaceId: "rss-digest-page", catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      {
        updateComponents: {
          surfaceId: "rss-digest-page",
          components: [
            {
              id: "root",
              component: "Column",
              children: ["status_callout", "card", "actions"],
            },
            {
              id: "status_callout",
              component: "Callout",
              title: "订阅摘要看板",
              text: { path: "/notice" },
              tone: this.lastUiTone,
            },
            {
              id: "card",
              component: "Card",
              title: `最新文章（${items.length} 条）`,
              children: itemNodes.map((n) => n.id),
            },
            ...itemNodes,
            { id: "actions", component: "Row", children: ["btn_fetch"] },
            { id: "btn_fetch", component: "Button", label: "立即拉取最新", actionId: "fetch_digest", tone: "primary" },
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
            component: "Link",
            label: f.name,
            url: f.url,
            subtitle: f.url,
          }))
        : [{ id: "feed_empty", component: "Text", text: "尚未添加任何订阅源", tone: "muted" }];
    const defaultRemove = feeds[0]?.name ?? "";
    const removeBlock =
      feeds.length > 0
        ? [
            {
              id: "remove_card",
              component: "Card",
              title: "移除已有订阅",
              children: ["sel_remove", "remove_actions"],
            },
            {
              id: "sel_remove",
              component: "Select",
              label: "选择要移除的订阅源",
              bindingPath: "removeTarget",
              options: feeds.map((f) => ({ value: f.name, label: `${f.name}（${f.url}）` })),
              defaultValue: defaultRemove,
            },
            { id: "remove_actions", component: "Row", children: ["btn_remove"] },
            {
              id: "btn_remove",
              component: "ConfirmAction",
              label: "删除选中订阅",
              confirmPrompt: "确认移除该 RSS 订阅源？",
              actionId: "remove_feed",
              tone: "danger",
            },
          ]
        : [];

    return [
      { createSurface: { surfaceId: "rss-settings-page", catalogId: A2UI_CATALOG_ID, rootId: "root" } },
      {
        updateComponents: {
          surfaceId: "rss-settings-page",
          components: [
            {
              id: "root",
              component: "Column",
              children: [
                "status_callout",
                "add_card",
                "list_card",
                ...(feeds.length > 0 ? ["remove_card"] : []),
              ],
            },
            {
              id: "status_callout",
              component: "Callout",
              title: "RSS 订阅管理",
              text: { path: "/notice" },
              tone: this.lastUiTone,
            },
            {
              id: "add_card",
              component: "Card",
              title: "添加新订阅源",
              children: ["inp_url", "inp_name", "add_actions"],
            },
            {
              id: "inp_url",
              component: "TextInput",
              label: "订阅地址（RSS / Atom URL）",
              bindingPath: "newFeedUrl",
              placeholder: "https://example.com/feed.xml",
              defaultValue: "",
            },
            {
              id: "inp_name",
              component: "TextInput",
              label: "自定义名称（可选）",
              bindingPath: "newFeedName",
              placeholder: "留空自动提取站点名称",
              defaultValue: "",
            },
            { id: "add_actions", component: "Row", children: ["btn_add"] },
            { id: "btn_add", component: "Button", label: "添加订阅", actionId: "add_feed", tone: "primary" },
            {
              id: "list_card",
              component: "Card",
              title: `已订阅列表（${feeds.length}）`,
              children: feedNodes.map((n) => n.id),
            },
            ...feedNodes,
            ...removeBlock,
          ],
        },
      },
      {
        updateDataModel: {
          surfaceId: "rss-settings-page",
          value: { notice: this.lastUiNotice, newFeedUrl: "", newFeedName: "", removeTarget: defaultRemove },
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

export function createRssBotServer(service: RssBotService, options: RssBotHttpOptions = {}): Server {
  const expectedUiToken = options.uiToken?.trim() || "";
  const expectedWebhookSecret = options.webhookSecret?.trim() || "";
  return createSafeHttpServer(async (req, res) => {
    const url = req.url ?? "/";
    const method = req.method ?? "GET";

    if (url === "/healthz" && method === "GET") {
      writeJson(res, 200, { ok: true, pluginId: "rss-bot" });
      return;
    }

    if (url.startsWith("/ui/surface") && method === "GET") {
      if (!authorizeUiRequest(req, res, expectedUiToken, false).ok) return;
      const parsedUrl = new URL(url, "http://127.0.0.1");
      const page = parsedUrl.searchParams.get("page") ?? "settings";
      writeJson(res, 200, service.getUiSurface(page));
      return;
    }

    if (url === "/ui/action" && method === "POST") {
      if (!authorizeUiRequest(req, res, expectedUiToken, false).ok) return;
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
      if (!authorizeWebhookRequest(req, res, expectedWebhookSecret)) return;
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
