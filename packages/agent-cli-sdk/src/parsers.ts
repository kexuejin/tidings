// SPDX-License-Identifier: GPL-3.0-only

import type { DriverEvent } from "./types.ts";
import type { ParserFamily } from "./spec.ts";

function asObject(line: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(line) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function sessionOf(obj: Record<string, unknown>): string {
  for (const key of ["session_id", "sessionId", "thread_id", "conversation_id"]) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** claude 同族：assistant 消息块 + result 终态。 */
export function parseClaudeStreamJson(line: string): DriverEvent[] {
  const obj = asObject(line);
  if (!obj) return [];
  const out: DriverEvent[] = [];
  const sid = sessionOf(obj);
  if (sid) out.push({ type: "session", sessionId: sid });

  const type = String(obj.type ?? "");
  if (type === "assistant") {
    const msg = obj.message && typeof obj.message === "object" ? (obj.message as Record<string, unknown>) : null;
    const content = Array.isArray(msg?.content) ? msg.content : [];
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string" && b.text) {
        out.push({ type: "text", text: b.text });
      } else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking) {
        out.push({ type: "thinking", text: b.thinking });
      } else if (b.type === "tool_use" && typeof b.name === "string") {
        out.push({
          type: "tool_call",
          tool: b.name,
          ...(typeof b.id === "string" ? { callId: b.id } : {}),
          ...(b.input ? { inputSummary: JSON.stringify(b.input).slice(0, 120) } : {}),
        });
      }
    }
    return out;
  }

  if (type === "result") {
    if (obj.is_error === true) {
      out.push({ type: "error", message: typeof obj.result === "string" ? obj.result : "CLI returned an error" });
      return out;
    }
    if (obj.structured_output && typeof obj.structured_output === "object") {
      out.push({ type: "text", text: JSON.stringify(obj.structured_output), final: true });
    } else if (typeof obj.result === "string" && obj.result.trim()) {
      out.push({ type: "text", text: obj.result, final: true });
    }
    return out;
  }

  if (type === "error") {
    const msg = typeof obj.message === "string" ? obj.message : JSON.stringify(obj.error ?? "error");
    out.push({ type: "error", message: msg });
  }
  return out;
}

/** gemini-cli 同族：message(role=assistant) / tool_use / result(response)。 */
export function parseGeminiStreamJson(line: string): DriverEvent[] {
  const obj = asObject(line);
  if (!obj) return [];
  const out: DriverEvent[] = [];
  const sid = sessionOf(obj);
  if (sid) out.push({ type: "session", sessionId: sid });

  const type = String(obj.type ?? "");
  if (type === "message" && obj.role === "assistant") {
    if (typeof obj.content === "string" && obj.content) out.push({ type: "text", text: obj.content });
    return out;
  }
  if (type === "tool_use") {
    const tool =
      typeof obj.tool_name === "string" ? obj.tool_name : typeof obj.name === "string" ? obj.name : "tool";
    out.push({ type: "tool_call", tool, ...(typeof obj.tool_id === "string" ? { callId: obj.tool_id } : {}) });
    return out;
  }
  if (type === "result") {
    if (obj.status === "error") {
      out.push({ type: "error", message: typeof obj.error === "string" ? obj.error : "CLI failed" });
    } else if (typeof obj.response === "string" && obj.response.trim()) {
      out.push({ type: "text", text: obj.response, final: true });
    }
    return out;
  }
  if (type === "error") {
    out.push({ type: "error", message: typeof obj.message === "string" ? obj.message : "CLI error" });
  }
  return out;
}

