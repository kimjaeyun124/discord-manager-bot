/** Discord's guild upload cap by boost tier. Tier 0 and 1 share the base cap. */
export function uploadLimitBytes(premiumTier: number | null | undefined): number {
  if (premiumTier === 2) return 50 * 1024 * 1024;
  if (typeof premiumTier === 'number' && premiumTier >= 3) return 100 * 1024 * 1024;
  return 10 * 1024 * 1024;
}

export function exceedsUploadLimit(size: number | undefined, limit: number): boolean {
  return typeof size === 'number' && size > limit;
}

export function shouldDeleteOriginal(deleteOriginal: boolean, oversized: boolean): boolean {
  if (!deleteOriginal) return false;
  return !oversized;
}

/**
 * Delay before a retry when Discord answers 429.
 * `retry_after` on the raw body is seconds. discord.js `retryAfter` is milliseconds.
 */
export function rateLimitDelayMs(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const record = error as {
    name?: unknown;
    status?: unknown;
    retryAfter?: unknown;
    rawError?: { retry_after?: unknown };
  };
  const name = typeof record.name === 'string' ? record.name : '';
  const limited = record.status === 429 || name === 'RateLimitError' || name === 'GatewayRateLimitError';
  if (!limited) return null;
  const seconds = record.rawError?.retry_after;
  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.ceil(seconds * 1000), 60_000);
  }
  if (typeof record.retryAfter === 'number' && Number.isFinite(record.retryAfter) && record.retryAfter >= 0) {
    return Math.min(Math.ceil(record.retryAfter), 60_000);
  }
  return 1_000;
}
