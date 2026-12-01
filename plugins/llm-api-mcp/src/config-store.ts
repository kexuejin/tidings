// SPDX-License-Identifier: GPL-3.0-only

import { atomicWriteJson0600, loadJsonWithCorruptBackup } from "../../../packages/plugin-core/src/index.ts";

export type LlmProviderPreset = "openai" | "ollama" | "custom";

export interface LlmApiConfig {
  provider: LlmProviderPreset;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxHistoryMessages: number;
  systemPrompt: string;
}

export const DEFAULT_LLM_CONFIG: LlmApiConfig = {
  provider: "ollama",
  baseUrl: "http://127.0.0.1:11434/v1",
  apiKey: "",
  model: "qwen2.5:14b",
  temperature: 0.2,
  maxHistoryMessages: 24,
  systemPrompt: "",
};

export function maskApiKey(key: string): string {
  const clean = key.trim();
  if (!clean) return "Not set";
  if (clean.length <= 8) return "Configured (****)";
  return `Configured (${clean.slice(0, 3)}...${clean.slice(-4)})`;
}

export class LlmConfigStore {
  private readonly filePath?: string;
  private current: LlmApiConfig;

  constructor(filePath?: string, overrides: Partial<LlmApiConfig> = {}) {
    this.filePath = filePath;
    this.current = {
      ...DEFAULT_LLM_CONFIG,
      ...(process.env.LLM_API_PROVIDER === "openai" ||
      process.env.LLM_API_PROVIDER === "ollama" ||
      process.env.LLM_API_PROVIDER === "custom"
        ? { provider: process.env.LLM_API_PROVIDER }
        : {}),
      ...(process.env.LLM_API_BASE_URL ? { baseUrl: process.env.LLM_API_BASE_URL.trim() } : {}),
      ...(process.env.LLM_API_KEY ? { apiKey: process.env.LLM_API_KEY.trim() } : {}),
      ...(process.env.LLM_API_MODEL ? { model: process.env.LLM_API_MODEL.trim() } : {}),
      ...overrides,
    };

    if (filePath) {
      const loaded = loadJsonWithCorruptBackup<Partial<LlmApiConfig>>(filePath, () => ({}));
      if (loaded.warning) {
        console.warn(`[llm-api-mcp] ${loaded.warning}`);
      }
      if (Object.keys(loaded.data).length > 0) {
        try {
          this.current = this.mergeValidated(this.current, loaded.data);
        } catch (err) {
          console.warn(
            `[llm-api-mcp] invalid persisted config in '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  get(): LlmApiConfig {
    return { ...this.current };
  }

  update(patch: Partial<LlmApiConfig>): LlmApiConfig {
    this.current = this.mergeValidated(this.current, patch);
    this.persist();
    return this.get();
  }

  private mergeValidated(base: LlmApiConfig, patch: Partial<LlmApiConfig>): LlmApiConfig {
    const provider: LlmProviderPreset =
      patch.provider === "openai" || patch.provider === "ollama" || patch.provider === "custom"
        ? patch.provider
        : base.provider;

    let baseUrl = typeof patch.baseUrl === "string" ? patch.baseUrl.trim().replace(/\/+$/, "") : base.baseUrl;
    if (!baseUrl) {
      baseUrl = provider === "openai" ? "https://api.openai.com/v1" : "http://127.0.0.1:11434/v1";
    }
    if (!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) {
      throw new Error(`Invalid baseUrl '${baseUrl}': must start with http:// or https://`);
    }

    const model = typeof patch.model === "string" && patch.model.trim() ? patch.model.trim() : base.model;
    const rawTemp = typeof patch.temperature === "number" ? patch.temperature : base.temperature;
    const temperature = Number.isFinite(rawTemp) ? Math.min(2, Math.max(0, rawTemp)) : base.temperature;
    const rawHist =
      typeof patch.maxHistoryMessages === "number" ? Math.floor(patch.maxHistoryMessages) : base.maxHistoryMessages;
    const maxHistoryMessages = Number.isFinite(rawHist) ? Math.min(200, Math.max(2, rawHist)) : base.maxHistoryMessages;
    const systemPrompt = typeof patch.systemPrompt === "string" ? patch.systemPrompt.trim() : base.systemPrompt;
    const apiKey = typeof patch.apiKey === "string" ? patch.apiKey.trim() : base.apiKey;

    return { provider, baseUrl, apiKey, model, temperature, maxHistoryMessages, systemPrompt };
  }

  private persist(): void {
    if (!this.filePath) return;
    atomicWriteJson0600(this.filePath, this.current);
  }
}
