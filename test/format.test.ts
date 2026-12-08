import { describe, expect, it } from 'vitest';

import { DISCORD_CONTENT_LIMIT, buildPayload, expandDeliveries, filesFor, sanitizeWebhookUsername, sourceLine } from '../src/format.js';
import { planRoute } from '../src/plan.js';
import { makeConfig, makeMeta, snap } from './fixtures.js';

describe('sanitizeWebhookUsername', () => {
  it('removes webhook-forbidden words and controls the length', () => {
    expect(sanitizeWebhookUsername(' Discord Admin ')).toBe('chat Admin');
    expect(sanitizeWebhookUsername('@everyone')).toBe('member');
    expect(sanitizeWebhookUsername('@here')).toBe('member');
    expect(sanitizeWebhookUsername('clyde')).toBe('chat');
    expect(sanitizeWebhookUsername('   ')).toBe('member');
    expect(sanitizeWebhookUsername('가'.repeat(90))).toHaveLength(80);
  });
});

describe('buildPayload', () => {
  it('keeps the source jump line when the body is shortened', () => {
    const source = sourceLine('100000000000000001', '100000000000000002');
    const payload = buildPayload({
      content: '가'.repeat(2500),
      includeContent: true,
      authorName: 'Mina',
      avatarURL: 'https://cdn.discordapp.com/avatars/1/a.png',
      files: [],
      guildId: '100000000000000001',
      sourceChannelId: '100000000000000002',
    });
    expect(payload.content.length).toBeLessThanOrEqual(DISCORD_CONTENT_LIMIT);
    expect(payload.content.endsWith(source)).toBe(true);
    expect(payload.username).toBe('Mina');
    expect(payload.fallback.description.length).toBeLessThanOrEqual(4096);
    expect(payload.fallback.jumpUrl).toBe('https://discord.com/channels/100000000000000001/100000000000000002');
  });

  it('sends files without duplicating the body when includeContent is false', () => {
    const payload = buildPayload({
      content: 'caption https://example.com',
      includeContent: false,
      authorName: 'Mina',
      avatarURL: '',
      files: [{ url: 'https://cdn.discordapp.com/a.png', name: 'a.png' }],
      guildId: '100000000000000001',
      sourceChannelId: '100000000000000002',
    });
    expect(payload.content.startsWith('출처:')).toBe(true);
    expect(payload.content.includes('caption')).toBe(false);
    expect(payload.fallback.description).toBe('(첨부 파일)');
    expect(payload.fallback.authorIconURL).toBeUndefined();
  });
});

describe('filesFor', () => {
  it('prefixes spoiler files and skips holes', () => {
    const snapshot = snap({
      attachments: [
        { url: 'https://cdn.discordapp.com/secret.png', name: 'secret.png', spoiler: true },
        { url: 'https://cdn.discordapp.com/ok.png', name: 'SPOILER_ok.png', spoiler: true },
      ],
    });
    expect(filesFor(snapshot, [0, 5, 1])).toEqual([
      { url: 'https://cdn.discordapp.com/secret.png', name: 'SPOILER_secret.png' },
      { url: 'https://cdn.discordapp.com/ok.png', name: 'SPOILER_ok.png' },
    ]);
  });
});

describe('expandDeliveries', () => {
  it('splits more than ten attachments and keeps the caption on the first batch', () => {
    const attachments = Array.from({ length: 11 }, (_, index) => ({
      url: `https://cdn.discordapp.com/${index}.png`,
      name: `${index}.png`,
      contentType: 'image/png',
    }));
    const snapshot = snap({ content: 'album', attachments });
    const plan = planRoute(snapshot, makeMeta(), makeConfig());
    const items = expandDeliveries({
      snapshot,
      plan,
      authorName: 'Mina',
      avatarURL: 'https://cdn.discordapp.com/avatars/1/a.png',
      guildId: '100000000000000001',
      sourceChannelId: '100000000000000002',
    });
    expect(items).toHaveLength(2);
    expect(items[0]?.payload.files).toHaveLength(10);
    expect(items[0]?.payload.content.includes('album')).toBe(true);
    expect(items[1]?.payload.files).toHaveLength(1);
    expect(items[1]?.payload.content.includes('album')).toBe(false);
    expect(items[0]?.channelId).toBe(items[1]?.channelId);
    expect(items[0]?.sources).toHaveLength(10);
    expect(items[1]?.sources?.[0]?.index).toBe(10);
    expect(items[0]?.sources?.[0]?.routeType).toBe('image');
    expect(items[0]?.sources?.[0]?.mimeType).toBe('image/png');
  });
});
