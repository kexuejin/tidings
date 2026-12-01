// SPDX-License-Identifier: GPL-3.0-only

import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { getBuiltinAuthMethods } from "./auth.ts";
import { resolveCliBinary, runProbeCommand } from "./discovery.ts";
import { parseModelList, parserFor } from "./parsers.ts";
import type { DriverSpec } from "./spec.ts";
import type {
  AcpCommandBuildInput,
  AgentCliDriver,
  AuthMethodDescriptor,
  BuiltCommand,
  CommandBuildInput,
  DriverAvailability,
  DriverEvent,
  ModelDescriptor,
  PermissionProfile,
} from "./types.ts";

/**
 * 由 [DriverSpec] 驱动的通用 CLI 适配器：argv、发现路径、认证线索、行解析族全部来自声明。
 *
 * 这里**没有**任何厂商名字 —— 加一家 CLI 只加一条 spec，不改这个文件。
 * 厂商特有的、声明表达不了的行为（临时 schema 文件、dsh 的 patch 文件）仍由手写驱动承担。
 */
export class SpecDriver implements AgentCliDriver {
  readonly id: string;
  readonly displayName: string;
  readonly vendor: string;
  readonly supportsResume: boolean;
  readonly supportsAcp: boolean;
  readonly supportsNativeSchema: boolean;
  readonly supportsLogout: boolean;
  readonly authMethods: AuthMethodDescriptor[];

  private readonly spec: DriverSpec;
  private readonly parse: (line: string) => DriverEvent[];

  constructor(spec: DriverSpec) {
    this.spec = spec;
    this.id = spec.id;
    this.displayName = spec.displayName;
    this.vendor = spec.vendor;
    this.supportsResume = spec.supportsResume === true;
    this.supportsAcp = spec.supportsAcp === true && spec.acp !== undefined;
    // 有 schemaFlag / schemaFileFlag 才敢说「原生支持结构化输出」；
    // 否则客户端会走 prompt+parser 兜底（client.ts 的 nativeSchemaHandled 分支）。
    this.supportsNativeSchema = Boolean(spec.schemaFlag || spec.schemaFileFlag);
    const auth = getBuiltinAuthMethods(spec.id);
    this.supportsLogout = spec.supportsLogout === true || auth.supportsLogout;
    this.authMethods = auth.authMethods;
    this.parse = parserFor(spec.parser);
  }

  async detect(env: Record<string, string | undefined> = process.env): Promise<DriverAvailability> {
    const cliPath = resolveCliBinary({
      binName: this.spec.bin,
      ...(this.spec.envVar ? { envVar: this.spec.envVar } : {}),
      ...(this.spec.extraHomeRelativeDirs ? { extraHomeRelativeDirs: this.spec.extraHomeRelativeDirs } : {}),
      ...(this.spec.extraAbsoluteCandidates
        ? { extraAbsoluteCandidates: this.spec.extraAbsoluteCandidates }
        : {}),
      env,
    });

    if (!cliPath) {
      return {
        driverId: this.id,
        displayName: this.displayName,
        vendor: this.vendor,
        installed: false,
        cliPath: null,
        authStatus: "unknown",
        authDetail: `${this.spec.bin} 不在 PATH 中`,
        ...(this.authMethods.length > 0 ? { authMethods: this.authMethods } : {}),
        supportsResume: this.supportsResume,
        supportsNativeSchema: false,
        supportsAcp: this.supportsAcp,
        models: [],
      };
    }

    const { authStatus, authDetail } = await this.detectAuth(cliPath, env);
    // 未实测过 argv 的条目在 UI 上要看得见：不能因为「装上了」就显示得跟已验证一样。
    const detail =
      this.spec.verified === "unverified-argv"
        ? `${authDetail}（argv 未实测：先跑 scripts/smoke-driver.ts ${this.id} 再标 verified）`
        : authDetail;
    return {
      driverId: this.id,
      displayName: this.displayName,
      vendor: this.vendor,
      installed: true,
      cliPath,
      authStatus,
      authDetail: detail,
      ...(this.authMethods.length > 0 ? { authMethods: this.authMethods } : {}),
      ...(this.supportsLogout ? { supportsLogout: true } : {}),
      supportsResume: this.supportsResume,
      supportsNativeSchema: this.supportsNativeSchema,
      supportsAcp: this.supportsAcp,
      models: await this.listModels(cliPath, env),
    };
  }

  async listModels(
    cliPath?: string,
    env: Record<string, string | undefined> = process.env,
  ): Promise<ModelDescriptor[]> {
    const probe = this.spec.modelsProbe;
    if (probe && cliPath) {
      const res = await runProbeCommand(cliPath, probe.argv, { timeoutMs: 10_000, env });
      if (res.exitCode === 0 && res.stdout.trim()) {
        const parsed = parseModelList(res.stdout, probe.parser);
        if (parsed.length > 0) {
          return parsed.map((m) => ({ ...m, provider: this.id }));
        }
      }
      return (probe.fallback ?? []).map((m) => ({ ...m }));
    }
    return this.spec.models.map((m) => ({ ...m }));
  }

