// SPDX-License-Identifier: GPL-3.0-only

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { buildSearchPathDirs, runProbeCommand } from "./discovery.ts";
import type {
  AgentCliDriver,
  AuthLoginSession,
  AuthMethodDescriptor,
  DriverId,
  LogoutResult,
  StartLoginOptions,
} from "./types.ts";

const MAX_OUTPUT_LINES = 30;
const LOGIN_TIMEOUT_MS = 5 * 60_000;

export function stripAnsi(input: string): string {
  // Strip CSI & OSC ANSI escape sequences cleanly
  return input
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

/**
 * Extracts OAuth / device-code verification URL and one-time user code from CLI login output.
 * Tested against real `codex login --device-auth` (e.g. `https://auth.openai.com/codex/device` + `5HY8-HAD6S`)
 * and `claude auth login` browser OAuth flows.
 */
export function extractAuthHints(rawText: string): {
  verificationUrl: string | null;
  userCode: string | null;
} {
  const clean = stripAnsi(rawText);
  let verificationUrl: string | null = null;
  let userCode: string | null = null;

  const urlMatches = clean.match(/https?:\/\/[^\s"'<>)\]]+/gi);
  if (urlMatches?.length) {
    // Prefer auth/login/device URLs if multiple URLs appear
    const preferred =
      urlMatches.find((u) => /auth|login|device|oauth|authorize|console|anthropic|openai/i.test(u)) ??
      urlMatches[0];
    verificationUrl = preferred.replace(/[.,;:]+$/, "");
  }

  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^https?:\/\//i.test(line)) continue;
    // Standalone device code line (e.g. "5HY8-HAD6S" or "ABCD-EFGH")
    if (/^[A-Z0-9]{3,6}-[A-Z0-9]{3,6}$/.test(line)) {
      userCode = line;
      break;
    }
    const inline = line.match(/(?:code|otp|pin)[^A-Z0-9]{1,12}([A-Z0-9]{3,6}-[A-Z0-9]{3,6})\b/i);
    if (inline?.[1]) {
      userCode = inline[1].toUpperCase();
      break;
    }
  }

  return { verificationUrl, userCode };
}

/**
 * Atomically writes or updates `DEEPSEEK_API_KEY` inside `~/.dsh/.credentials.yaml` with `0600` mode,
 * preserving all other provider keys and YAML sections.
 */
export function writeDshCredentialKey(
  apiKey: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const cleanKey = apiKey.trim();
  if (!cleanKey || /[\r\n]/.test(cleanKey)) {
    throw new Error("Invalid DEEPSEEK_API_KEY value");
  }
  const home = env.HOME?.trim() || homedir();
  const credFile = join(home, ".dsh", ".credentials.yaml");
  mkdirSync(dirname(credFile), { recursive: true });

  const quoted = JSON.stringify(cleanKey);
  let nextContent: string;
  if (existsSync(credFile)) {
    const existing = readFileSync(credFile, "utf8");
    if (/^\s*DEEPSEEK_API_KEY\s*:/m.test(existing)) {
      nextContent = existing.replace(/^(\s*)DEEPSEEK_API_KEY\s*:.*$/m, `$1DEEPSEEK_API_KEY: ${quoted}`);
    } else if (/^refs\s*:/m.test(existing)) {
      nextContent = existing.replace(/^(refs\s*:\s*\r?\n?)/m, `$1  DEEPSEEK_API_KEY: ${quoted}\n`);
    } else {
      const sep = existing.endsWith("\n") || !existing ? "" : "\n";
      nextContent = `${existing}${sep}refs:\n  DEEPSEEK_API_KEY: ${quoted}\n`;
    }
  } else {
    nextContent = `version: 1\nrefs:\n  DEEPSEEK_API_KEY: ${quoted}\n`;
  }

  const tmp = `${credFile}.tmp.${process.pid}`;
  writeFileSync(tmp, nextContent, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // non-POSIX fallback
  }
  renameSync(tmp, credFile);
  try {
    chmodSync(credFile, 0o600);
  } catch {
    // non-POSIX fallback
  }
  return credFile;
}

export function getBuiltinAuthMethods(driverId: DriverId): {
  authMethods: AuthMethodDescriptor[];
  supportsLogout: boolean;
} {
  switch (driverId.trim().toLowerCase()) {
    case "codex":
      return {
        supportsLogout: true,
        authMethods: [
          {
            id: "device-auth",
            kind: "device_code",
            label: "设备码登录（ChatGPT，推荐）",
            description: "生成一次性设备码与授权链接，在任意浏览器打开输入即可完成登录（本机与远程均适用）。",
            commandHint: "codex login --device-auth",
          },
          {
            id: "browser-oauth",
            kind: "browser_oauth",
            label: "本机浏览器 OAuth",
            description: "直接拉起本机浏览器回调登录 ChatGPT 账号。",
            commandHint: "codex login",
          },
          {
            id: "api-key",
            kind: "api_key",
            label: "OpenAI API Key",
            description: "通过 stdin 交给 `codex login --with-api-key` 写入官方凭证，不记录明文日志。",
            envVarName: "OPENAI_API_KEY",
            commandHint: "codex login --with-api-key",
          },
        ],
      };
    case "claude":
      return {
        supportsLogout: true,
        authMethods: [
          {
            id: "browser-oauth",
            kind: "browser_oauth",
            label: "Claude 订阅账号登录（推荐）",
            description: "拉起官方浏览器 OAuth 登录 Claude Pro / Max / Team 账号。",
            commandHint: "claude auth login --claudeai",
          },
          {
            id: "console-oauth",
            kind: "browser_oauth",
            label: "Anthropic Console 登录",
            description: "使用 Anthropic Console（API 按量计费）账号浏览器授权登录。",
            commandHint: "claude auth login --console",
          },
          {
            id: "api-key",
            kind: "api_key",
            label: "ANTHROPIC_API_KEY",
            description: "将 API Key 保存到本驱动 0600 环境变量覆盖中（支持与 ANTHROPIC_BASE_URL 搭配）。",
            envVarName: "ANTHROPIC_API_KEY",
          },
        ],
      };
    case "dsh":
      return {
        supportsLogout: false,
        authMethods: [
          {
            id: "api-key",
            kind: "api_key",
            label: "写入 DEEPSEEK_API_KEY",
            description: "安全写入 ~/.dsh/.credentials.yaml（0600 权限），保留其他已配置提供商。",
            envVarName: "DEEPSEEK_API_KEY",
          },
          {
            id: "terminal-guide",
            kind: "terminal_guide",
            label: "DSH 多提供商管理（dsh web）",
            description: "如需配置 OpenCode Go 等多提供商密钥，可运行 `dsh web` 或编辑 ~/.dsh/.credentials.yaml。",
            commandHint: "dsh web",
          },
        ],
      };
    case "opencode":
      return {
        supportsLogout: false,
        authMethods: [
          {
            id: "terminal-guide",
            kind: "terminal_guide",
            label: "OpenCode 终端授权",
            description: "在终端运行 `opencode auth login` 选择提供商并完成授权，完成后点击「重新探测」。",
            commandHint: "opencode auth login",
          },
          {
            id: "api-key",
            kind: "api_key",
            label: "OPENCODE_API_KEY",
            description: "将 API Key 保存到本驱动 0600 环境变量覆盖中。",
            envVarName: "OPENCODE_API_KEY",
          },
        ],
      };
    case "agy":
      return {
        supportsLogout: false,
        authMethods: [
          {
            id: "local-session",
            kind: "terminal_guide",
            label: "复用本机 Antigravity 登录态",
            description: "Antigravity CLI 直接复用本机 Antigravity 客户端 / 终端会话登录状态；若显示未登录，请先在客户端或终端运行 `agy` 登录，再点「重新探测」。",
            commandHint: "agy",
          },
        ],
      };
    case "gemini":
      return {
        supportsLogout: false,
        authMethods: [
          {
            id: "api-key",
            kind: "api_key",
            label: "GEMINI_API_KEY",
            description: "将 API Key 保存到本驱动 0600 环境变量覆盖中（无需交互式 OAuth）。",
            envVarName: "GEMINI_API_KEY",
          },
          {
            id: "terminal-guide",
            kind: "terminal_guide",
            label: "Google OAuth 终端登录",
            description: "在终端运行一次 `gemini` 完成 Google 账号登录（落盘 ~/.gemini/oauth_creds.json），再点「重新探测」。",
            commandHint: "gemini",
          },
        ],
      };
    case "codebuddy":
      return {
        supportsLogout: false,
        authMethods: [
          {
            id: "api-key",
            kind: "api_key",
            label: "CODEBUDDY_API_KEY",
            description: "将 API Key 保存到本驱动 0600 环境变量覆盖中（可与 CODEBUDDY_BASE_URL 搭配）。",
            envVarName: "CODEBUDDY_API_KEY",
          },
          {
            id: "terminal-guide",
            kind: "terminal_guide",
            label: "终端登录 CodeBuddy",
            description: "在终端运行 `codebuddy` 完成一次账号登录，完成后点击「重新探测」。",
            commandHint: "codebuddy",
          },
        ],
      };
    case "zcode":
      return {
        supportsLogout: false,
        authMethods: [
          {
            id: "api-key",
            kind: "api_key",
            label: "ZCODE_API_KEY",
            description: "将智谱 API Key 保存到本驱动 0600 环境变量覆盖中。",
            envVarName: "ZCODE_API_KEY",
          },
          {
            id: "terminal-guide",
            kind: "terminal_guide",
            label: "终端登录 ZCode",
            description: "在终端运行 `zcode` 并完成登录；ZCode 不支持按次选模型，模型在它自己的设置里选。",
            commandHint: "zcode",
          },
        ],
      };
    case "copilot":
      return {
        supportsLogout: false,
        authMethods: [
          {
            id: "api-key",
            kind: "api_key",
            label: "COPILOT_GITHUB_TOKEN",
            description: "官方优先级 COPILOT_GITHUB_TOKEN > GH_TOKEN > GITHUB_TOKEN；写入本驱动 0600 覆盖。",
            envVarName: "COPILOT_GITHUB_TOKEN",
          },
          {
            id: "terminal-guide",
            kind: "terminal_guide",
            label: "终端登录 Copilot CLI",
            description: "在终端运行 `copilot` 后使用 /login 完成 GitHub 授权，完成后点击「重新探测」。",
            commandHint: "copilot",
          },
        ],
      };
    case "cursor":
      return {
        supportsLogout: false,
        authMethods: [
          {
            id: "api-key",
            kind: "api_key",
            label: "CURSOR_API_KEY",
            description: "将 Cursor API Key 保存到本驱动 0600 环境变量覆盖中。",
            envVarName: "CURSOR_API_KEY",
          },
          {
            id: "terminal-guide",
            kind: "terminal_guide",
            label: "cursor-agent login",
            description: "在终端运行 `cursor-agent login` 完成浏览器登录；无桌面环境时设 NO_OPEN_BROWSER=1 打印链接。",
            commandHint: "cursor-agent login",
          },
        ],
      };
    case "qwen":
      return {
        supportsLogout: false,
        authMethods: [
          {
            id: "api-key",
            kind: "api_key",
            label: "OPENAI_API_KEY",
            description: "Qwen Code 走 OpenAI 兼容协议，可写入 OPENAI_API_KEY 与 OPENAI_BASE_URL。",
            envVarName: "OPENAI_API_KEY",
          },
          {
            id: "terminal-guide",
            kind: "terminal_guide",
            label: "终端 /auth 登录",
            description: "在终端运行 `qwen` 后用 /auth 选择 Qwen 账号或配置 provider，完成后点击「重新探测」。",
            commandHint: "qwen",
          },
        ],
      };
    case "kimi":
      return {
        supportsLogout: false,
        authMethods: [
          {
            id: "api-key",
            kind: "api_key",
            label: "MOONSHOT_API_KEY",
            description: "将 Moonshot API Key 保存到本驱动 0600 环境变量覆盖中。",
            envVarName: "MOONSHOT_API_KEY",
          },
          {
            id: "terminal-guide",
            kind: "terminal_guide",
            label: "终端登录 Kimi",
            description: "在终端运行 `kimi` 完成一次登录，完成后点击「重新探测」。",
            commandHint: "kimi",
          },
        ],
      };
    case "iflow":
      return {
        supportsLogout: false,
        authMethods: [
          {
            id: "terminal-guide",
            kind: "terminal_guide",
            label: "Login with iFlow",
            description: "iFlow CLI 首次运行走交互式登录（Login with iFlow），在终端跑一次 `iflow` 完成即可。",
            commandHint: "iflow",
          },
          {
            id: "api-key",
            kind: "api_key",
            label: "IFLOW_API_KEY",
            description: "将 iFlow API Key 保存到本驱动 0600 环境变量覆盖中。",
            envVarName: "IFLOW_API_KEY",
          },
        ],
      };
    default:
      return {
        supportsLogout: false,
        authMethods: [],
      };
  }
}

function terminateLoginGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // already exited
    }
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    }
  }, 1_500);
  timer.unref();
}

