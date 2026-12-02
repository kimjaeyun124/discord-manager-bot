import { describe, expect, it } from 'vitest';

import { CATEGORY_NAME, DEFAULT_CHANNEL_NAMES, managedTypes, planGuildLayout, type ListedChannel } from '../src/layout.js';

const CATEGORY = '100000000000000070';
const IMAGE = '100000000000000011';
const VIDEO = '100000000000000012';

function text(id: string, name: string, parentId: string | null = null): ListedChannel {
  return { id, name, kind: 'text', parentId };
}

describe('planGuildLayout', () => {
  it('reuses stored ids even when the channels were renamed', () => {
    const plan = planGuildLayout({
      stored: { categoryId: CATEGORY, channels: { image: IMAGE, video: VIDEO } },
      channels: [
        { id: CATEGORY, name: '보관', kind: 'category', parentId: null },
        text(IMAGE, 'photos', CATEGORY),
        text(VIDEO, 'clips', CATEGORY),
      ],
      types: ['image', 'video', 'link', 'file'],
    });
    expect(plan.createCategory).toBe(false);
    expect(plan.categoryId).toBe(CATEGORY);
    expect(plan.channels.image).toBe(IMAGE);
    expect(plan.channels.video).toBe(VIDEO);
    expect(plan.createChannels).toEqual(['link', 'file']);
  });

  it('finds the category and channels by name and prefers channels inside the category', () => {
    const plan = planGuildLayout({
      channels: [
        text('100000000000000021', DEFAULT_CHANNEL_NAMES.image, null),
        { id: CATEGORY, name: CATEGORY_NAME, kind: 'category', parentId: null },
        text(IMAGE, DEFAULT_CHANNEL_NAMES.image, CATEGORY),
      ],
      types: ['image'],
    });
    expect(plan.createCategory).toBe(false);
    expect(plan.categoryId).toBe(CATEGORY);
    expect(plan.channels.image).toBe(IMAGE);
    expect(plan.createChannels).toEqual([]);
  });

  it('creates the category and every managed channel when nothing matches', () => {
    const plan = planGuildLayout({
      channels: [text('100000000000000002', '일반')],
      types: ['image', 'video', 'link', 'file'],
    });
    expect(plan.createCategory).toBe(true);
    expect(plan.categoryId).toBeUndefined();
    expect(plan.channels).toEqual({});
    expect(plan.createChannels).toEqual(['image', 'video', 'link', 'file']);
  });
});

describe('managedTypes', () => {
  it('includes the text channel by default and skips it when routing is off', () => {
    expect(managedTypes({ routePlainText: true, channelOverrides: {} })).toEqual([
      'image',
      'video',
      'link',
      'file',
      'text',
    ]);
    expect(managedTypes({ routePlainText: false, channelOverrides: {} })).toEqual(['image', 'video', 'link', 'file']);
    expect(managedTypes({ routePlainText: true, channelOverrides: { image: IMAGE } })).toEqual([
      'video',
      'link',
      'file',
      'text',
    ]);
  });
});

describe('planGuildLayout for an existing guild', () => {
  it('creates only the missing text channel when channels.json has no text id', () => {
    const plan = planGuildLayout({
      stored: { categoryId: CATEGORY, channels: { image: IMAGE } },
      channels: [
        { id: CATEGORY, name: CATEGORY_NAME, kind: 'category', parentId: null },
        text(IMAGE, DEFAULT_CHANNEL_NAMES.image, CATEGORY),
      ],
      types: ['image', 'video', 'link', 'file', 'text'],
    });
    expect(plan.createCategory).toBe(false);
    expect(plan.channels.image).toBe(IMAGE);
    expect(plan.createChannels).toContain('text');
  });
});