  buildCommand(input: CommandBuildInput): BuiltCommand {
    const session = input.cliSessionId?.trim() || null;
    const template = this.pickTemplate(input.permissionProfile, session);
    const args = this.expand(
      template,
      input.prompt,
      input.model ?? null,
      session,
      input.gitCommonDir ?? null,
    );

    const cleanupFiles: string[] = [];
    let nativeSchemaHandled = false;
    if (input.outputSchema) {
      if (this.spec.schemaFlag) {
        args.push(this.spec.schemaFlag, JSON.stringify(input.outputSchema));
        nativeSchemaHandled = true;
      } else if (this.spec.schemaFileFlag) {
        const dir = join(tmpdir(), "agent-cli-sdk-schemas");
        mkdirSync(dir, { recursive: true });
        const path = join(dir, `${this.id}-${randomBytes(6).toString("hex")}.json`);
        writeFileSync(path, JSON.stringify(input.outputSchema, null, 2), "utf8");
        args.push(this.spec.schemaFileFlag, path);
        cleanupFiles.push(path);
        nativeSchemaHandled = true;
      }
    }

    if (input.extraArgs?.length) args.push(...input.extraArgs);

    return {
      command: input.cliPath,
      args,
      ...(cleanupFiles.length > 0 ? { cleanupFiles } : {}),
      nativeSchemaHandled,
    };
  }

  buildAcpCommand(input: AcpCommandBuildInput): BuiltCommand {
    const acp = this.spec.acp;
    if (!acp) {
      throw new Error(`driver "${this.id}" 未声明 acp.args，不能走 ACP 传输`);
    }
    // sandboxArgs：只有需要写权限时才加的高危开关（如 agy 的 --dangerously-skip-permissions）。
    const args =
      input.permissionProfile !== "read-only" && acp.sandboxArgs ? [...acp.sandboxArgs] : [...acp.args];
    if (input.gitCommonDir) args.push("--add-dir", input.gitCommonDir);
    if (input.extraArgs?.length) args.push(...input.extraArgs);
    return { command: input.cliPath, args, nativeSchemaHandled: false };
  }

  parseLine(line: string): DriverEvent[] {
    return this.parse(line);
  }

  private pickTemplate(profile: PermissionProfile, session: string | null): string[] {
    const argv = this.spec.argv;
    const writable = profile === "workspace-write" || profile === "full-auto";

    if (session) {
      if (writable) return argv.resumeSandbox ?? argv.resumePlain ?? argv.sandbox ?? argv.plain;
      return argv.resumePlain ?? argv.readOnly ?? argv.plain;
    }
    if (profile === "read-only") return argv.readOnly ?? argv.plain;
    if (profile === "full-auto") return argv.fullAuto ?? argv.sandbox ?? argv.plain;
    if (writable) return argv.sandbox ?? argv.plain;
    return argv.plain;
  }

  private expand(
    template: string[],
    prompt: string,
    model: string | null,
    session: string | null,
    gitCommonDir: string | null,
  ): string[] {
    const out: string[] = [];
    for (const raw of template) {
      if (raw === "${prompt}") {
        out.push(prompt);
        continue;
      }
      if (raw === "${model}") {
        const clean = model?.trim();
        if (clean && this.spec.modelFlag) out.push(this.spec.modelFlag, clean);
        continue;
      }
      if (raw.includes("${session}")) {
        if (!session) continue;
        out.push(raw.split("${session}").join(session));
        continue;
      }
      if (raw.includes("${gitCommonDir}")) {
        if (!gitCommonDir) continue;
        out.push(raw.split("${gitCommonDir}").join(gitCommonDir));
        continue;
      }
      out.push(raw);
    }
    return out;
  }

  private async detectAuth(
    cliPath: string,
    env: Record<string, string | undefined>,
  ): Promise<{ authStatus: DriverAvailability["authStatus"]; authDetail: string }> {
    const auth = this.spec.auth;
    if (auth?.kind === "cli-cmd" && auth.argv) {
      const args = auth.argv.map((a) => a.split("${cliPath}").join(cliPath));
      const probe = await runProbeCommand(cliPath, args, { timeoutMs: 8_000, env });
      const combined = `${probe.stdout}\n${probe.stderr}`;
      for (const signal of auth.signals ?? []) {
        const re = new RegExp(signal.regex, signal.ignoreCase ? "i" : "");
        if (re.test(combined)) {
          return {
            authStatus: signal.verdict === "authenticated" ? "authenticated" : "not_authenticated",
            authDetail: auth.detail ?? combined.trim().slice(0, 180),
          };
        }
      }
      return {
        authStatus: "unknown",
        authDetail: auth.detail ?? `未匹配认证信号（exit=${probe.exitCode}）`,
      };
    }

    if (auth?.kind === "file-or-env" && auth.files?.length) {
      const home = env.HOME?.trim() || homedir();
      const hit = auth.files
        .map((f) => (f.startsWith("~/") ? join(home, f.slice(2)) : f))
        .find((path) => existsSync(path));
      if (hit) {
        return { authStatus: "hint", authDetail: auth.detail ?? `发现登录态文件 ${hit}` };
      }
    }

    const present = (this.spec.envKeys ?? []).filter((k) => Boolean(env[k]?.trim()));
    if (present.length > 0) {
      return {
        authStatus: "hint",
        authDetail: auth?.detail ?? `env 中存在 ${present.join(" / ")}`,
      };
    }
    return {
      authStatus: "unknown",
      authDetail: auth?.detail ?? "无法离线判定登录态；请在终端完成一次登录后重新探测",
    };
  }
}
