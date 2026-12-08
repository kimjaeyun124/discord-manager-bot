import { mkdtempSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { ArrivalBuffer, HandledMessages, collectBackfillIds, isBackfillSource, selectBackfillIds } from '../src/backfill.js';
import { ChannelSendQueue, OrderedTasks } from '../src/channel-queue.js';
import { JsonCursorStore, compareSnowflake } from '../src/cursors.js';
import { selectDriveSources } from '../src/drive-backup.js';
import { expandDeliveries, formatOversizedNote } from '../src/format.js';
import { HEARTBEAT_MAX_AGE_MS, clearHeartbeat, writeHeartbeat } from '../src/health.js';
import { logger, setErrorNotifier, setLogLevel } from '../src/logger.js';
import { exceedsUploadLimit, rateLimitDelayMs, shouldDeleteOriginal, uploadLimitBytes } from '../src/limits.js';
import { createErrorNotifier } from '../src/notify.js';
import { planRoute } from '../src/plan.js';
import { shouldAdvanceCursor } from '../src/router.js';
import { makeConfig, makeMeta, snap } from './fixtures.js';

const older = '100000000000000010';
const middle = '100000000000000020';
const newer = '100000000000000030';

describe('backfill selection', () => {
  it('keeps the oldest page after a cursor and the newest page on the first boot', () => {
    const ids = [newer, older, middle];
    expect(selectBackfillIds(ids, older, 1)).toEqual([middle]);
    expect(selectBackfillIds(ids, undefined, 2)).toEqual([middle, newer]);
    expect(selectBackfillIds(ids, newer, 10)).toEqual([]);
    expect(selectBackfillIds(ids, undefined, 0)).toEqual([]);
    expect(compareSnowflake(older, newer)).toBeLessThan(0);
  });

  it('pages forward without repeating an id', async () => {
    const id = (n: number) => `${10n ** 17n + BigInt(n)}`;
    const all = Array.from({ length: 120 }, (_, index) => id(index + 1));
    const seen: Array<string | undefined> = [];
    const ids = await collectBackfillIds({
      cursor: id(0),
      limit: 120,
      fetchPage: (after, pageSize) => {
        seen.push(after);
        return Promise.resolve(all.filter((value) => !after || compareSnowflake(value, after) > 0).slice(0, pageSize));
      },
    });
    expect(ids).toEqual(all);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(id(100));
  });

  it('ignores destination channels and keeps an explicit source list', () => {
    expect(
      isBackfillSource(
        { id: '2', parentId: null, routable: true },
        { guildAllowed: true, sourceChannelIds: [], destinationIds: ['9'], categoryIds: ['7'] },
      ),
    ).toBe(true);
    expect(
      isBackfillSource(
        { id: '9', parentId: null, routable: true },
        { guildAllowed: true, sourceChannelIds: [], destinationIds: ['9'], categoryIds: [] },
      ),
    ).toBe(false);
    expect(
      isBackfillSource(
        { id: '3', parentId: '7', routable: true },
        { guildAllowed: true, sourceChannelIds: [], destinationIds: [], categoryIds: ['7'] },
      ),
    ).toBe(false);
    expect(
      isBackfillSource(
        { id: '4', parentId: null, routable: true },
        { guildAllowed: true, sourceChannelIds: ['2'], destinationIds: [], categoryIds: [] },
      ),
    ).toBe(false);
  });

  it('claims an id once until it is finished', () => {
    const handled = new HandledMessages();
    expect(handled.claim('1')).toBe(true);
    expect(handled.claim('1')).toBe(false);
    handled.finish('1');
    expect(handled.claim('1')).toBe(false);
    const buffer = new ArrivalBuffer<string>();
    const live: string[] = [];
    buffer.push('a', (item) => live.push(item));
    buffer.pause();
    buffer.push('b', (item) => live.push(item));
    expect(buffer.drain()).toEqual(['a', 'b']);
    buffer.push('c', (item) => live.push(item));
    expect(live).toEqual(['c']);
  });

  it('advances the cursor only forward and only after a finished decision', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cursors-'));
    const store = new JsonCursorStore(path.join(dir, 'cursors.json'));
    expect(store.advance('100000000000000002', middle)).toBe(true);
    expect(store.advance('100000000000000002', older)).toBe(false);
    expect(store.get('100000000000000002')).toBe(middle);
    const reloaded = new JsonCursorStore(path.join(dir, 'cursors.json'));
    expect(reloaded.get('100000000000000002')).toBe(middle);
    expect(shouldAdvanceCursor('routed')).toBe(true);
    expect(shouldAdvanceCursor('ignored')).toBe(true);
    expect(shouldAdvanceCursor('failed')).toBe(true);
    expect(shouldAdvanceCursor('unread')).toBe(false);
    expect(shouldAdvanceCursor('retry')).toBe(false);
  });
});

