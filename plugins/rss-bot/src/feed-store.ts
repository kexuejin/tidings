// SPDX-License-Identifier: GPL-3.0-only

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { DatabaseSync } from "node:sqlite";

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 addresses: dotted-quad (::ffff:127.0.0.1) or WHATWG URL hex form (::ffff:7f00:1)
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice("::ffff:".length);
    if (isIP(mapped) === 4) return isPrivateOrReservedIp(mapped);
    const hexParts = mapped.split(":");
    if (hexParts.length === 2 && hexParts.every((h) => /^[0-9a-f]{1,4}$/.test(h))) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIp(ipv4);
    }
    return true;
  }

  const version = isIP(ip);
  if (version === 4) {
    const parts = ip.split(".").map((p) => Number(p));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (version === 6) {
    if (ip === "::" || ip === "::1") return true;
    // Block NAT64 well-known prefix (64:ff9b::/96) and full-form IPv4-mapped (0:0:0:0:0:ffff:...)
    if (ip.startsWith("64:ff9b:") || ip.includes(":ffff:")) return true;
    const firstHextet = parseInt(ip.split(":")[0] || "0", 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
  }

  return true;
}

export async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid feed URL '${trimmed}'`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Invalid feed URL '${trimmed}': only http:// and https:// are allowed`);
  }
  const hostname = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error(`Forbidden feed host '${hostname}': loopback/local addresses are not allowed`);
  }
  if (isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`Forbidden feed IP '${hostname}': private or reserved IP ranges are not allowed`);
    }
    return parsed;
  }
  const resolved = await lookup(hostname, { all: true });
  if (!resolved.length) {
    throw new Error(`Unable to resolve feed host '${hostname}'`);
  }
  for (const addr of resolved) {
    if (isPrivateOrReservedIp(addr.address)) {
      throw new Error(`Forbidden feed host '${hostname}': resolves to private/reserved IP ${addr.address}`);
    }
  }
  return parsed;
}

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
