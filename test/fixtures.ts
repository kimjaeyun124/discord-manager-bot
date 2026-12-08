import type { AppConfig, MessageMeta, MessageSnapshot } from '../src/types.js';

export const GUILD = '100000000000000001';
export const SOURCE = '100000000000000002';

export const CHANNELS = {
  image: '100000000000000011',
  video: '100000000000000012',
  link: '100000000000000013',
  file: '100000000000000014',
  text: '100000000000000015',
} as const;

export function makeConfig(
  overrides: Partial<Omit<AppConfig, 'channels'>> & { channels?: Partial<AppConfig['channels']> } = {},
): AppConfig {
  const { channels, ...rest } = overrides;
  return {
    token: 'test-token',
    guildIds: [GUILD],
    sourceChannelIds: [],
    deleteOriginal: true,
    routePlainText: true,
    embedWaitMs: 0,
    logLevel: 'error',
    channelOverrides: {},
    categoryIds: [],
    dataDir: './data',
    drive: {
      enabled: false,
      clientId: '',
      clientSecret: '',
      refreshToken: '',
      folderId: '',
      uploadTypes: ['file'],
    },
    backfillLimit: 50,
    logChannelId: '',
    ...rest,
    channels: { ...CHANNELS, ...channels },
  };
}

export function makeMeta(overrides: Partial<MessageMeta> = {}): MessageMeta {
  return {
    authorIsBot: false,
    webhookId: null,
    system: false,
    guildId: GUILD,
    channelId: SOURCE,
    parentId: null,
    channelKind: 'guild-text',
    ...overrides,
  };
}

export function snap(overrides: Partial<MessageSnapshot> = {}): MessageSnapshot {
  return {
    content: '',
    attachments: [],
    embeds: [],
    ...overrides,
  };
}
