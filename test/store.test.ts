import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { JsonChannelStore, parseStore } from '../src/store.js';

describe('parseStore', () => {
  it('keeps valid guild layouts and drops broken entries', () => {
    const parsed = parseStore({
      version: 1,
      guilds: {
        '100000000000000001': {
          categoryId: '100000000000000070',
          channels: { image: '100000000000000011', video: 'nope', extra: '100000000000000012' },
        },
        bad: { categoryId: '100000000000000070', channels: {} },
      },
    });
    expect(parsed.guilds['100000000000000001']).toEqual({
      categoryId: '100000000000000070',
      channels: { image: '100000000000000011' },
    });
    expect(parsed.guilds.bad).toBeUndefined();
  });
});

describe('JsonChannelStore', () => {
  it('round-trips a guild layout', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'manager-data-'));
    const store = new JsonChannelStore(path.join(dir, 'channels.json'));
    expect(store.read().guilds).toEqual({});
    store.write({
      version: 1,
      guilds: {
        '100000000000000001': {
          categoryId: '100000000000000070',
          channels: { image: '100000000000000011' },
        },
      },
    });
    expect(store.read().guilds['100000000000000001']?.channels.image).toBe('100000000000000011');
  });
});