describe('oversized attachments', () => {
  it('uses the guild boost tier and keeps the original when a file will not fit', () => {
    expect(uploadLimitBytes(0)).toBe(10 * 1024 * 1024);
    expect(uploadLimitBytes(1)).toBe(10 * 1024 * 1024);
    expect(uploadLimitBytes(2)).toBe(50 * 1024 * 1024);
    expect(uploadLimitBytes(3)).toBe(100 * 1024 * 1024);
    expect(exceedsUploadLimit(10 * 1024 * 1024, uploadLimitBytes(0))).toBe(false);
    expect(exceedsUploadLimit(10 * 1024 * 1024 + 1, uploadLimitBytes(0))).toBe(true);
    expect(shouldDeleteOriginal(true, false)).toBe(true);
    expect(shouldDeleteOriginal(true, true)).toBe(false);
    expect(shouldDeleteOriginal(false, false)).toBe(false);
  });

  it('posts a link instead of the bytes and still offers the file to Drive', () => {
    const snapshot = snap({
      attachments: [
        { url: 'https://cdn.example/small.png', name: 'small.png', contentType: 'image/png', size: 100 },
        { url: 'https://cdn.example/big.zip', name: 'big.zip', contentType: 'application/zip', size: 20 * 1024 * 1024 },
      ],
    });
    const plan = planRoute(snapshot, makeMeta(), makeConfig());
    const items = expandDeliveries({
      snapshot,
      plan,
      authorName: 'Mina',
      avatarURL: '',
      guildId: '100000000000000001',
      sourceChannelId: '100000000000000002',
      uploadLimitBytes: 10 * 1024 * 1024,
    });
    const fileItem = items.find((item) => item.sources?.some((source) => source.name === 'big.zip'));
    expect(fileItem?.payload.files).toEqual([]);
    expect(fileItem?.payload.content).toContain('용량 초과:');
    expect(fileItem?.payload.content).toContain('https://cdn.example/big.zip');
    expect(fileItem?.sources?.[0]?.oversized).toBe(true);
    const imageItem = items.find((item) => item.sources?.some((source) => source.name === 'small.png'));
    expect(imageItem?.payload.files.map((file) => file.name)).toEqual(['small.png']);
    expect(formatOversizedNote([{ name: 'big.zip', url: 'https://cdn.example/big.zip' }])).toContain('big.zip');

    const aligned = selectDriveSources(
      [
        { index: 0, routeType: 'file', url: 'https://cdn.example/big.zip', name: 'big.zip', mimeType: 'application/zip', oversized: true },
        { index: 1, routeType: 'file', url: 'https://cdn.example/ok.txt', name: 'ok.txt', mimeType: 'text/plain', size: 4 },
      ],
      [{ url: 'https://cdn.example/repost.txt', contentType: 'text/plain', size: 4 }],
      ['file'],
    );
    expect(aligned[0]?.url).toBe('https://cdn.example/big.zip');
    expect(aligned[1]?.url).toBe('https://cdn.example/repost.txt');
  });
});

describe('channel send queue', () => {
  it('keeps one channel in order, retries a 429, and still runs the next message', async () => {
    const events: string[] = [];
    let now = 0;
    const queue = new ChannelSendQueue({
      intervalMs: 5,
      maxRateRetries: 2,
      now: () => now,
      sleep: (ms) => {
        now += ms;
        events.push(`sleep:${ms}`);
        return Promise.resolve();
      },
    });
    let attempts = 0;
    const first = queue.run('images', async () => {
      attempts += 1;
      if (attempts === 1) {
        const error = new Error('slow') as Error & { status: number; rawError: { retry_after: number } };
        error.status = 429;
        error.rawError = { retry_after: 0.4 };
        throw error;
      }
      events.push('first');
      return 'first';
    });
    const second = queue.run('images', async () => {
      events.push('second');
      return 'second';
    });
    const other = queue.run('files', async () => {
      events.push('other');
      return 'other';
    });
    await Promise.all([first, second, other]);
    expect(events.indexOf('first')).toBeGreaterThan(events.indexOf('sleep:400'));
    expect(events.indexOf('first')).toBeLessThan(events.indexOf('second'));
    expect(events).toContain('sleep:5');
    expect(events).toContain('other');
    expect(rateLimitDelayMs({ status: 429, rawError: { retry_after: 2 } })).toBe(2000);
    expect(rateLimitDelayMs(new Error('no'))).toBeNull();
  });

  it('runs routed messages one at a time and continues after a failure', async () => {
    const order: string[] = [];
    const tasks = new OrderedTasks();
    const first = tasks.submit(async () => {
      order.push('a');
      throw new Error('boom');
    });
    const second = tasks.submit(async () => {
      order.push('b');
    });
    await Promise.allSettled([first, second]);
    expect(order).toEqual(['a', 'b']);
  });
});

describe('health and error notifications', () => {
  it('writes a heartbeat and treats an old file as down', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'health-'));
    const file = path.join(dir, 'healthy');
    writeHeartbeat(file, new Date('2026-12-08T00:00:00.000Z'));
    const age = Date.now() - statSync(file).mtimeMs;
    expect(readFileSync(file, 'utf8')).toContain('2026-12-08');
    expect(age).toBeLessThan(HEARTBEAT_MAX_AGE_MS);
    const stale = new Date(Date.now() - HEARTBEAT_MAX_AGE_MS - 5_000);
    utimesSync(file, stale, stale);
    expect(Date.now() - statSync(file).mtimeMs).toBeGreaterThan(HEARTBEAT_MAX_AGE_MS);
    clearHeartbeat(file);
    expect(() => statSync(file)).toThrow(/ENOENT/);
  });

  it('stays quiet without a log channel and scrubs secrets when one is set', async () => {
    const notes: string[] = [];
    const off = createErrorNotifier({ channelId: '', send: () => Promise.reject(new Error('no')) });
    off('should not send');
    const on = createErrorNotifier({
      channelId: '100000000000000099',
      send: (_channelId, content) => {
        notes.push(content);
        return Promise.resolve();
      },
    });
    setLogLevel('error');
    setErrorNotifier(on);
    try {
      logger.error('routing failed', { err: 'Bearer ya29.super-secret' });
    } finally {
      setErrorNotifier(null);
    }
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('routing failed');
    expect(notes[0]).not.toContain('ya29.super-secret');
  });
});
