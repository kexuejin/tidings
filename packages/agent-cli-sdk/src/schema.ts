// SPDX-License-Identifier: GPL-3.0-only

/**
 * Builds a strict JSON-only instruction block appended to prompts when a CLI does not
 * natively enforce JSON Schema.
 */
export function appendSchemaPromptInstruction(prompt: string, schema: Record<string, unknown>): string {
  return [
    prompt.trim(),
    "",
    "=== REQUIRED STRUCTURED JSON OUTPUT ===",
    "Return ONLY a single valid JSON object matching this JSON Schema (no markdown commentary outside the JSON):",
    JSON.stringify(schema),
  ].join("\n");
}

/**
 * Extracts a JSON value from model output (raw JSON, ```json fenced block, or balanced object).
 */
export function extractJsonFromText(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. Direct parse
  try {
    return JSON.parse(trimmed);
  } catch {
    // continue
  }

  // 2. Last fenced ```json ... ``` or ``` ... ``` block
  const fenceMatches = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let i = fenceMatches.length - 1; i >= 0; i -= 1) {
    const candidate = fenceMatches[i][1]?.trim();
    if (!candidate) continue;
    try {
      return JSON.parse(candidate);
    } catch {
      // continue
    }
  }

  // 3. Scan for the last balanced top-level JSON object {...}
  for (let end = trimmed.lastIndexOf("}"); end >= 0; end = trimmed.lastIndexOf("}", end - 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = end; i >= 0; i -= 1) {
      const ch = trimmed[i];
      if (inString) {
        if (ch === "\"" && !escaped) inString = false;
        escaped = ch === "\\" && !escaped;
        continue;
      }
      if (ch === "\"") {
        // Backward scan string boundary heuristic
        let backslashes = 0;
        for (let k = i - 1; k >= 0 && trimmed[k] === "\\"; k -= 1) backslashes += 1;
        if (backslashes % 2 === 0) inString = true;
        continue;
      }
      if (ch === "}") depth += 1;
      else if (ch === "{") {
        depth -= 1;
        if (depth === 0) {
          const slice = trimmed.slice(i, end + 1);
          try {
            return JSON.parse(slice);
          } catch {
            break;
          }
        }
      }
    }
  }

  return null;
}

/**
 * Lightweight zero-dependency validator for common JSON Schema object rules
 * (`type`, `required`, property `enum` / basic types).
 */
export function validateAgainstSchema(value: unknown, schema: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return ["Expected top-level JSON object"];
    }
    const obj = value as Record<string, unknown>;
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const key of required) {
      if (typeof key === "string" && !(key in obj)) {
        errors.push(`Missing required field "${key}"`);
      }
    }
    const props =
      schema.properties && typeof schema.properties === "object"
        ? (schema.properties as Record<string, Record<string, unknown>>)
        : {};
    for (const [k, propSchema] of Object.entries(props)) {
      if (!(k in obj) || obj[k] === null || obj[k] === undefined) continue;
      const v = obj[k];
      if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(v)) {
        errors.push(`Field "${k}" value "${String(v)}" not in enum [${propSchema.enum.join(", ")}]`);
      }
      if (propSchema.type === "string" && typeof v !== "string") {
        errors.push(`Field "${k}" must be string`);
      } else if (propSchema.type === "array" && !Array.isArray(v)) {
        errors.push(`Field "${k}" must be array`);
      } else if (propSchema.type === "boolean" && typeof v !== "boolean") {
        errors.push(`Field "${k}" must be boolean`);
      } else if (propSchema.type === "number" && typeof v !== "number") {
        errors.push(`Field "${k}" must be number`);
      }
    }
  }
  return errors;
}
