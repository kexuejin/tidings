// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  AgentDriverRegistry,
  createBuiltinDrivers,
  createSpecDrivers,
  defaultDriverSpecPath,
  HAND_WRITTEN_DRIVERS,
  loadDriverSpecs,
  parseClaudeStreamJson,
  parseCodexJsonl,
  parseDriverSpecFile,
  parseGeminiStreamJson,
  parseJsonOrText,
  parsePlainText,
  SpecDriver,
} from "../src/index.ts";
import type { DriverSpec } from "../src/index.ts";

function specById(id: string): DriverSpec {
  const spec = loadDriverSpecs().drivers.find((d) => d.id === id);
  assert.ok(spec, `specs/drivers.json 缺少 ${id}`);
  return spec;
}

function build(id: string, input: { prompt?: string; model?: string | null; session?: string | null; profile?: "default" | "workspace-write" | "read-only" | "full-auto" }) {
  return new SpecDriver(specById(id)).buildCommand({
    cliPath: `/fake/${id}`,
    prompt: input.prompt ?? "hi",
    cwd: "/tmp",
    model: input.model ?? null,
    cliSessionId: input.session ?? null,
    permissionProfile: input.profile ?? "default",
    env: {},
  });
}

test("spec 文件自身合法：id 唯一、parser 在取值域、plain 模板都带 ${prompt}", () => {
  const file = loadDriverSpecs();
  assert.equal(file.schemaVersion, 1);
  assert.ok(file.drivers.length >= 7, "至少要覆盖 codebuddy/zcode/copilot/cursor/qwen/kimi/iflow");
  const ids = new Set<string>();
  for (const d of file.drivers) {
    assert.ok(!ids.has(d.id), `id 重复：${d.id}`);
    ids.add(d.id);
    assert.ok(d.argv.plain.includes("${prompt}"), `${d.id} 的 plain 模板没有 ${"${prompt}"}`);
    assert.ok(d.verified, `${d.id} 必须写 verified 来源，否则等于偷偷声明「已验证」`);
  }
});

test("spec 里不许出现没人读的键：未知键会被解析器静默忽略，等于声明了却没接线", () => {
  // 每加一家厂商都要手打一条 JSON，拼错键（modelFalg / verifiedBy）不会有任何报错，
  // 表现为「声明了却照默认跑」—— 本仓最忌讳的假绿。这里拿原始 JSON 逐层对键集。
  const raw = JSON.parse(readFileSync(defaultDriverSpecPath(), "utf8")) as {
    drivers: Record<string, unknown>[];
  };
  const DRIVER_KEYS = new Set([
    "id",
    "displayName",
    "vendor",
    "bin",
    "envVar",
    "extraHomeRelativeDirs",
    "extraAbsoluteCandidates",
    "envKeys",
    "parser",
    "supportsResume",
    "supportsAcp",
    "supportsLogout",
    "modelFlag",
    "models",
    "modelsProbe",
    "argv",
    "schemaFlag",
    "schemaFileFlag",
    "acp",
    "auth",
    "verified",
    "note",
  ]);
  const ARGV_KEYS = new Set(["plain", "readOnly", "sandbox", "fullAuto", "resumePlain", "resumeSandbox"]);
  const AUTH_KEYS = new Set(["kind", "argv", "signals", "files", "detail"]);
  const SIGNAL_KEYS = new Set(["verdict", "regex", "ignoreCase"]);
  const ACP_KEYS = new Set(["args", "sandboxArgs"]);
  const PROBE_KEYS = new Set(["argv", "parser", "fallback"]);
  const MODEL_KEYS = new Set(["id", "label", "provider", "favorite"]);

  const assertKeys = (value: unknown, allowed: Set<string>, where: string) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const unknown = Object.keys(value as Record<string, unknown>).filter((k) => !allowed.has(k));
    assert.deepEqual(unknown, [], `${where} 有解析器不认识的键：${unknown.join(", ")}`);
  };

  for (const driver of raw.drivers) {
    const id = String(driver.id);
    assertKeys(driver, DRIVER_KEYS, `drivers[${id}]`);
    assertKeys(driver.argv, ARGV_KEYS, `drivers[${id}].argv`);
    assertKeys(driver.acp, ACP_KEYS, `drivers[${id}].acp`);
    assertKeys(driver.auth, AUTH_KEYS, `drivers[${id}].auth`);
    assertKeys(driver.modelsProbe, PROBE_KEYS, `drivers[${id}].modelsProbe`);
    if (Array.isArray(driver.models)) {
      driver.models.forEach((m, i) => assertKeys(m, MODEL_KEYS, `drivers[${id}].models[${i}]`));
    }
    const signals = (driver.auth as { signals?: unknown } | undefined)?.signals;
    if (Array.isArray(signals)) {
      signals.forEach((s, i) => assertKeys(s, SIGNAL_KEYS, `drivers[${id}].auth.signals[${i}]`));
    }
  }
  // 结构化输出能力由 schemaFlag / schemaFileFlag 推导，JSON 里写 supportsNativeSchema 会被忽略。
  assert.ok(!DRIVER_KEYS.has("supportsNativeSchema"), "supportsNativeSchema 不是可声明项，能力由 schema 标志推导");
});

