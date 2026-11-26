// SPDX-License-Identifier: GPL-3.0-only
//
// Minimal standalone Tenon long-poll bot example (no plugin directory, no inbound port).
// Run: TENON_CONTROL_URL=http://127.0.0.1:<port> TENON_BOT_TOKEN=<token> node plugins/examples/long-poll-echo-bot.ts

const controlUrl = (process.env.TENON_CONTROL_URL ?? "http://127.0.0.1:41100").replace(/\/+$/, "");
const botToken = process.env.TENON_BOT_TOKEN ?? "";
if (!botToken) {
  console.error("TENON_BOT_TOKEN is required");
  process.exit(1);
}

let offset = 0;
let running = true;
process.on("SIGINT", () => { running = false; });
process.on("SIGTERM", () => { running = false; });

while (running) {
  const res = await fetch(`${controlUrl}/v1/bot/updates?offset=${offset}&timeout=2`, {
    headers: { Authorization: `Bearer ${botToken}` },
  }).catch(() => null);
  if (!res) continue;
  if (res.status === 401) {
    console.error("Token rejected (401); exiting.");
    process.exit(2);
  }
  if (!res.ok) continue;
  const body = (await res.json()) as {
    updates?: Array<{ offset: number; event: { eventId: string; conversationId: string; messageId: string; text?: string; command?: string } }>;
  };
  for (const item of body.updates ?? []) {
    offset = Math.max(offset, item.offset);
    const ev = item.event;
    const reply = ev.command ? `pong:/${ev.command}` : `echo:${ev.text ?? ""}`;
    await fetch(`${controlUrl}/v1/bot/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${botToken}`,
      },
      body: JSON.stringify({
        schemaVersion: 1,
        conversationId: ev.conversationId,
        replyToMessageId: ev.messageId,
        text: reply,
        idempotencyKey: `lp-${ev.eventId}`,
      }),
    });
  }
}
