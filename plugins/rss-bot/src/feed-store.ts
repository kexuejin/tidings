// SPDX-License-Identifier: GPL-3.0-only

import { DatabaseSync } from "node:sqlite";

export interface FeedRecord {
  url: string;
  name: string;
  addedAt: number;
}

export interface FeedItem {
  feedName: string;
  title: string;
  link: string;
  published: string;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? decodeXmlEntities(m[1]) : "";
}

/**
 * Minimal zero-dependency parser supporting both RSS 2.0 (<item>) and Atom (<entry>).
 */
export function parseFeedXml(xml: string, feedName: string, limit = 5): FeedItem[] {
  const items: FeedItem[] = [];
  const rssBlocks = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  if (rssBlocks.length > 0) {
    for (const m of rssBlocks.slice(0, limit)) {
      const block = m[1];
      const title = extractTag(block, "title");
      const link = extractTag(block, "link");
      const published = extractTag(block, "pubDate") || extractTag(block, "dc:date");
      if (title) items.push({ feedName, title, link, published });
    }
    return items;
  }

  const atomBlocks = [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)];
  for (const m of atomBlocks.slice(0, limit)) {
    const block = m[1];
    const title = extractTag(block, "title");
    const hrefMatch = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
    const link = hrefMatch ? decodeXmlEntities(hrefMatch[1]) : extractTag(block, "link");
    const published = extractTag(block, "updated") || extractTag(block, "published");
    if (title) items.push({ feedName, title, link, published });
  }
  return items;
}

export class FeedStore {
  private readonly db: DatabaseSync;

  constructor(dbPath = ":memory:") {
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rss_feeds (
        url TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        added_at INTEGER NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  listFeeds(): FeedRecord[] {
    const rows = this.db
      .prepare(`SELECT url, name, added_at FROM rss_feeds ORDER BY added_at ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      url: String(r.url),
      name: String(r.name),
      addedAt: Number(r.added_at),
    }));
  }

  addFeed(rawUrl: string, rawName?: string): FeedRecord {
    const url = rawUrl.trim();
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      throw new Error(`Invalid feed URL '${url}': must start with http:// or https://`);
    }
    let fallbackName = url;
    try {
      fallbackName = new URL(url).hostname;
    } catch {
      // Keep raw URL if URL parser fails.
    }
    const name = rawName?.trim() || fallbackName;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO rss_feeds (url, name, added_at) VALUES (?, ?, ?)
         ON CONFLICT(url) DO UPDATE SET name = excluded.name`,
      )
      .run(url, name, now);
    return { url, name, addedAt: now };
  }

  removeFeed(urlOrName: string): number {
    const key = urlOrName.trim();
    if (!key) return 0;
    const info = this.db.prepare(`DELETE FROM rss_feeds WHERE url = ? OR name = ?`).run(key, key);
    return Number(info.changes);
  }
}