test("坏 spec 逐条报红，不静默放行", () => {
  const base = {
    id: "demo",
    displayName: "Demo",
    vendor: "demo",
    bin: "demo",
    parser: "plain-text",
    argv: { plain: ["-p", "${prompt}"] },
  };
  assert.throws(() => parseDriverSpecFile({ schemaVersion: 2, drivers: [base] }), /schemaVersion/);
  assert.throws(() => parseDriverSpecFile({ schemaVersion: 1, drivers: [{ ...base, id: "Demo!" }] }), /不符合/);
  assert.throws(() => parseDriverSpecFile({ schemaVersion: 1, drivers: [{ ...base, parser: "nope" }] }), /取值域/);
  assert.throws(
    () => parseDriverSpecFile({ schemaVersion: 1, drivers: [{ ...base, argv: { plain: ["-p"] } }] }),
    /\$\{prompt\}/,
  );
  assert.throws(
    () => parseDriverSpecFile({ schemaVersion: 1, drivers: [base, { ...base }] }),
    /重复/,
  );
});

test("codebuddy：argv 与宿主真源逐字一致，模型按 modelFlag 展开", () => {
  assert.deepEqual(build("codebuddy", {}).args, [
    "-p",
    "hi",
    "--output-format",
    "stream-json",
    "--verbose",
  ]);
  assert.deepEqual(build("codebuddy", { model: "gpt-5.3-codex" }).args, [
    "-p",
    "hi",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    "gpt-5.3-codex",
  ]);
  assert.deepEqual(build("codebuddy", { profile: "workspace-write" }).args, [
    "-p",
    "hi",
    "--output-format",
    "stream-json",
    "--verbose",
    "-y",
  ]);
  assert.deepEqual(build("codebuddy", { session: "s-1" }).args, [
    "--resume",
    "s-1",
    "-p",
    "hi",
    "--output-format",
    "stream-json",
    "--verbose",
  ]);
});

test("zcode：模板刻意不含 ${model}，传了 model 也不硬塞", () => {
  const args = build("zcode", { model: "glm-5" }).args;
  assert.deepEqual(args, ["-p", "hi", "--mode", "yolo", "--json", "--no-color"]);
  assert.ok(!args.includes("glm-5"));
});

test("copilot：--resume=<id> 这种嵌在字符串里的占位符也能展开", () => {
  assert.deepEqual(build("copilot", { session: "abc-123", model: "gpt-5.3-codex" }).args, [
    "--resume=abc-123",
    "-p",
    "hi",
    "--output-format",
    "json",
    "-s",
    "--model",
    "gpt-5.3-codex",
  ]);
  assert.deepEqual(build("copilot", { profile: "full-auto" }).args, [
    "-p",
    "hi",
    "--output-format",
    "json",
    "-s",
    "--allow-all",
  ]);
});

