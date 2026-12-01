// SPDX-License-Identifier: GPL-3.0-only

export {
  UI_COOKIE_NAME,
  authorizeBearerRequest,
  authorizeUiRequest,
  authorizeWebhookRequest,
  createSafeHttpServer,
  isLoopbackOriginAllowed,
  readBoundedBody,
  readCookie,
  safeDecodeURIComponent,
  tokensMatch,
  writeHtml,
  writeJson,
} from "./http-guard.ts";

export {
  handleMcpHttpRequest,
  type McpRouterOptions,
  type McpToolSpec,
} from "./mcp-router.ts";

export {
  atomicWriteJson0600,
  loadJsonWithCorruptBackup,
  type LoadedJsonResult,
} from "./config-store.ts";

export {
  BoundedJobRegistry,
  type BoundedJobRecord,
  type BoundedJobRegistryOptions,
} from "./job-registry.ts";
