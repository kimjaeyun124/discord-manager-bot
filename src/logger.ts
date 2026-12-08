import type { LogLevel } from './types.js';

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

let currentLevel: LogLevel = 'info';

export function setLogLevel(level: LogLevel): void {
  currentLevel = level;
}

export function scrubSecrets(text: string): string {
  return text
    .replace(/\/webhooks\/\d+\/[\w.-]+/gi, '/webhooks/[redacted]')
    .replace(/(Bot\s+)[A-Za-z0-9._=-]+/g, '$1[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bya29\.[A-Za-z0-9._~+/-]+/g, '[redacted]')
    .replace(/\bGOCSPX-[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/\b1\/\/[A-Za-z0-9._~+/-]+/g, '[redacted]')
    .replace(/((?:access_token|refresh_token|client_secret|code)=)[^&\s]+/gi, '$1[redacted]');
}

export function publicError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return scrubSecrets(message).slice(0, 300);
}

function scrubValue(value: unknown): unknown {
  if (typeof value === 'string') return scrubSecrets(value);
  if (Array.isArray(value)) return value.map((item) => scrubValue(item));
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (/(token|secret|password|authorization)/i.test(key)) {
        output[key] = '[redacted]';
      } else {
        output[key] = scrubValue(inner);
      }
    }
    return output;
  }
  return value;
}

let errorNotifier: ((line: string) => void) | null = null;
let notifying = false;

/** Optional hook for error lines. The hook must not call logger.error again. */
export function setErrorNotifier(notifier: ((line: string) => void) | null): void {
  errorNotifier = notifier;
}

export function log(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
  if (RANK[level] < RANK[currentLevel]) return;
  const entry = {
    time: new Date().toISOString(),
    level,
    msg: scrubSecrets(message),
    ...(fields ? (scrubValue(fields) as Record<string, unknown>) : {}),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  if (level === 'error' && errorNotifier && !notifying) {
    notifying = true;
    try {
      errorNotifier(line);
    } catch {
      // A broken notifier must not take down routing.
    } finally {
      notifying = false;
    }
  }
}

export const logger = {
  debug: (message: string, fields?: Record<string, unknown>) => log('debug', message, fields),
  info: (message: string, fields?: Record<string, unknown>) => log('info', message, fields),
  warn: (message: string, fields?: Record<string, unknown>) => log('warn', message, fields),
  error: (message: string, fields?: Record<string, unknown>) => log('error', message, fields),
};