/** codex 同族：thread.started / item.* / turn.failed。 */
export function parseCodexJsonl(line: string): DriverEvent[] {
  const obj = asObject(line);
  if (!obj) return [];
  const out: DriverEvent[] = [];
  const type = String(obj.type ?? "");

  if (type === "thread.started" && typeof obj.thread_id === "string" && obj.thread_id.trim()) {
    return [{ type: "session", sessionId: obj.thread_id.trim() }];
  }

  if (type === "item.started" || type === "item.completed") {
    const item = obj.item && typeof obj.item === "object" ? (obj.item as Record<string, unknown>) : null;
    const itemType = String(item?.type ?? "");
    if (type === "item.completed" && (itemType === "agent_message" || itemType === "message")) {
      const text = typeof item?.text === "string" ? item.text : "";
      if (text) out.push({ type: "text", text, final: true });
    } else if (itemType === "reasoning" && typeof item?.text === "string" && item.text) {
      out.push({ type: "thinking", text: item.text });
    } else if (itemType === "command_execution" || itemType === "mcp_tool_call" || itemType === "file_change") {
      out.push({
        type: "tool_call",
        tool: itemType,
        ...(typeof item?.command === "string" ? { inputSummary: item.command.slice(0, 120) } : {}),
      });
    }
    return out;
  }

  if (type === "turn.failed" || type === "error") {
    const errObj = obj.error && typeof obj.error === "object" ? (obj.error as Record<string, unknown>) : null;
    const msg =
      typeof errObj?.message === "string"
        ? errObj.message
        : typeof obj.message === "string"
          ? obj.message
          : "CLI execution failed";
    out.push({ type: "error", message: msg });
  }
  return out;
}

/** 非空行即 text；给只支持纯文本输出的 CLI 用。 */
export function parsePlainText(line: string): DriverEvent[] {
  const text = line.replace(/\r$/, "");
  if (!text.trim()) return [];
  return [{ type: "text", text }];
}

/**
 * 未实测行格式时的兜底：先按已知三族认结构，再认单对象里的 result/response/text/content，
 * 最后退化成原文。**任何情况下都不返回空数组把回执丢掉** —— 认不出就原样给出去。
 */
export function parseJsonOrText(line: string): DriverEvent[] {
  const obj = asObject(line);
  if (!obj) return parsePlainText(line);

  for (const parser of [parseClaudeStreamJson, parseGeminiStreamJson, parseCodexJsonl]) {
    const events = parser(line);
    // 只认「有实质事件」的解析结果：三族解析器都会先吐 session，
    // 若拿 session 就算命中，后面的 text 会被前一个族吞掉。
    if (events.some((e) => e.type !== "session")) return events;
  }

  const sid = sessionOf(obj);
  const out: DriverEvent[] = [];
  if (sid) out.push({ type: "session", sessionId: sid });

  for (const key of ["result", "response", "text", "content", "message"]) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) {
      out.push({ type: "text", text: value, final: true });
      return out;
    }
  }
  if (obj.error !== undefined) {
    const msg = typeof obj.error === "string" ? obj.error : JSON.stringify(obj.error);
    out.push({ type: "error", message: msg });
    return out;
  }
  if (out.length > 0) return out;
  return parsePlainText(line);
}

export function parserFor(family: ParserFamily): (line: string) => DriverEvent[] {
  switch (family) {
    case "claude-stream-json":
      return parseClaudeStreamJson;
    case "gemini-stream-json":
      return parseGeminiStreamJson;
    case "codex-jsonl":
      return parseCodexJsonl;
    case "plain-text":
      return parsePlainText;
    case "json-or-text":
      return parseJsonOrText;
  }
}

const MODEL_ID_PATTERN = /^[a-z0-9._:/-]+$/i;

/**
 * 模型目录解析：`json-array` 认 `[{slug|id|model, display_name|name}]` 或字符串数组；
 * `lines` 按行取第一列（tab / 连续空格分隔），过滤掉不像模型 id 的行。
 * 解析不出就返回空数组，由调用方决定用 fallback —— 不在这里编模型名。
 */
export function parseModelList(
  text: string,
  parser: "json-array" | "lines",
): { id: string; label: string }[] {
  const out: { id: string; label: string }[] = [];
  const seen = new Set<string>();
  const push = (rawId: unknown, rawLabel?: unknown) => {
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id || seen.has(id) || !MODEL_ID_PATTERN.test(id)) return;
    seen.add(id);
    const label = typeof rawLabel === "string" && rawLabel.trim() ? rawLabel.trim() : id;
    out.push({ id, label });
  };

  if (parser === "json-array") {
    try {
      const parsed = JSON.parse(text) as unknown;
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { models?: unknown[] }).models)
          ? (parsed as { models: unknown[] }).models
          : [];
      for (const item of arr) {
        if (typeof item === "string") push(item);
        else if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          push(rec.slug ?? rec.id ?? rec.model, rec.display_name ?? rec.name);
        }
      }
      if (out.length > 0) return out;
    } catch {
      // 不是 JSON 就落到 lines 解析
    }
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\t+|\s{2,}/);
    push(parts[0], parts[1]);
  }
  return out;
}
