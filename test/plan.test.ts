import { describe, expect, it } from 'vitest';

import { planRoute } from '../src/plan.js';
import { CHANNELS, makeConfig, makeMeta, snap, SOURCE } from './fixtures.js';

describe('planRoute', () => {
  it('ignores bots, system messages, other guilds, threads, destinations, and unlisted sources', () => {
    const snapshot = snap({ content: 'hello' });
    expect(planRoute(snapshot, makeMeta({ authorIsBot: true }), makeConfig()).ignoreReason).toBe('bot');
    expect(planRoute(snapshot, makeMeta({ webhookId: '100000000000000080' }), makeConfig()).ignoreReason).toBe('bot');
    expect(planRoute(snapshot, makeMeta({ system: true }), makeConfig()).ignoreReason).toBe('system');
    expect(planRoute(snapshot, makeMeta({ guildId: '100000000000000099' }), makeConfig()).ignoreReason).toBe('guild');
    expect(planRoute(snapshot, makeMeta({ guildId: null }), makeConfig()).ignoreReason).toBe('guild');
    expect(planRoute(snapshot, makeMeta({ channelKind: 'other' }), makeConfig()).ignoreReason).toBe(
      'unsupported-channel',
    );
    expect(planRoute(snapshot, makeMeta({ channelId: CHANNELS.image }), makeConfig()).ignoreReason).toBe('destination');
    expect(
      planRoute(snapshot, makeMeta({ parentId: '100000000000000070' }), makeConfig({ categoryIds: ['100000000000000070'] }))
        .ignoreReason,
    ).toBe('destination');
    expect(
      planRoute(
        snap({ content: 'https://example.com' }),
        makeMeta({ parentId: '100000000000000070' }),
        makeConfig({ categoryIds: ['100000000000000070'], sourceChannelIds: [SOURCE] }),
      ).deliveries.map((delivery) => delivery.type),
    ).toEqual(['link']);
    expect(
      planRoute(snapshot, makeMeta({ guildId: '100000000000000099' }), makeConfig({ guildIds: [] })).deliveries.map(
        (delivery) => delivery.type,
      ),
    ).toEqual(['text']);
    expect(
      planRoute(snapshot, makeMeta(), makeConfig({ sourceChannelIds: ['100000000000000077'] })).ignoreReason,
    ).toBe('not-source');
  });

  it('moves plain text to the text channel and deletes the original by default', () => {
    const plan = planRoute(snap({ content: 'just talking' }), makeMeta(), makeConfig());
    expect(plan.deleteOriginal).toBe(true);
    expect(plan.deliveries).toEqual([
      { type: 'text', channelId: CHANNELS.text, attachmentIndexes: [], includeContent: true },
    ]);
  });

  it('leaves plain text in place when ROUTE_PLAIN_TEXT is turned off', () => {
    const plan = planRoute(snap({ content: 'just talking' }), makeMeta(), makeConfig({ routePlainText: false }));
    expect(plan.deliveries).toEqual([]);
    expect(plan.deleteOriginal).toBe(false);
    expect(plan.ignoreReason).toBe('nothing-to-route');
  });

  it('reports a missing text channel instead of deleting the original', () => {
    const plan = planRoute(
      snap({ content: 'just talking' }),
      makeMeta(),
      makeConfig({ routePlainText: true, channels: { text: undefined } }),
    );
    expect(plan.ignoreReason).toBe('missing-destination');
    expect(plan.missing).toEqual(['text']);
    expect(plan.deliveries).toEqual([]);
    expect(plan.deleteOriginal).toBe(false);
  });

  it('routes an image and deletes the original by default', () => {
    const plan = planRoute(
      snap({
        content: 'look',
        attachments: [{ url: 'https://cdn.discordapp.com/a.png', contentType: 'image/png', name: 'a.png' }],
      }),
      makeMeta(),
      makeConfig(),
    );
    expect(plan.deleteOriginal).toBe(true);
    expect(plan.deliveries).toEqual([
      { type: 'image', channelId: CHANNELS.image, attachmentIndexes: [0], includeContent: true },
    ]);
  });

  it('keeps the original when deleteOriginal is off', () => {
    const plan = planRoute(
      snap({
        attachments: [{ url: 'https://cdn.discordapp.com/a.png', contentType: 'image/png', name: 'a.png' }],
      }),
      makeMeta(),
      makeConfig({ deleteOriginal: false }),
    );
    expect(plan.deleteOriginal).toBe(false);
    expect(plan.deliveries).toHaveLength(1);
  });

  it('does not partially route a mixed message when one destination is missing', () => {
    const plan = planRoute(
      snap({
        content: 'both',
        attachments: [
          { url: 'https://cdn.discordapp.com/a.png', name: 'a.png', contentType: 'image/png' },
          { url: 'https://cdn.discordapp.com/b.pdf', name: 'b.pdf', contentType: 'application/pdf' },
        ],
      }),
      makeMeta(),
      makeConfig({ channels: { file: undefined } }),
    );
    expect(plan.ignoreReason).toBe('missing-destination');
    expect(plan.missing).toEqual(['file']);
    expect(plan.deliveries).toEqual([]);
    expect(plan.deleteOriginal).toBe(false);
  });

  it('splits video and images and keeps the caption on the video', () => {
    const plan = planRoute(
      snap({
        content: 'show',
        attachments: [
          { url: 'https://cdn.discordapp.com/a.png', name: 'a.png', contentType: 'image/png' },
          { url: 'https://cdn.discordapp.com/c.mp4', name: 'c.mp4', contentType: 'video/mp4' },
        ],
      }),
      makeMeta(),
      makeConfig(),
    );
    expect(plan.deliveries).toEqual([
      { type: 'video', channelId: CHANNELS.video, attachmentIndexes: [1], includeContent: true },
      { type: 'image', channelId: CHANNELS.image, attachmentIndexes: [0], includeContent: false },
    ]);
  });

  it('routes a youtube link and a tenor gifv embed to different channels', () => {
    const link = planRoute(
      snap({
        content: 'https://youtu.be/abcdefghijk',
        embeds: [{ type: 'video', videoUrl: 'https://www.youtube.com/embed/abcdefghijk' }],
      }),
      makeMeta(),
      makeConfig(),
    );
    expect(link.deliveries.map((delivery) => delivery.type)).toEqual(['link']);

    const gif = planRoute(
      snap({ content: 'https://tenor.com/view/cat', embeds: [{ type: 'gifv' }] }),
      makeMeta(),
      makeConfig(),
    );
    expect(gif.deliveries.map((delivery) => delivery.type)).toEqual(['video']);
  });

  it('accepts a configured source channel', () => {
    const plan = planRoute(
      snap({ content: 'https://example.com' }),
      makeMeta(),
      makeConfig({ sourceChannelIds: [SOURCE_ID()] }),
    );
    expect(plan.deliveries).toHaveLength(1);
  });
});

function SOURCE_ID(): string {
  return '100000000000000002';
}
