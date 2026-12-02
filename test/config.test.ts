import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { ConfigError, configWarnings, loadConfigFrom, resolveConfig } from '../src/config.js';

const TOKEN = 'test-token';
const GUILD = '100000000000000001';
const IMAGE = '100000000000000011';
const FILE = '100000000000000014';

function env(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    DISCORD_TOKEN: TOKEN,
    DISCORD_GUILD_ID: GUILD,
    CHANNEL_IMAGE: IMAGE,
    ...overrides,
  };
}

describe('resolveConfig', () => {
  it('applies defaults', () => {
    const config = resolveConfig(env());
    expect(config.token).toBe(TOKEN);
    expect(config.deleteOriginal).toBe(true);
    expect(config.routePlainText).toBe(false);
    expect(config.embedWaitMs).toBe(1500);
    expect(config.logLevel).toBe('info');
    expect(config.sourceChannelIds).toEqual([]);
    expect(config.channels.image).toBe(IMAGE);
    expect(config.channels.video).toBeUndefined();
  });

  it('lets environment variables override a file', () => {
    const config = resolveConfig(env({ DELETE_ORIGINAL: 'no', ROUTE_PLAIN_TEXT: 'yes', CHANNEL_FILE: FILE }), {
      guildId: '100000000000000009',
      deleteOriginal: true,
      routePlainText: false,
      sourceChannels: ['100000000000000002', '100000000000000002'],
      channels: { image: '100000000000000099', file: '100000000000000088' },
    });
    expect(config.guildId).toBe(GUILD);
    expect(config.deleteOriginal).toBe(false);
    expect(config.routePlainText).toBe(true);
    expect(config.channels.image).toBe(IMAGE);
    expect(config.channels.file).toBe(FILE);
    expect(config.sourceChannelIds).toEqual(['100000000000000002']);
  });

  it('parses source channels from the file when the env var is empty', () => {
    const config = resolveConfig(env({ SOURCE_CHANNELS: ' ' }), {
      sourceChannels: ['100000000000000002', '100000000000000003'],
    });
    expect(config.sourceChannelIds).toEqual(['100000000000000002', '100000000000000003']);
  });

  it('rejects a missing token, a missing guild, a bad snowflake, and no destinations', () => {
    expect(() => resolveConfig({ DISCORD_GUILD_ID: GUILD, CHANNEL_IMAGE: IMAGE })).toThrow(ConfigError);
    expect(() => resolveConfig({ DISCORD_TOKEN: TOKEN, CHANNEL_IMAGE: IMAGE })).toThrow(/DISCORD_GUILD_ID/);
    expect(() => resolveConfig(env({ CHANNEL_IMAGE: 'nope' }))).toThrow(/snowflake/);
    expect(() => resolveConfig(env({ CHANNEL_IMAGE: '' }))).toThrow(/at least one destination/);
    expect(() => resolveConfig(env({ EMBED_WAIT_MS: '10001' }))).toThrow(/EMBED_WAIT_MS/);
    expect(() => resolveConfig(env({ DELETE_ORIGINAL: 'maybe' }))).toThrow(/boolean/);
    expect(() => resolveConfig(env({ LOG_LEVEL: 'verbose' }))).toThrow(/LOG_LEVEL/);
  });
});

describe('configWarnings', () => {
  it('warns when a source channel is also a destination and when a file contains a token', () => {
    const config = resolveConfig(env({ SOURCE_CHANNELS: IMAGE }));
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
        guildId: GUILD,
        routePlainText: true,
        channels: { link: '100000000000000013' },
      }),
    );
    const loaded = loadConfigFrom({ DISCORD_TOKEN: TOKEN, CONFIG_PATH: configPath });
    expect(loaded.config.token).toBe(TOKEN);
    expect(loaded.config.routePlainText).toBe(true);
    expect(loaded.config.channels.link).toBe('100000000000000013');
    expect(loaded.warnings.some((warning) => warning.includes('token'))).toBe(true);
  });

  it('rejects an unknown channel key', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'manager-'));
    const configPath = path.join(dir, 'config.json');
    writeFileSync(configPath, JSON.stringify({ channels: { images: IMAGE } }));
    expect(() => loadConfigFrom({ DISCORD_TOKEN: TOKEN, DISCORD_GUILD_ID: GUILD, CONFIG_PATH: configPath })).toThrow(
      /Unknown channel type/,
    );
  });
});