test("parser 族：三族 JSON 与两种兜底各自认得出，认不出时退化成原文而不是丢行", () => {
  assert.deepEqual(parseClaudeStreamJson('{"type":"result","session_id":"c1","result":"ok"}'), [
    { type: "session", sessionId: "c1" },
    { type: "text", text: "ok", final: true },
  ]);
  assert.deepEqual(parseGeminiStreamJson('{"type":"message","role":"assistant","content":"yo"}'), [
    { type: "text", text: "yo" },
  ]);
  assert.deepEqual(parseCodexJsonl('{"type":"thread.started","thread_id":"t1"}'), [
    { type: "session", sessionId: "t1" },
  ]);
  assert.deepEqual(parseJsonOrText('{"type":"message","role":"assistant","content":"hi"}'), [
    { type: "text", text: "hi" },
  ]);
  // 认不出结构时退化成原文（不带 final：终态由客户端在进程退出时统一收敛）
  assert.deepEqual(parseJsonOrText('{"foo":"bar"}'), [{ type: "text", text: '{"foo":"bar"}' }]);
  assert.deepEqual(parseJsonOrText("plain line"), [{ type: "text", text: "plain line" }]);
  assert.deepEqual(parsePlainText("  "), []);
});

test("声明 acp.args 的 spec 自动获得 ACP 能力；未声明则明确报错而不是静默退回 CLI", () => {
  const spec: DriverSpec = {
    id: "acp-demo",
    displayName: "ACP Demo",
    vendor: "demo",
    bin: "demo",
    parser: "json-or-text",
    supportsAcp: true,
    argv: { plain: ["-p", "${prompt}"] },
    acp: { args: ["agent", "stdio"] },
  };
  const driver = new SpecDriver(spec);
  assert.equal(driver.supportsAcp, true);
  assert.deepEqual(driver.buildAcpCommand({ cliPath: "/x/demo", cwd: "/tmp", permissionProfile: "default", env: {} }).args, [
    "agent",
    "stdio",
  ]);

  const noAcp = new SpecDriver({ ...spec, acp: undefined, supportsAcp: false });
  assert.equal(noAcp.supportsAcp, false);
  assert.throws(() => noAcp.buildAcpCommand({ cliPath: "/x/demo", cwd: "/tmp", permissionProfile: "default", env: {} }), /acp/);
});

test("注册表把 6 个手写驱动和 spec 里的新厂商都装进来，且不重复", () => {
  const drivers = createBuiltinDrivers();
  const ids = drivers.map((d) => d.id.toLowerCase());
  assert.equal(new Set(ids).size, ids.length, `驱动 id 有重复：${ids.join(",")}`);
  for (const id of ["dsh", "claude", "codex", "opencode", "agy", "gemini"]) {
    assert.ok(ids.includes(id), `缺手写驱动 ${id}`);
  }
  for (const id of ["codebuddy", "zcode", "copilot", "cursor", "qwen", "kimi", "iflow"]) {
    assert.ok(ids.includes(id), `缺 spec 驱动 ${id}`);
  }
  const registry = new AgentDriverRegistry();
  assert.equal(registry.list().length, drivers.length);
  assert.ok(registry.get("CodeBuddy"), "驱动查找应大小写不敏感");
});

