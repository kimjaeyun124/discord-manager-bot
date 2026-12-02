import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { configWarnings, loadConfigFrom, resolveConfig } from '../src/config.js';

const TOKEN = 'test-token';
const GUILD = '100000000000000001';
const IMAGE = '100000000000000011';
const FILE = '100000000000000014';

describe('resolveConfig', () => {
  it('starts with only a token and creates channels itself', () => {
    const config = resolveConfig({ DISCORD_TOKEN: TOKEN });
    expect(config.token).toBe(TOKEN);
    expect(config.guildIds).toEqual([]);
    expect(config.channelOverrides).toEqual({});
    expect(config.channels).toEqual({});
    expect(config.deleteOriginal).toBe(true);
    expect(config.routePlainText).toBe(true);
    expect(config.embedWaitMs).toBe(1500);
    expect(config.logLevel).toBe('info');
    expect(config.sourceChannelIds).toEqual([]);
    expect(config.dataDir).toContain('data');
  });

  it('treats guild and channel ids as optional overrides', () => {
    const config = resolveConfig({
      DISCORD_TOKEN: TOKEN,
      DISCORD_GUILD_ID: `${GUILD}, 100000000000000009`,
      CHANNEL_IMAGE: IMAGE,
      CHANNEL_FILE: '',
      DELETE_ORIGINAL: 'no',
      ROUTE_PLAIN_TEXT: 'yes',
    });
    expect(config.guildIds).toEqual([GUILD, '100000000000000009']);
    expect(config.channelOverrides.image).toBe(IMAGE);
    expect(config.channelOverrides.file).toBeUndefined();
    expect(config.deleteOriginal).toBe(false);
    expect(config.routePlainText).toBe(true);
    expect(resolveConfig({ DISCORD_TOKEN: TOKEN, ROUTE_PLAIN_TEXT: 'false' }).routePlainText).toBe(false);
  });

  it('lets environment variables override a file', () => {
    const config = resolveConfig(
      { DISCORD_TOKEN: TOKEN, CHANNEL_FILE: FILE, SOURCE_CHANNELS: '100000000000000002' },
      {
        guildId: GUILD,
        deleteOriginal: false,
        sourceChannels: ['100000000000000003'],
        channels: { image: '100000000000000099', file: '100000000000000088' },
      },
    );
    expect(config.guildIds).toEqual([GUILD]);
    expect(config.channelOverrides.image).toBe('100000000000000099');
    expect(config.channelOverrides.file).toBe(FILE);
    expect(config.sourceChannelIds).toEqual(['100000000000000002']);
    expect(config.deleteOriginal).toBe(false);
  });

  it('rejects a missing token, a bad snowflake, and a bad flag', () => {
    expect(() => resolveConfig({})).toThrow(/DISCORD_TOKEN/);
    expect(() => resolveConfig({ DISCORD_TOKEN: TOKEN, CHANNEL_IMAGE: 'nope' })).toThrow(/snowflake/);
    expect(() => resolveConfig({ DISCORD_TOKEN: TOKEN, EMBED_WAIT_MS: '10001' })).toThrow(/EMBED_WAIT_MS/);
    expect(() => resolveConfig({ DISCORD_TOKEN: TOKEN, DELETE_ORIGINAL: 'maybe' })).toThrow(/boolean/);
    expect(() => resolveConfig({ DISCORD_TOKEN: TOKEN, LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/);
  });
});

describe('configWarnings', () => {
  it('warns when a source channel is also an override and when a file contains a token', () => {
    const config = resolveConfig({ DISCORD_TOKEN: TOKEN, CHANNEL_IMAGE: IMAGE, SOURCE_CHANNELS: IMAGE });
    const warnings = configWarnings(config, { token: 'should-not-be-here' });
    expect(warnings.some((warning) => warning.includes(IMAGE))).toBe(true);
    expect(warnings.some((warning) => warning.includes('DISCORD_TOKEN'))).toBe(true);
  });
});

describe('loadConfigFrom', () => {
  it('reads CONFIG_PATH and still requires the token from the environment', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'manager-'));
    const configPath = path.join(dir, 'config.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        token: 'file-token',
        guildIds: [GUILD],
        routePlainText: true,
        channels: { link: '100000000000000013' },
      }),
    );
    const loaded = loadConfigFrom({ DISCORD_TOKEN: TOKEN, CONFIG_PATH: configPath });
    expect(loaded.config.token).toBe(TOKEN);
    expect(loaded.config.routePlainText).toBe(true);
    expect(loaded.config.guildIds).toEqual([GUILD]);
    expect(loaded.config.channelOverrides.link).toBe('100000000000000013');
    expect(loaded.warnings.some((warning) => warning.includes('token'))).toBe(true);
  });

  it('rejects an unknown channel key', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'manager-'));
    const configPath = path.join(dir, 'config.json');
    writeFileSync(configPath, JSON.stringify({ channels: { images: IMAGE } }));
    expect(() => loadConfigFrom({ DISCORD_TOKEN: TOKEN, CONFIG_PATH: configPath })).toThrow(/Unknown channel type/);
  });
});
