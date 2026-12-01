// SPDX-License-Identifier: GPL-3.0-only

export {
  createAcpDriver,
  parseAcpModelsFromSessionResult,
  probeAcpCapabilities,
  resolveAcpModelValue,
  spawnAcpTurn,
} from "./acp.ts";
export type { AcpProbeResult } from "./acp.ts";
export {
  AuthSessionManager,
  extractAuthHints,
  getBuiltinAuthMethods,
  stripAnsi,
  writeDshCredentialKey,
} from "./auth.ts";
export { AgentCliClient, createAgentCliClient } from "./client.ts";
export type {
  AgentCliClientConfig,
  QueuedTurnItem,
  SendMessageOptions,
  SendMode,
  TranscriptEntry,
} from "./client.ts";
export { buildSearchPathDirs, resolveCliBinary, runProbeCommand } from "./discovery.ts";
export type { ExecProbeResult } from "./discovery.ts";
export {
  parseClaudeStreamJson,
  parseCodexJsonl,
  parseGeminiStreamJson,
  parseJsonOrText,
  parsePlainText,
  parserFor,
} from "./parsers.ts";
export {
  defaultDriverSpecPath,
  loadDriverSpecs,
  PARSER_FAMILIES,
  parseDriverSpecFile,
} from "./spec.ts";
export type {
  DriverAuthSignal,
  DriverSpec,
  DriverSpecArgv,
  DriverSpecAuth,
  DriverSpecFile,
  ParserFamily,
} from "./spec.ts";
export { SpecDriver } from "./spec-driver.ts";
export {
  AgentDriverRegistry,
  AgyDriver,
  ClaudeDriver,
  CodexDriver,
  createBuiltinDrivers,
  createSpecDrivers,
  DshDriver,
  GeminiDriver,
  HAND_WRITTEN_DRIVERS,
  OpenCodeDriver,
  parseDshModelSpec,
  resolveDshApiKey,
  writeDshModelPatchFile,
} from "./drivers/index.ts";
export { spawnDriverCommand } from "./process.ts";
export type { ProcessRunResult, SpawnedDriverRun } from "./process.ts";
export { appendSchemaPromptInstruction, extractJsonFromText, validateAgainstSchema } from "./schema.ts";
export type {
  AcpCommandBuildInput,
  AgentCliDriver,
  AgentSessionRecord,
  AuthLoginSession,
  AuthMethodDescriptor,
  AuthMethodKind,
  AuthStatus,
  BuiltinDriverId,
  BuiltCommand,
  CommandBuildInput,
  DriverAvailability,
  DriverEvent,
  DriverId,
  IsolationSpec,
  JobStatus,
  LogoutResult,
  ModelDescriptor,
  OpenSessionOptions,
  PermissionProfile,
  RunningTurnHandle,
  StartLoginOptions,
  StartTurnOptions,
  TransportMode,
  TurnJobSnapshot,
} from "./types.ts";
export {
  createIsolatedWorktree,
  isGitRepository,
  removeIsolatedWorktree,
  resolveDefaultBranch,
  resolveGitCommonDir,
} from "./worktree.ts";
export type { PreparedWorktree } from "./worktree.ts";
