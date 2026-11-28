// SPDX-License-Identifier: GPL-3.0-only

/**
 * Concurrency slot scheduler for background Tickets with a +1 reserved human follow-up slot.
 *
 * Normal background dispatches share `maxConcurrent` (default 4) slots in FIFO order.
 * Human follow-up replies (answering a ticket's question or replying directly to a ticket)
 * may use 1 extra reserved slot so background queues never starve an active human reply.
 */

export type SlotPriority = "normal" | "human";

export interface SlotSchedulerStats {
  maxConcurrent: number;
  activeNormal: number;
  activeHuman: number;
  queuedNormal: number;
  queuedHuman: number;
}

interface QueuedEntry {
  ticketId: string;
  priority: SlotPriority;
  task: () => Promise<void>;
  cancelled: boolean;
  resolve: () => void;
  reject: (err: unknown) => void;
}

export class SlotScheduler {
  private readonly maxConcurrent: number;
  private activeNormal = 0;
  private activeHuman = 0;
  private readonly normalQueue: QueuedEntry[] = [];
  private readonly humanQueue: QueuedEntry[] = [];
  private readonly runningTicketIds = new Set<string>();
  private readonly activePromises = new Set<Promise<void>>();
  private readonly idleWaiters: Array<() => void> = [];

  constructor(options: { maxConcurrent?: number } = {}) {
    this.maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? 4));
  }

  isTicketActive(ticketId: string): boolean {
    return this.runningTicketIds.has(ticketId);
  }

  getStats(): SlotSchedulerStats {
    return {
      maxConcurrent: this.maxConcurrent,
      activeNormal: this.activeNormal,
      activeHuman: this.activeHuman,
      queuedNormal: this.normalQueue.length,
      queuedHuman: this.humanQueue.length,
    };
  }

  isIdle(): boolean {
    return (
      this.activeNormal === 0 &&
      this.activeHuman === 0 &&
      this.normalQueue.length === 0 &&
      this.humanQueue.length === 0
    );
  }

  /**
   * Enqueue a ticket execution unit. Returns a Promise that settles once the unit completes
   * (or is cancelled before starting). Callers in non-blocking Router mode do NOT need to
   * await the returned promise; tests and sync callers can await it or call `waitForIdle()`.
   */
  schedule(
    ticketId: string,
    task: () => Promise<void>,
    priority: SlotPriority = "normal",
  ): Promise<void> {
    let resolveFn!: () => void;
    let rejectFn!: (err: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolveFn = res;
      rejectFn = rej;
    });
    const entry: QueuedEntry = {
      ticketId,
      priority,
      task,
      cancelled: false,
      resolve: resolveFn,
      reject: rejectFn,
    };
    if (priority === "human") {
      this.humanQueue.push(entry);
    } else {
      this.normalQueue.push(entry);
    }
    this.pump();
    return promise;
  }

  /** Removes any queued (not yet started) entries for `ticketId`. Returns count removed. */
  cancelQueued(ticketId: string): number {
    let removed = 0;
    for (const queue of [this.humanQueue, this.normalQueue]) {
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        if (queue[i].ticketId === ticketId) {
          const [dropped] = queue.splice(i, 1);
          dropped.cancelled = true;
          dropped.resolve();
          removed += 1;
        }
      }
    }
    this.notifyIfIdle();
    return removed;
  }

  /** Waits until all running and queued tasks have finished. */
  async waitForIdle(): Promise<void> {
    while (!this.isIdle() || this.activePromises.size > 0) {
      if (this.activePromises.size > 0) {
        await Promise.allSettled([...this.activePromises]);
      } else {
        await new Promise<void>((res) => this.idleWaiters.push(res));
      }
    }
  }

  private dequeueReady(queue: QueuedEntry[]): QueuedEntry | null {
    const idx = queue.findIndex((e) => !this.runningTicketIds.has(e.ticketId));
    if (idx < 0) return null;
    return queue.splice(idx, 1)[0];
  }

  private pump(): void {
    // 1. Human follow-ups always get priority: take a free normal slot first, or the +1 reserved human slot.
    // Per-ticket serialization prevents two turns for the same ticketId from racing on one CLI session.
    while (this.humanQueue.length > 0) {
      if (this.activeNormal < this.maxConcurrent) {
        const next = this.dequeueReady(this.humanQueue);
        if (!next) break;
        this.launch(next, "normal");
      } else if (this.activeHuman < 1) {
        const next = this.dequeueReady(this.humanQueue);
        if (!next) break;
        this.launch(next, "human");
      } else {
        break;
      }
    }

    // 2. Fill remaining normal slots with normal background tickets.
    while (this.normalQueue.length > 0 && this.activeNormal < this.maxConcurrent) {
      const next = this.dequeueReady(this.normalQueue);
      if (!next) break;
      this.launch(next, "normal");
    }

    this.notifyIfIdle();
  }

  private launch(entry: QueuedEntry, lane: "normal" | "human"): void {
    if (entry.cancelled) {
      entry.resolve();
      return;
    }
    this.runningTicketIds.add(entry.ticketId);
    if (lane === "human") this.activeHuman += 1;
    else this.activeNormal += 1;

    let resultPromise: Promise<void>;
    try {
      resultPromise = Promise.resolve(entry.task());
    } catch (err) {
      resultPromise = Promise.reject(err);
    }

    const tracked = resultPromise
      .then(
        () => entry.resolve(),
        (err) => {
          entry.reject(err);
        },
      )
      .finally(() => {
        this.runningTicketIds.delete(entry.ticketId);
        if (lane === "human") this.activeHuman = Math.max(0, this.activeHuman - 1);
        else this.activeNormal = Math.max(0, this.activeNormal - 1);
        this.activePromises.delete(tracked);
        this.pump();
      });

    this.activePromises.add(tracked);
  }

  private notifyIfIdle(): void {
    if (!this.isIdle() || this.activePromises.size > 0) return;
    while (this.idleWaiters.length > 0) {
      const fn = this.idleWaiters.shift();
      fn?.();
    }
  }
}

/**
 * Extracts a leading explicit ticket reference such as "T-12 ...", "#T-12: ...", "t-3 ..."
 * so users on mobile/desktop can address an active ticket even without native message quoting.
 */
export function extractTicketPrefix(text: string): { ticketId: string; rest: string } | null {
  const m = /^\s*#?(T-\d+)(?:[\s:：,，-]+([\s\S]*))?$/i.exec(text);
  if (!m) return null;
  const ticketId = m[1].toUpperCase();
  const rest = (m[2] ?? "").trim();
  return { ticketId, rest };
}
