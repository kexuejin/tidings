// SPDX-License-Identifier: GPL-3.0-only

import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export const UI_COOKIE_NAME = "tenon_ui_token";

export function tokensMatch(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function safeDecodeURIComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function readCookie(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader) return "";
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return safeDecodeURIComponent(part.slice(idx + 1).trim()) ?? "";
    }
  }
  return "";
}

export function writeJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders?: Record<string, string | number>,
): void {
  const body = JSON.stringify(payload);
  const headers: Record<string, string | number> = {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    ...extraHeaders,
  };
  if (status === 413 && !("Connection" in headers)) {
    headers["Connection"] = "close";
  }
  res.writeHead(status, headers);
  res.end(body);
}

export function writeHtml(res: ServerResponse, html: string, setUiCookieToken?: string): void {
  const headers: Record<string, string | number> = {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Cache-Control": "no-store",
  };
  if (setUiCookieToken) {
    headers["Set-Cookie"] = `${UI_COOKIE_NAME}=${encodeURIComponent(setUiCookieToken)}; HttpOnly; SameSite=Strict; Path=/`;
  }
  res.writeHead(200, headers);
  res.end(html);
}

export function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let exceeded = false;
    req.on("data", (chunk: Buffer) => {
      if (exceeded) return;
      total += chunk.length;
      if (total > maxBytes) {
        exceeded = true;
        chunks.length = 0;
        req.resume();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!exceeded) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => {
      if (!exceeded) reject(err);
    });
  });
}

export function isLoopbackOriginAllowed(req: IncomingMessage): boolean {
  const fetchSite = req.headers["sec-fetch-site"];
  if (typeof fetchSite === "string" && fetchSite.toLowerCase() === "cross-site") {
    return false;
  }
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:") return false;
    if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost" && parsed.hostname !== "[::1]") {
      return false;
    }
    const hostHeader = req.headers.host?.trim();
    if (hostHeader && parsed.host !== hostHeader) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function authorizeUiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  expectedUiToken: string,
  allowQueryToken = false,
): { ok: boolean; setCookie: boolean } {
  if (!isLoopbackOriginAllowed(req)) {
    writeJson(res, 403, { ok: false, error: "forbidden_origin", message: "Cross-origin loopback access is forbidden" });
    return { ok: false, setCookie: false };
  }
  const cleanExpected = expectedUiToken.trim();
  if (!cleanExpected) {
    return { ok: true, setCookie: false };
  }
  const headerVal = req.headers["x-tenon-ui-token"];
  const headerToken = typeof headerVal === "string" ? headerVal.trim() : "";
  if (headerToken && tokensMatch(headerToken, cleanExpected)) {
    return { ok: true, setCookie: false };
  }
  const cookieToken = readCookie(req.headers.cookie, UI_COOKIE_NAME);
  if (cookieToken && tokensMatch(cookieToken, cleanExpected)) {
    return { ok: true, setCookie: false };
  }
  if (allowQueryToken) {
    try {
      const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
      const queryToken = parsed.searchParams.get("uiToken")?.trim() ?? "";
      if (queryToken && tokensMatch(queryToken, cleanExpected)) {
        return { ok: true, setCookie: true };
      }
    } catch {
      // ignore malformed URL
    }
  }
  writeJson(res, 401, { ok: false, error: "unauthorized", message: "Missing or invalid UI token" });
  return { ok: false, setCookie: false };
}

export function authorizeWebhookRequest(
  req: IncomingMessage,
  res: ServerResponse,
  expectedSecret: string,
): boolean {
  const cleanExpected = expectedSecret.trim();
  if (!cleanExpected) {
    return true;
  }
  const raw = req.headers["x-tenon-webhook-token"];
  const actual = typeof raw === "string" ? raw.trim() : "";
  if (!actual || !tokensMatch(actual, cleanExpected)) {
    writeJson(res, 401, { ok: false, error: "unauthorized", message: "Missing or invalid webhook token" });
    return false;
  }
  return true;
}

export function authorizeBearerRequest(
  req: IncomingMessage,
  res: ServerResponse,
  expectedToken: string,
): boolean {
  const cleanExpected = expectedToken.trim();
  if (!cleanExpected) {
    return true;
  }
  const auth = req.headers.authorization;
  const raw = typeof auth === "string" ? auth.trim() : "";
  const prefix = "Bearer ";
  if (!raw.startsWith(prefix)) {
    writeJson(res, 401, { error: "unauthorized", message: "Missing or invalid bearer token" });
    return false;
  }
  const actual = raw.slice(prefix.length);
  if (!tokensMatch(actual, cleanExpected)) {
    writeJson(res, 401, { error: "unauthorized", message: "Missing or invalid bearer token" });
    return false;
  }
  return true;
}

export function createSafeHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void,
  onError?: (err: unknown, req: IncomingMessage) => void,
): Server {
  return createServer((req, res) => {
    void Promise.resolve()
      .then(() => handler(req, res))
      .catch((err) => {
        if (onError) {
          try {
            onError(err, req);
          } catch {
            // ignore error logger failure
          }
        } else {
          const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
          console.error(`[plugin-http] unhandled request error (${req.method ?? "GET"} ${req.url ?? "/"}): ${detail}`);
        }
        if (!res.headersSent && !res.writableEnded) {
          writeJson(res, 500, { ok: false, error: "internal_error", message: "Internal server error" });
        } else if (!res.writableEnded) {
          res.end();
        }
      });
  });
}
