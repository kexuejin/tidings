// SPDX-License-Identifier: GPL-3.0-only

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ModelDescriptor } from "./types.ts";

/**
 * 输出行格式的「解析器族」。
 *
 * 加一家 CLI 只需要在这里挑一个，而不是再抄一份 parseLine：
 * - `claude-stream-json`：`{type:"assistant"|"result"|"error", session_id}`（claude / codebuddy 同族）
 * - `gemini-stream-json`：`{type:"message"|"tool_use"|"result", session_id}`（gemini-cli 同族）
 * - `codex-jsonl`：`{type:"thread.started"|"item.*"|"turn.failed"}`（codex 同族）
 * - `json-or-text`：依次试上面三种，再试单对象 `{result|response|text}`，都不认就把整行当 text
 * - `plain-text`：非空行即 text
 *
 * `json-or-text` 是「没实测过行格式」时的诚实选择：认不出结构不会丢回执，只会退化成原文。
 */
export type ParserFamily =
  | "claude-stream-json"
  | "gemini-stream-json"
  | "codex-jsonl"
  | "json-or-text"
  | "plain-text";

export const PARSER_FAMILIES: readonly ParserFamily[] = [
  "claude-stream-json",
  "gemini-stream-json",
  "codex-jsonl",
  "json-or-text",
  "plain-text",
];

export interface DriverAuthSignal {
  verdict: "authenticated" | "not_authenticated";
  regex: string;
  ignoreCase?: boolean;
}

export interface DriverSpecAuth {
  /**
   * `env-hint`：只按 envKeys 判断有没有凭证线索；`cli-cmd`：跑 argv 并按 signals 判定；
   * `file-or-env`：先看 `files`（~ 开头按 HOME 展开）是否存在，再看 envKeys；`none`：恒 unknown。
   */
  kind: "env-hint" | "cli-cmd" | "file-or-env" | "none";
  argv?: string[];
  signals?: DriverAuthSignal[];
  /** `file-or-env` 用：登录态落盘文件，`~` 开头按 HOME 展开。 */
  files?: string[];
  detail?: string;
}

export interface DriverSpecArgv {
  /** 必填。必须包含 `${prompt}`。默认权限档位用它。 */
  plain: string[];
  /** read-only 档位；缺省回落到 plain。 */
  readOnly?: string[];
  /** workspace-write 档位；缺省回落到 plain。 */
  sandbox?: string[];
  /** full-auto 档位（如 codex 的 --dangerously-bypass-approvals-and-sandbox）；缺省回落到 sandbox。 */
  fullAuto?: string[];
  resumePlain?: string[];
  resumeSandbox?: string[];
}

/** 模型目录探测：跑 argv，按 parser 解析 stdout；失败用 fallback（而不是编一份）。 */
export interface DriverModelsProbe {
  argv: string[];
  parser: "json-array" | "lines";
  fallback?: ModelDescriptor[];
}

export interface DriverSpec {
  id: string;
  displayName: string;
  vendor: string;
  bin: string;
  envVar?: string;
  extraHomeRelativeDirs?: string[];
  extraAbsoluteCandidates?: string[];
  envKeys?: string[];
  parser: ParserFamily;
  supportsResume?: boolean;
  supportsNativeSchema?: boolean;
  supportsAcp?: boolean;
  supportsLogout?: boolean;
  /** 为空表示该 CLI 不支持按次选模型，模板里也不应出现 `${model}`。 */
  modelFlag?: string | null;
  models?: ModelDescriptor[];
  /** 动态模型目录探测；给了就优先于静态 models。 */
  modelsProbe?: DriverModelsProbe;
  argv: DriverSpecArgv;
  /** 结构化输出：内联 JSON（`--json-schema <json>`）。 */
  schemaFlag?: string;
  /** 结构化输出：写临时文件后传路径（`--output-schema <path>`），用完回收。 */
  schemaFileFlag?: string;
  /** 声明 ACP 启动参数（如 `["agent","stdio"]`）。声明即 supportsAcp=true，且 auto 传输会优先走 ACP。 */
  acp?: { args: string[]; sandboxArgs?: string[] };
  auth?: DriverSpecAuth;
  /** argv 的来源：`agent-contract/driver-specs.json` / `docs:<url>` / `unverified-argv`。 */
  verified?: string;
  note?: string;
}

export interface DriverSpecFile {
  schemaVersion: number;
  note?: string;
  drivers: DriverSpec[];
}

const ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${what} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

function str(value: unknown, what: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${what} 必须是非空字符串`);
  return value.trim();
}

function optStrArray(value: unknown, what: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((x) => typeof x !== "string")) {
    throw new Error(`${what} 必须是字符串数组`);
  }
  return value as string[];
}

function parseArgvTemplate(value: unknown, what: string): string[] {
  const arr = optStrArray(value, what);
  if (!arr || arr.length === 0) throw new Error(`${what} 不能为空`);
  return arr;
}

function parseModels(value: unknown, what: string): ModelDescriptor[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${what} 必须是数组`);
  return value.map((raw, i) => {
    const rec = asRecord(raw, `${what}[${i}]`);
    return {
      id: str(rec.id, `${what}[${i}].id`),
      label: str(rec.label ?? rec.id, `${what}[${i}].label`),
      ...(typeof rec.provider === "string" ? { provider: rec.provider } : {}),
      ...(rec.favorite === true ? { favorite: true } : {}),
    };
  });
}