export class AuthSessionManager {
  private readonly sessions = new Map<
    string,
    {
      snapshot: AuthLoginSession;
      child: ChildProcess | null;
      timer: NodeJS.Timeout | null;
    }
  >();

  get(loginId: string): AuthLoginSession | null {
    const rec = this.sessions.get(loginId);
    if (!rec) return null;
    return {
      ...rec.snapshot,
      outputLines: [...rec.snapshot.outputLines],
    };
  }

  cancel(loginId: string): boolean {
    const rec = this.sessions.get(loginId);
    if (!rec || rec.snapshot.status !== "running") return false;
    rec.snapshot.status = "cancelled";
    rec.snapshot.finishedAt = Date.now();
    if (rec.timer) clearTimeout(rec.timer);
    if (rec.child) terminateLoginGroup(rec.child);
    return true;
  }

  cancelAll(): void {
    for (const id of this.sessions.keys()) {
      this.cancel(id);
    }
  }

  startLogin(params: {
    driver: AgentCliDriver;
    cliPath: string | null;
    options: StartLoginOptions;
    env: Record<string, string | undefined>;
    onPersistEnvVar?: (driverId: DriverId, envVarName: string, value: string) => void;
  }): AuthLoginSession {
    const { driver, cliPath, options, env } = params;
    const builtin = getBuiltinAuthMethods(driver.id);
    const methods = driver.authMethods?.length ? driver.authMethods : builtin.authMethods;
    const method =
      (options.methodId ? methods.find((m) => m.id === options.methodId) : methods[0]) ??
      methods[0];

    if (!method) {
      throw new Error(`Driver "${driver.id}" does not declare any login methods`);
    }

    const loginId = `auth_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const now = Date.now();

    // 1. Terminal guide (no background process needed)
    if (method.kind === "terminal_guide") {
      const snap: AuthLoginSession = {
        loginId,
        driverId: driver.id,
        methodId: method.id,
        kind: method.kind,
        status: "succeeded",
        verificationUrl: null,
        userCode: null,
        outputLines: [method.description, method.commandHint ? `命令参考：${method.commandHint}` : ""].filter(Boolean),
        error: null,
        startedAt: now,
        finishedAt: now,
      };
      this.sessions.set(loginId, { snapshot: snap, child: null, timer: null });
      return this.get(loginId)!;
    }

    // 2. API Key login flows
    if (method.kind === "api_key") {
      const apiKey = options.apiKey?.trim() || "";
      if (!apiKey) {
        throw new Error("请输入有效的 API Key");
      }

      // DSH writes directly to ~/.dsh/.credentials.yaml (0600)
      if (driver.id === "dsh") {
        const credPath = writeDshCredentialKey(apiKey, env);
        const snap: AuthLoginSession = {
          loginId,
          driverId: driver.id,
          methodId: method.id,
          kind: method.kind,
          status: "succeeded",
          verificationUrl: null,
          userCode: null,
          outputLines: [`已安全写入 DEEPSEEK_API_KEY 到 ${credPath}（权限 0600）`],
          error: null,
          startedAt: now,
          finishedAt: Date.now(),
        };
        this.sessions.set(loginId, { snapshot: snap, child: null, timer: null });
        return this.get(loginId)!;
      }

      // Codex passes API key via stdin to `codex login --with-api-key`
      if (driver.id === "codex") {
        if (!cliPath) throw new Error("codex CLI not found on this machine");
        return this.spawnInteractiveLogin({
          loginId,
          driverId: driver.id,
          method,
          command: cliPath,
          args: ["login", "--with-api-key"],
          stdinData: `${apiKey}\n`,
          env,
          secretMask: apiKey,
        });
      }

      // Claude / OpenCode / Gemini: persist as driver-scoped 0600 env override
      const envVarName = method.envVarName || `${driver.id.toUpperCase()}_API_KEY`;
      params.onPersistEnvVar?.(driver.id, envVarName, apiKey);
      const snap: AuthLoginSession = {
        loginId,
        driverId: driver.id,
        methodId: method.id,
        kind: method.kind,
        status: "succeeded",
        verificationUrl: null,
        userCode: null,
        outputLines: [`已将 ${envVarName} 保存到 ${driver.displayName} 的加密隔离配置（权限 0600）`],
        error: null,
        startedAt: now,
        finishedAt: Date.now(),
      };
      this.sessions.set(loginId, { snapshot: snap, child: null, timer: null });
      return this.get(loginId)!;
    }

    // 3. Interactive CLI OAuth / Device-Code flows
    if (!cliPath) {
      throw new Error(`${driver.displayName} CLI ("${driver.id}") not found on this machine`);
    }

    let args: string[];
    if (driver.id === "codex") {
      args = method.id === "device-auth" ? ["login", "--device-auth"] : ["login"];
    } else if (driver.id === "claude") {
      args = method.id === "console-oauth" ? ["auth", "login", "--console"] : ["auth", "login", "--claudeai"];
    } else {
      throw new Error(`Interactive login not supported for driver "${driver.id}" method "${method.id}"`);
    }

    return this.spawnInteractiveLogin({
      loginId,
      driverId: driver.id,
      method,
      command: cliPath,
      args,
      env,
    });
  }

  async logout(driver: AgentCliDriver, cliPath: string | null, env: Record<string, string | undefined>): Promise<LogoutResult> {
    if (!cliPath) {
      return { ok: false, driverId: driver.id, detail: `${driver.displayName} CLI not found` };
    }
    let args: string[] | null = null;
    if (driver.id === "codex") args = ["logout"];
    else if (driver.id === "claude") args = ["auth", "logout"];
    if (!args) {
      return { ok: false, driverId: driver.id, detail: `${driver.displayName} does not support CLI logout` };
    }
    const res = await runProbeCommand(cliPath, args, { timeoutMs: 10_000, env });
    const detail = `${res.stdout}\n${res.stderr}`.trim() || (res.exitCode === 0 ? "Signed out" : `exit=${res.exitCode}`);
    return { ok: res.exitCode === 0, driverId: driver.id, detail: stripAnsi(detail).slice(0, 240) };
  }

  private spawnInteractiveLogin(params: {
    loginId: string;
    driverId: DriverId;
    method: AuthMethodDescriptor;
    command: string;
    args: string[];
    stdinData?: string;
    env: Record<string, string | undefined>;
    secretMask?: string;
  }): AuthLoginSession {
    const searchDirs = buildSearchPathDirs(params.env, [".opencode/bin"]);
    const childEnv: NodeJS.ProcessEnv = {
      ...params.env,
      PATH: searchDirs.join(delimiter),
      NO_COLOR: "1",
    };

    const snapshot: AuthLoginSession = {
      loginId: params.loginId,
      driverId: params.driverId,
      methodId: params.method.id,
      kind: params.method.kind,
      status: "running",
      verificationUrl: null,
      userCode: null,
      outputLines: [],
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
    };

    const child = spawn(params.command, params.args, {
      env: childEnv,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });

    if (params.stdinData !== undefined) {
      child.stdin?.write(params.stdinData, "utf8");
      child.stdin?.end();
    } else {
      child.stdin?.end();
    }

    let fullCleanOutput = "";
    const ingestChunk = (buf: Buffer) => {
      let chunk = stripAnsi(buf.toString("utf8"));
      if (params.secretMask && chunk.includes(params.secretMask)) {
        chunk = chunk.split(params.secretMask).join("***");
      }
      fullCleanOutput += chunk;
      const hints = extractAuthHints(fullCleanOutput);
      if (hints.verificationUrl) snapshot.verificationUrl = hints.verificationUrl;
      if (hints.userCode) snapshot.userCode = hints.userCode;

      const lines = fullCleanOutput
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter((l) => l.trim().length > 0);
      snapshot.outputLines = lines.slice(-MAX_OUTPUT_LINES);
    };

    child.stdout?.on("data", ingestChunk);
    child.stderr?.on("data", ingestChunk);

    const timer = setTimeout(() => {
      if (snapshot.status === "running") {
        snapshot.status = "failed";
        snapshot.error = "登录超时（5 分钟内未完成授权），请重试";
        snapshot.finishedAt = Date.now();
        terminateLoginGroup(child);
      }
    }, LOGIN_TIMEOUT_MS);
    timer.unref();

    const rec = { snapshot, child, timer };
    this.sessions.set(params.loginId, rec);

    child.on("error", (err) => {
      clearTimeout(timer);
      if (snapshot.status === "running") {
        snapshot.status = "failed";
        snapshot.error = err.message;
        snapshot.finishedAt = Date.now();
      }
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      rec.child = null;
      if (snapshot.status !== "running") return;
      snapshot.finishedAt = Date.now();
      if (code === 0) {
        snapshot.status = "succeeded";
      } else {
        snapshot.status = "failed";
        snapshot.error = snapshot.outputLines.at(-1) || `登录进程退出（code=${code}）`;
      }
    });

    return this.get(params.loginId)!;
  }
}
