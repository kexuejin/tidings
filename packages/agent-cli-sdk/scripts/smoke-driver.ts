// SPDX-License-Identifier: GPL-3.0-only

/**
 * 单驱动冒烟：把某家 CLI 真跑一轮，打印 SDK 解析出来的事件。
 *
 *   node packages/agent-cli-sdk/scripts/smoke-driver.ts <driverId> "<prompt>" [cwd]
 *
 * 用途：`specs/drivers.json` 里 verified 为 `unverified-argv` / `docs:*` 的条目，
 * 必须先用这个脚本跑出真实回执，才能把 verified 改成对应的证据。
 * 没有真跑就标成已验证 = 假绿，本仓明令禁止。
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { AgentDriverRegistry } from "../src/index.ts";

const [driverId, prompt, cwd] = process.argv.slice(2);
if (!driverId || !prompt) {
  console.error('用法: node scripts/smoke-driver.ts <driverId> "<prompt>" [cwd]');
  process.exit(2);
}

const registry = new AgentDriverRegistry();
const driver = registry.get(driverId);
if (!driver) {
  console.error(`没有这个驱动：${driverId}。可用：${registry.list().map((d) => d.id).join(", ")}`);
  process.exit(2);
}

const availability = await driver.detect(process.env);
console.log(
  JSON.stringify(
    {
      driver: driver.id,
      displayName: availability.displayName,
      installed: availability.installed,
      cliPath: availability.cliPath,
      authStatus: availability.authStatus,
      authDetail: availability.authDetail,
      supportsResume: availability.supportsResume,
      supportsAcp: availability.supportsAcp,
      models: availability.models.map((m) => m.id),
    },
    null,
    2,
  ),
);
if (!availability.installed || !availability.cliPath) process.exit(3);

const built = driver.buildCommand({
  cliPath: availability.cliPath,
  prompt,
  cwd: cwd ?? process.cwd(),
  permissionProfile: "default",
  env: process.env,
});

console.log(`\n$ ${built.command} ${built.args.map((a) => (a.includes(" ") ? JSON.stringify(a) : a)).join(" ")}\n`);

const child = spawn(built.command, built.args, {
  cwd: cwd ?? process.cwd(),
  env: { ...process.env, ...(built.envOverrides ?? {}) },
  stdio: ["ignore", "pipe", "pipe"],
});

let events = 0;
createInterface({ input: child.stdout }).on("line", (line) => {
  for (const event of driver.parseLine(line)) {
    events += 1;
    console.log(JSON.stringify(event));
  }
});
child.stderr.on("data", (chunk) => process.stderr.write(chunk));

child.on("close", (code) => {
  console.log(`\nexit=${code} events=${events}`);
  if (events === 0) {
    console.log("警告：一行事件都没解析出来 —— 这家 CLI 的输出格式与声明的 parser 不符，先修 spec 再标已验证。");
  }
  process.exit(code ?? 1);
});
