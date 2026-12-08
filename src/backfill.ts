import { compareSnowflake } from './cursors.js';

export interface SourceCandidate {
  id: string;
  parentId: string | null;
  routable: boolean;
}

/** Same source rules as live routing: explicit list, or every text channel outside the 정리 category. */
export function isBackfillSource(
  channel: SourceCandidate,
  input: {
    guildAllowed: boolean;
    sourceChannelIds: readonly string[];
    destinationIds: readonly string[];
    categoryIds: readonly string[];
  },
): boolean {
  if (!input.guildAllowed || !channel.routable) return false;
  if (input.destinationIds.includes(channel.id)) return false;
  if (channel.parentId && input.categoryIds.includes(channel.parentId)) return false;
  if (input.sourceChannelIds.length > 0) return input.sourceChannelIds.includes(channel.id);
  return true;
}

/**
 * Messages to replay, oldest first.
 * With a cursor, take the oldest ids after it, up to `limit`, so a later run can continue.
 * Without a cursor, take the newest `limit` so the first boot does not walk the whole history.
 */
export function selectBackfillIds(ids: readonly string[], cursor: string | undefined, limit: number): string[] {
  if (limit <= 0 || ids.length === 0) return [];
  const sorted = [...ids].sort(compareSnowflake);
  if (!cursor) return sorted.slice(Math.max(0, sorted.length - limit));
  return sorted.filter((id) => compareSnowflake(id, cursor) > 0).slice(0, limit);
}

const PAGE = 100;

/**
 * Page through history. `fetchPage` may return ids in any order.
 * `after` asks for the messages that follow that id; an omitted `after` asks for the newest page.
 */
export async function collectBackfillIds(input: {
  cursor?: string;
  limit: number;
  fetchPage: (after: string | undefined, pageSize: number) => Promise<readonly string[]>;
}): Promise<string[]> {
  if (input.limit <= 0) return [];
  if (!input.cursor) {
    const page = await input.fetchPage(undefined, Math.min(PAGE, input.limit));
    return selectBackfillIds(page, undefined, input.limit);
  }

  const collected: string[] = [];
  let after: string | undefined = input.cursor;
  const seen = new Set<string>();
  while (collected.length < input.limit) {
    const pageSize = Math.min(PAGE, input.limit - collected.length);
    const page = await input.fetchPage(after, pageSize);
    const next: string[] = selectBackfillIds(page, after, pageSize).filter((id) => !seen.has(id));
    if (next.length === 0) break;
    for (const id of next) {
      seen.add(id);
      collected.push(id);
    }
    const last: string | undefined = next[next.length - 1];
    if (!last || last === after) break;
    after = last;
    if (page.length < pageSize) break;
  }
  return collected;
}

/** One process-lifetime guard so a live event and a backfill pass cannot route the same id twice. */
export class HandledMessages {
  private readonly active = new Set<string>();
  private readonly done = new Set<string>();

  claim(id: string): boolean {
    if (this.done.has(id) || this.active.has(id)) return false;
    this.active.add(id);
    return true;
  }

  finish(id: string): void {
    this.active.delete(id);
    this.done.add(id);
  }
}

/**
 * Holds messages that arrive while a backfill pass is scanning, then releases them in arrival order.
 */
export class ArrivalBuffer<T> {
  private buffering = true;
  private readonly items: T[] = [];

  pause(): void {
    this.buffering = true;
  }

  push(item: T, live: (item: T) => void): void {
    if (this.buffering) this.items.push(item);
    else live(item);
  }

  drain(): T[] {
    this.buffering = false;
    const queued = this.items.splice(0, this.items.length);
    return queued;
  }
}
