// SPDX-License-Identifier: GPL-3.0-only

import type { AgentCliDriver, DriverId } from "../types.ts";
import { loadDriverSpecs } from "../spec.ts";
import type { DriverSpec } from "../spec.ts";
import { SpecDriver } from "../spec-driver.ts";
import { AgyDriver } from "./agy.ts";
import { ClaudeDriver } from "./claude.ts";
import { CodexDriver } from "./codex.ts";
import { DshDriver } from "./dsh.ts";
import { GeminiDriver } from "./gemini.ts";
import { OpenCodeDriver } from "./opencode.ts";

export { AgyDriver } from "./agy.ts";
export { ClaudeDriver } from "./claude.ts";
export { CodexDriver } from "./codex.ts";
export { DshDriver, parseDshModelSpec, resolveDshApiKey, writeDshModelPatchFile } from "./dsh.ts";
export { GeminiDriver } from "./gemini.ts";
export { OpenCodeDriver } from "./opencode.ts";

/**
 * 手写驱动白名单 —— 每一条都必须写清「为什么声明表达不了」。
 *
 * 这张表是**债务登记**，不是扩展入口：加新厂商一律写 `specs/drivers.json`。
 * `spec-driver.test.ts` 钉住两件事：① 表里的 id 不许悄悄增删；② 宿主
 * `agent-contract/driver-specs.json` 里的每一家都必须在注册表里
 * （codebuddy/zcode 曾经就是这样漏掉的 —— 宿主有声明、插件里选不到）。
 */
export const HAND_WRITTEN_DRIVERS: Readonly<Record<string, string>> = {
  dsh: "模型选择靠生成 patch 文件（--patch）而不是命令行开关，声明表达不了临时文件生成与清理",
  claude: "结构化输出走 --json-schema 内联 JSON，resume 与 schema 的插入位置影响行为",
  codex: "resume 是子命令（exec resume <id>）而非开关，结构化输出要写临时 schema 文件并回收",
  opencode: "认证态判定是 `auth list` 的 stored / 空输出二态，模型目录优先走 ACP 探针",
  agy: "ACP 启动参数随权限档位变化（非 read-only 才加 --dangerously-skip-permissions），静态 acp.args 会变成默认全放行",
  gemini: "登录态还要看 ~/.gemini/oauth_creds.json 这类文件线索，spec 的 env-hint 覆盖不到",
};

function handWrittenDrivers(): AgentCliDriver[] {
  return [
    new DshDriver(),
    new ClaudeDriver(),
    new CodexDriver(),
    new OpenCodeDriver(),
    new AgyDriver(),
    new GeminiDriver(),
  ];
}

/** spec 驱动的厂商：加一家 CLI = 加一条 `specs/drivers.json`，这里不用动。 */
export function createSpecDrivers(specs: DriverSpec[] = loadDriverSpecs().drivers): AgentCliDriver[] {
  return specs.map((spec) => new SpecDriver(spec));
}

/**
 * 手写驱动 + spec 驱动。同名视为配置错误并**抛错**：
 * 静默跳过会让 spec 里新加的条目看起来生效、实际没被装上 —— 正是本仓最忌讳的假绿。
 */
export function createBuiltinDrivers(specs: DriverSpec[] = loadDriverSpecs().drivers): AgentCliDriver[] {
  const drivers = handWrittenDrivers();
  const taken = new Set(drivers.map((d) => String(d.id).toLowerCase()));
  for (const driver of createSpecDrivers(specs)) {
    const key = String(driver.id).toLowerCase();
    if (taken.has(key)) {
      throw new Error(
        `驱动 "${key}" 同时出现在手写驱动与 specs/drivers.json 里：` +
          `要么删掉 spec 条目（手写行为更细），要么把手写类退役后再声明。`,
      );
    }
    taken.add(key);
    drivers.push(driver);
  }
  return drivers;
}

/**
 * Extensible driver registry. Built-ins = hand-written drivers listed in
 * [HAND_WRITTEN_DRIVERS] plus every entry in `specs/drivers.json`
 * (codebuddy, zcode, copilot, cursor, qwen, kimi, iflow …).
 * External projects can still `register()` their own adapters.
 */
export class AgentDriverRegistry {
  private readonly drivers = new Map<string, AgentCliDriver>();

  constructor(initial: AgentCliDriver[] = createBuiltinDrivers()) {
    for (const d of initial) {
      this.register(d);
    }
  }

  register(driver: AgentCliDriver): this {
    this.drivers.set(driver.id.toLowerCase(), driver);
    return this;
  }

  get(driverId: DriverId): AgentCliDriver | undefined {
    return this.drivers.get(driverId.trim().toLowerCase());
  }

  list(): AgentCliDriver[] {
    return [...this.drivers.values()];
  }
}
