// SPDX-License-Identifier: GPL-3.0-only

export interface BoundedJobRecord {
  status: string;
  updatedAt?: number;
  finishedAt?: number | null;
}

export interface BoundedJobRegistryOptions {
  maxEntries?: number;
  terminalTtlMs?: number;
  terminalStatuses?: Iterable<string>;
  now?: () => number;
}

const DEFAULT_TERMINAL_STATUSES = [
  "done",
  "succeeded",
  "failed",
  "cancelled",
  "waiting_human",
  "completed",
  "error",
];

interface StoredEntry<T> {
  value: T;
  touchedAt: number;
}

export class BoundedJobRegistry<T extends BoundedJobRecord> {
  private readonly entries = new Map<string, StoredEntry<T>>();
  private readonly maxEntries: number;
  private readonly terminalTtlMs: number;
  private readonly terminalStatuses: Set<string>;
  private readonly now: () => number;

  constructor(options: BoundedJobRegistryOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 500);
    this.terminalTtlMs = Math.max(1_000, options.terminalTtlMs ?? 3_600_000);
    this.terminalStatuses = new Set(options.terminalStatuses ?? DEFAULT_TERMINAL_STATUSES);
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    return this.entries.size;
  }

  set(id: string, value: T): this {
    this.prune();
    const ts = this.now();
    // Re-insert so Map iteration order tracks most-recently-touched.
    this.entries.delete(id);
    this.entries.set(id, { value, touchedAt: ts });
    this.enforceCap();
    return this;
  }

  get(id: string): T | undefined {
    this.prune();
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    entry.touchedAt = this.now();
    return entry.value;
  }

  has(id: string): boolean {
    this.prune();
    return this.entries.has(id);
  }

  delete(id: string): boolean {
    return this.entries.delete(id);
  }

  values(): IterableIterator<T> {
    this.prune();
    return Array.from(this.entries.values(), (e) => e.value).values();
  }

  prune(): number {
    const current = this.now();
    let evicted = 0;
    for (const [id, entry] of this.entries.entries()) {
      if (!this.terminalStatuses.has(entry.value.status)) continue;
      const refTime = entry.value.finishedAt ?? entry.value.updatedAt ?? entry.touchedAt;
      if (current - refTime >= this.terminalTtlMs) {
        this.entries.delete(id);
        evicted++;
      }
    }
    return evicted;
  }

  private enforceCap(): void {
    while (this.entries.size > this.maxEntries) {
      let victimKey: string | null = null;
      // Prefer evicting the oldest terminal job first.
      for (const [id, entry] of this.entries.entries()) {
        if (this.terminalStatuses.has(entry.value.status)) {
          victimKey = id;
          break;
        }
      }
      if (victimKey === null) {
        victimKey = this.entries.keys().next().value ?? null;
      }
      if (victimKey === null) break;
      this.entries.delete(victimKey);
    }
  }
}
