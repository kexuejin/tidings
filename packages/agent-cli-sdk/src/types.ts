// SPDX-License-Identifier: GPL-3.0-only

export type BuiltinDriverId = "dsh" | "claude" | "codex" | "opencode" | "agy" | "gemini";
export type DriverId = BuiltinDriverId | (string & {});

export type AuthStatus = "authenticated" | "not_authenticated" | "hint" | "unknown";
export type PermissionProfile = "default" | "workspace-write" | "read-only" | "full-auto";
export type TransportMode = "auto" | "acp" | "cli";
export type JobStatus = "running" | "done" | "waiting_human" | "failed" | "cancelled";

export interface ModelDescriptor {
  id: string;
  label: string;
  provider?: string;
  group?: string;
  favorite?: boolean;
}

export interface DriverAvailability {
  driverId: DriverId;
  displayName: string;
  vendor: string;
  installed: boolean;
  cliPath: string | null;
  authStatus: AuthStatus;
  authDetail: string;
  supportsResume: boolean;
  supportsNativeSchema: boolean;
  supportsAcp: boolean;
  models: ModelDescriptor[];
}

export type DriverEvent =
  | { type: "session"; sessionId: string }
  | { type: "text"; text: string; final?: boolean }
  | { type: "thinking"; text: string }
  | { type: "tool_call"; tool: string; callId?: string; inputSummary?: string }
  | { type: "tool_result"; tool?: string; callId?: string; ok?: boolean }
  | { type: "status"; message: string }
  | { type: "error"; message: string };

export interface CommandBuildInput {
  cliPath: string;
  prompt: string;
  cwd: string;
  model?: string | null;
  cliSessionId?: string | null;
  permissionProfile: PermissionProfile;
  outputSchema?: Record<string, unknown>;
  gitCommonDir?: string | null;
  extraArgs?: string[];
  env: Record<string, string | undefined>;
}

export interface BuiltCommand {
  command: string;
  args: string[];
  stdin?: string;
  envOverrides?: Record<string, string>;
  /** Temporary files (e.g. schema/patch files) cleaned up after turn completion. */
  cleanupFiles?: string[];
  /** True when the CLI natively enforces outputSchema; false means SDK applies prompt+parser fallback. */
  nativeSchemaHandled?: boolean;
}

export interface AcpCommandBuildInput {
  cliPath: string;
  cwd: string;
  permissionProfile: PermissionProfile;
  gitCommonDir?: string | null;
  extraArgs?: string[];
  env: Record<string, string | undefined>;
}

export interface AgentCliDriver {
  readonly id: DriverId;
  readonly displayName: string;
  readonly vendor: string;
  readonly supportsResume: boolean;
  readonly supportsNativeSchema: boolean;
  readonly supportsAcp: boolean;
  detect(env?: Record<string, string | undefined>): Promise<DriverAvailability>;
  listModels(cliPath: string, env?: Record<string, string | undefined>): Promise<ModelDescriptor[]>;
  buildCommand(input: CommandBuildInput): BuiltCommand;
  buildAcpCommand?(input: AcpCommandBuildInput): BuiltCommand;
  parseLine(line: string): DriverEvent[];
}

export interface IsolationSpec {
  mode: "none" | "worktree";
  baseRef?: string;
  branch?: string;
}

export interface OpenSessionOptions {
  driverId: DriverId;
  projectPath?: string | null;
  model?: string | null;
  title?: string | null;
  permissionProfile?: PermissionProfile;
  transport?: TransportMode;
  isolation?: IsolationSpec;
  extraArgs?: string[];
}

export interface AgentSessionRecord {
  sessionId: string;
  driverId: DriverId;
  projectPath: string | null;
  model: string | null;
  title: string | null;
  permissionProfile: PermissionProfile;
  transport: TransportMode;
  isolationMode: "none" | "worktree";
  baseRef: string | null;
  branch: string | null;
  worktreePath: string | null;
  cliSessionId: string | null;
  extraArgs: string[];
  createdAt: number;
  updatedAt: number;
}

export interface StartTurnOptions {
  sessionId: string;
  prompt: string;
  outputSchema?: Record<string, unknown>;
  timeoutMs?: number;
  onEvent?: (event: DriverEvent) => void;
}

export interface TurnJobSnapshot {
  jobId: string;
  sessionId: string;
  driverId: DriverId;
  status: JobStatus;
  text: string | null;
  structuredOutput: unknown;
  progress: string | null;
  lastTool: string | null;
  cliSessionId: string | null;
  worktreePath: string | null;
  branch: string | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface RunningTurnHandle {
  jobId: string;
  sessionId: string;
  cancel: () => boolean;
  promise: Promise<TurnJobSnapshot>;
}
