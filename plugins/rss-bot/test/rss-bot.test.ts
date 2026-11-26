// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { FeedStore, parseFeedXml } from "../src/feed-store.ts";
import { RssBotService, type RssBotSender, type RssOutboundMessage } from "../src/rss-bot.ts";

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
  const service = new RssBotService(store, sender);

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
