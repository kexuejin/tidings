// SPDX-License-Identifier: GPL-3.0-only

import type { AgentCliDriver, DriverId } from "../types.ts";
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

export function createBuiltinDrivers(): AgentCliDriver[] {
  return [
    new DshDriver(),
    new ClaudeDriver(),
    new CodexDriver(),
    new OpenCodeDriver(),
    new AgyDriver(),
    new GeminiDriver(),
  ];
}

/**
 * Extensible driver registry. External projects can register custom CLI adapters
 * alongside the 6 built-in drivers (`dsh`, `claude`, `codex`, `opencode`, `agy`, `gemini`).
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