test("与宿主真源对拍：同名驱动的 bin / envVar / argv.plain / modelFlag 不许漂移", (t) => {
  const hostSpecPath = fileURLToPath(new URL("../../../agent-contract/driver-specs.json", import.meta.url));
  if (!existsSync(hostSpecPath)) {
    t.skip("不在仓库检出内，跳过与 agent-contract/driver-specs.json 的对拍");
    return;
  }
  const host = JSON.parse(readFileSync(hostSpecPath, "utf8")) as {
    drivers: { key: string; modelFlag?: string | null; discovery?: { bin?: string; envVar?: string }; argv?: { plain?: string[] } }[];
  };
  const hostByKey = new Map(host.drivers.map((d) => [d.key, d]));
  const checked: string[] = [];
  for (const spec of loadDriverSpecs().drivers) {
    const h = hostByKey.get(spec.id);
    if (!h) continue;
    checked.push(spec.id);
    assert.equal(spec.bin, h.discovery?.bin, `${spec.id} 的 bin 与宿主真源不一致`);
    assert.equal(spec.envVar, h.discovery?.envVar, `${spec.id} 的 envVar 与宿主真源不一致`);
    assert.deepEqual(spec.argv.plain, h.argv?.plain, `${spec.id} 的 argv.plain 与宿主真源不一致`);
    assert.equal(spec.modelFlag ?? null, h.modelFlag ?? null, `${spec.id} 的 modelFlag 与宿主真源不一致`);
  }
  assert.ok(checked.includes("codebuddy") && checked.includes("zcode"), "codebuddy/zcode 必须参与对拍");
});

test("手写驱动白名单是显式债务：增删都要改这里，且每条都写了理由", () => {
  const expected = ["agy", "claude", "codex", "dsh", "gemini", "opencode"];
  assert.deepEqual(Object.keys(HAND_WRITTEN_DRIVERS).sort(), expected);
  for (const [id, reason] of Object.entries(HAND_WRITTEN_DRIVERS)) {
    assert.ok(reason.trim().length >= 8, `${id} 的登记理由太短，等于没写`);
  }
});

test("驱动来源必须二选一：手写登记与 spec 声明不许重叠，也不许两头都没有", () => {
  const specIds = loadDriverSpecs().drivers.map((d) => d.id);
  const handIds = Object.keys(HAND_WRITTEN_DRIVERS);
  const overlap = specIds.filter((id) => handIds.includes(id));
  assert.deepEqual(overlap, [], `这些驱动同时有手写类和 spec 条目：${overlap.join(", ")}`);

  const registry = new AgentDriverRegistry();
  const registered = registry.list().map((d) => String(d.id).toLowerCase()).sort();
  assert.deepEqual(registered, [...handIds, ...specIds].sort());

  // 同名 = 配置错误，必须抛错而不是静默跳过（否则 spec 改了却没生效，界面照旧）。
  const duplicate: DriverSpec = {
    id: "claude",
    displayName: "Claude (dup)",
    vendor: "anthropic",
    bin: "claude",
    parser: "claude-stream-json",
    argv: { plain: ["-p", "${prompt}"] },
  };
  assert.throws(() => createBuiltinDrivers([duplicate]), /同时出现在手写驱动/);
});

test("宿主声明的每一家 CLI 都必须在 SDK 注册表里（codebuddy/zcode 漏装就是这条没守）", (t) => {
  const hostSpecPath = fileURLToPath(new URL("../../../agent-contract/driver-specs.json", import.meta.url));
  if (!existsSync(hostSpecPath)) {
    t.skip("不在仓库检出内，跳过宿主 → SDK 的覆盖检查");
    return;
  }
  const host = JSON.parse(readFileSync(hostSpecPath, "utf8")) as { drivers: { key: string }[] };
  const registry = new AgentDriverRegistry();
  const missing = host.drivers.map((d) => d.key).filter((key) => !registry.get(key));
  assert.deepEqual(missing, [], `宿主有声明但 SDK 没有驱动：${missing.join(", ")}`);
  // 反向不要求：SDK 可以先支持宿主还没有的厂商（copilot/cursor/qwen/kimi/iflow），
  // 但每一条都必须在 spec 里写 verified 来源，由前面的清单守卫钉住。
});
