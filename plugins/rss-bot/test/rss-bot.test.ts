// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { assertPublicHttpUrl, FeedStore, isPrivateOrReservedIp, parseFeedXml } from "../src/feed-store.ts";
import { createRssBotServer, RssBotService, type RssBotSender, type RssOutboundMessage } from "../src/rss-bot.ts";

function startFakeFeedServer(): Promise<{ server: Server; rssUrl: string; atomUrl: string }> {
  const server = createServer((req, res) => {
    if (req.url === "/rss.xml") {
      res.writeHead(200, { "Content-Type": "application/rss+xml" });
      res.end(`<?xml version="1.0"?><rss version="2.0"><channel>
        <item><title>Tenon Pure Bot Base</title><link>https://tenon.app/1</link></item>
        <item><title>A2UI Native Renderer</title><link>https://tenon.app/2</link></item>
      </channel></rss>`);
      return;
    }
    if (req.url === "/atom.xml") {
      res.writeHead(200, { "Content-Type": "application/atom+xml" });
      res.end(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
        <entry><title>Kotlin Multiplatform Release</title><link href="https://kotlinlang.org/news"/></entry>
      </feed>`);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        server,
        rssUrl: `http://127.0.0.1:${port}/rss.xml`,
        atomUrl: `http://127.0.0.1:${port}/atom.xml`,
      });
    });
  });
}

test("parseFeedXml supports both RSS 2.0 and Atom formats", () => {
  const rss = parseFeedXml(`<rss><channel><item><title><![CDATA[Hello &amp; World]]></title><link>https://a.test</link></item></channel></rss>`, "News");
  assert.equal(rss.length, 1);
  assert.equal(rss[0].title, "Hello & World");

  const atom = parseFeedXml(`<feed><entry><title>Atom Post</title><link href="https://b.test/1"/></entry></feed>`, "Blog");
  assert.equal(atom.length, 1);
  assert.equal(atom[0].link, "https://b.test/1");
});

test("rss-bot subscribes via A2UI settings and emits A2UI v0.9 digest card on /latest", async () => {
  const fake = await startFakeFeedServer();
  const sent: RssOutboundMessage[] = [];
  const sender: RssBotSender = {
    async send(msg) {
      sent.push(msg);
    },
  };
  const store = new FeedStore(":memory:");
  const service = new RssBotService(store, sender, { allowPrivateUrls: true });

  try {
    // 1. Add feed through A2UI settings page action.
    const added = await service.handleUiAction({
      surfaceId: "rss-settings-page",
      actionId: "add_feed",
      dataModel: { newFeedUrl: fake.rssUrl, newFeedName: "Tenon News" },
    });
    assert.equal(added.ok, true);
    assert.equal(store.listFeeds().length, 1);

    // 2. Add second Atom feed via chat /add command.
    await service.handleEvent({
      schemaVersion: 1,
      eventId: "e-add",
      type: "command",
      botId: "rss",
      conversationId: "group:reading",
      messageId: "m1",
      senderId: "phone-owner",
      command: "add",
      args: [fake.atomUrl, "Kotlin"],
      ts: 1_700_000_001_000,
    });
    assert.equal(store.listFeeds().length, 2);

    // 3. Trigger /latest and confirm A2UI v0.9 digest card is emitted.
    await service.handleEvent({
      schemaVersion: 1,
      eventId: "e-latest",
      type: "command",
      botId: "rss",
      conversationId: "group:reading",
      messageId: "m2",
      senderId: "phone-owner",
      command: "latest",
      args: [],
      ts: 1_700_000_002_000,
    });

    const digestMsg = sent.at(-1)!;
    assert.equal(digestMsg.botId, "rss");
    assert.ok(Array.isArray(digestMsg.a2ui) && digestMsg.a2ui.length === 3);
    assert.equal(digestMsg.surfaceUpdate?.rev, 1);
    assert.match(digestMsg.text, /Tenon Pure Bot Base/);
    assert.match(digestMsg.text, /Kotlin Multiplatform Release/);
  } finally {
    store.close();
    await new Promise<void>((r) => fake.server.close(() => r()));
  }
});

test("rss-bot blocks SSRF private/loopback/metadata IPs and enforces UI & webhook auth", async () => {
  assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
  assert.equal(isPrivateOrReservedIp("10.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("172.16.5.1"), true);
  assert.equal(isPrivateOrReservedIp("192.168.1.1"), true);
  assert.equal(isPrivateOrReservedIp("::1"), true);
  assert.equal(isPrivateOrReservedIp("fc00::1"), true);
  assert.equal(isPrivateOrReservedIp("fe80::1"), true);
  assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("93.184.216.34"), false);

  await assert.rejects(() => assertPublicHttpUrl("http://127.0.0.1:8080/feed.xml"));
  await assert.rejects(() => assertPublicHttpUrl("http://169.254.169.254/latest/meta-data/"));
  await assert.rejects(() => assertPublicHttpUrl("http://[::ffff:127.0.0.1]/feed.xml"));
  await assert.rejects(() => assertPublicHttpUrl("http://[::ffff:169.254.169.254]/latest/meta-data/"));
  await assert.rejects(() => assertPublicHttpUrl("http://[::ffff:10.0.0.1]/feed.xml"));
  await assert.rejects(() => assertPublicHttpUrl("http://localhost/feed.xml"));
  await assert.rejects(() => assertPublicHttpUrl("file:///etc/passwd"));

  const store = new FeedStore(":memory:");
  const sender: RssBotSender = { async send() {} };
  const service = new RssBotService(store, sender);
  const server = createRssBotServer(service, { uiToken: "tui_rss_secret", webhookSecret: "twh_rss_secret" });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  try {
    // Missing UI token -> 401
    assert.equal((await fetch(`${base}/ui/surface?page=settings`)).status, 401);
    // Cross-site Origin -> 403
    assert.equal(
      (await fetch(`${base}/ui/surface?page=settings`, {
        headers: { "X-Tenon-UI-Token": "tui_rss_secret", Origin: "https://evil.example" },
      })).status,
      403,
    );
    // Valid UI token -> 200
    assert.equal(
      (await fetch(`${base}/ui/surface?page=settings`, {
        headers: { "X-Tenon-UI-Token": "tui_rss_secret" },
      })).status,
      200,
    );
    // Missing webhook secret -> 401
    assert.equal(
      (await fetch(`${base}/bot/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: "e1" }),
      })).status,
      401,
    );
    // Valid webhook secret -> 202
    assert.equal(
      (await fetch(`${base}/bot/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tenon-Webhook-Token": "twh_rss_secret" },
        body: JSON.stringify({
          schemaVersion: 1,
          eventId: "e1",
          type: "message",
          botId: "rss",
          conversationId: "dm:owner",
          messageId: "m1",
          senderId: "bot:rss",
          text: "hi",
          ts: Date.now(),
        }),
      })).status,
      202,
    );
  } finally {
    store.close();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