function parseDriver(raw: unknown, index: number): DriverSpec {
  const rec = asRecord(raw, `drivers[${index}]`);
  const id = str(rec.id, `drivers[${index}].id`);
  if (!ID_PATTERN.test(id)) throw new Error(`drivers[${index}].id "${id}" 不符合 ${ID_PATTERN}`);

  const parser = str(rec.parser, `drivers[${index}].parser`) as ParserFamily;
  if (!PARSER_FAMILIES.includes(parser)) {
    throw new Error(`drivers[${index}].parser "${parser}" 不在取值域 ${PARSER_FAMILIES.join("/")}`);
  }

  const argvRaw = asRecord(rec.argv, `drivers[${index}].argv`);
  const argv: DriverSpecArgv = {
    plain: parseArgvTemplate(argvRaw.plain, `drivers[${index}].argv.plain`),
    ...(argvRaw.readOnly !== undefined
      ? { readOnly: parseArgvTemplate(argvRaw.readOnly, `drivers[${index}].argv.readOnly`) }
      : {}),
    ...(argvRaw.sandbox !== undefined
      ? { sandbox: parseArgvTemplate(argvRaw.sandbox, `drivers[${index}].argv.sandbox`) }
      : {}),
    ...(argvRaw.fullAuto !== undefined
      ? { fullAuto: parseArgvTemplate(argvRaw.fullAuto, `drivers[${index}].argv.fullAuto`) }
      : {}),
    ...(argvRaw.resumePlain !== undefined
      ? { resumePlain: parseArgvTemplate(argvRaw.resumePlain, `drivers[${index}].argv.resumePlain`) }
      : {}),
    ...(argvRaw.resumeSandbox !== undefined
      ? { resumeSandbox: parseArgvTemplate(argvRaw.resumeSandbox, `drivers[${index}].argv.resumeSandbox`) }
      : {}),
  };
  if (!argv.plain.includes("${prompt}")) {
    throw new Error(`drivers[${index}].argv.plain 缺少 \${prompt} —— 没有提示词位置的模板跑不出回执`);
  }

  let auth: DriverSpecAuth | undefined;
  if (rec.auth !== undefined) {
    const a = asRecord(rec.auth, `drivers[${index}].auth`);
    const kind = str(a.kind, `drivers[${index}].auth.kind`);
    if (kind !== "env-hint" && kind !== "cli-cmd" && kind !== "file-or-env" && kind !== "none") {
      throw new Error(`drivers[${index}].auth.kind "${kind}" 不在 env-hint/cli-cmd/file-or-env/none`);
    }
    auth = {
      kind,
      ...(a.argv !== undefined ? { argv: parseArgvTemplate(a.argv, `drivers[${index}].auth.argv`) } : {}),
      ...(a.files !== undefined ? { files: parseArgvTemplate(a.files, `drivers[${index}].auth.files`) } : {}),
      ...(a.detail !== undefined ? { detail: String(a.detail) } : {}),
      ...(a.signals !== undefined
        ? {
            signals: (a.signals as unknown[]).map((s, i) => {
              const sig = asRecord(s, `drivers[${index}].auth.signals[${i}]`);
              const verdict = str(sig.verdict, `drivers[${index}].auth.signals[${i}].verdict`);
              if (verdict !== "authenticated" && verdict !== "not_authenticated") {
                throw new Error(`drivers[${index}].auth.signals[${i}].verdict 取值非法`);
              }
              return {
                verdict: verdict as DriverAuthSignal["verdict"],
                regex: str(sig.regex, `drivers[${index}].auth.signals[${i}].regex`),
                ...(sig.ignoreCase === true ? { ignoreCase: true } : {}),
              };
            }),
          }
        : {}),
    };
    if (auth.kind === "cli-cmd") {
      if (!auth.argv) throw new Error(`drivers[${index}].auth.kind=cli-cmd 必须给 argv`);
      if (!auth.signals?.length) throw new Error(`drivers[${index}].auth.kind=cli-cmd 必须给 signals`);
      for (const sig of auth.signals) new RegExp(sig.regex, sig.ignoreCase ? "i" : "");
    }
  }

  const modelFlag = rec.modelFlag === null ? null : rec.modelFlag === undefined ? null : str(rec.modelFlag, `drivers[${index}].modelFlag`);
  const acpRaw = rec.acp === undefined ? null : asRecord(rec.acp, `drivers[${index}].acp`);
  const acp = acpRaw
    ? {
        args: parseArgvTemplate(acpRaw.args, `drivers[${index}].acp.args`),
        ...(acpRaw.sandboxArgs !== undefined
          ? { sandboxArgs: parseArgvTemplate(acpRaw.sandboxArgs, `drivers[${index}].acp.sandboxArgs`) }
          : {}),
      }
    : undefined;

  return {
    id,
    displayName: str(rec.displayName, `drivers[${index}].displayName`),
    vendor: str(rec.vendor, `drivers[${index}].vendor`),
    bin: str(rec.bin, `drivers[${index}].bin`),
    ...(rec.envVar !== undefined ? { envVar: str(rec.envVar, `drivers[${index}].envVar`) } : {}),
    ...(rec.extraHomeRelativeDirs !== undefined
      ? { extraHomeRelativeDirs: optStrArray(rec.extraHomeRelativeDirs, `drivers[${index}].extraHomeRelativeDirs`) }
      : {}),
    ...(rec.extraAbsoluteCandidates !== undefined
      ? { extraAbsoluteCandidates: optStrArray(rec.extraAbsoluteCandidates, `drivers[${index}].extraAbsoluteCandidates`) }
      : {}),
    ...(rec.envKeys !== undefined ? { envKeys: optStrArray(rec.envKeys, `drivers[${index}].envKeys`) } : {}),
    parser,
    supportsResume: rec.supportsResume === true,
    supportsNativeSchema: rec.supportsNativeSchema === true,
    supportsAcp: acp !== undefined || rec.supportsAcp === true,
    supportsLogout: rec.supportsLogout === true,
    modelFlag,
    models: parseModels(rec.models, `drivers[${index}].models`),
    ...(rec.modelsProbe !== undefined
      ? {
          modelsProbe: (() => {
            const p = asRecord(rec.modelsProbe, `drivers[${index}].modelsProbe`);
            const parser = str(p.parser, `drivers[${index}].modelsProbe.parser`);
            if (parser !== "json-array" && parser !== "lines") {
              throw new Error(`drivers[${index}].modelsProbe.parser "${parser}" 不在 json-array/lines`);
            }
            return {
              argv: parseArgvTemplate(p.argv, `drivers[${index}].modelsProbe.argv`),
              parser: parser as DriverModelsProbe["parser"],
              ...(p.fallback !== undefined
                ? { fallback: parseModels(p.fallback, `drivers[${index}].modelsProbe.fallback`) }
                : {}),
            };
          })(),
        }
      : {}),
    argv,
    ...(rec.schemaFlag !== undefined ? { schemaFlag: str(rec.schemaFlag, `drivers[${index}].schemaFlag`) } : {}),
    ...(rec.schemaFileFlag !== undefined
      ? { schemaFileFlag: str(rec.schemaFileFlag, `drivers[${index}].schemaFileFlag`) }
      : {}),
    ...(acp !== undefined ? { acp } : {}),
    ...(auth !== undefined ? { auth } : {}),
    ...(rec.verified !== undefined ? { verified: String(rec.verified) } : {}),
    ...(rec.note !== undefined ? { note: String(rec.note) } : {}),
  };
}

export function parseDriverSpecFile(raw: unknown): DriverSpecFile {
  const rec = asRecord(raw, "specs/drivers.json");
  const schemaVersion = rec.schemaVersion;
  if (schemaVersion !== 1) throw new Error(`specs/drivers.json schemaVersion 只支持 1，实际 ${String(schemaVersion)}`);
  if (!Array.isArray(rec.drivers)) throw new Error("specs/drivers.json drivers 必须是数组");

  const drivers = rec.drivers.map(parseDriver);
  const seen = new Set<string>();
  for (const d of drivers) {
    if (seen.has(d.id)) throw new Error(`specs/drivers.json 里 driver id "${d.id}" 重复`);
    seen.add(d.id);
  }
  return {
    schemaVersion: 1,
    ...(typeof rec.note === "string" ? { note: rec.note } : {}),
    drivers,
  };
}

const DEFAULT_SPEC_PATH = fileURLToPath(new URL("../specs/drivers.json", import.meta.url));

let cached: DriverSpecFile | null = null;

/**
 * 读 spec 文件。读不到 / 解析失败一律抛出 —— 静默返回空列表会让插件看起来"正常但没有提供方"，
 * 那是本仓最忌讳的假绿。
 */
export function loadDriverSpecs(path: string = DEFAULT_SPEC_PATH): DriverSpecFile {
  if (cached && path === DEFAULT_SPEC_PATH) return cached;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(`读不到驱动 spec：${path}（${(err as Error).message}）`);
  }
  const parsed = parseDriverSpecFile(JSON.parse(text) as unknown);
  if (path === DEFAULT_SPEC_PATH) cached = parsed;
  return parsed;
}

/** 当前 spec 文件的绝对路径（测试与冒烟脚本要读原始 JSON 时用）。 */
export function defaultDriverSpecPath(): string {
  return DEFAULT_SPEC_PATH;
}
