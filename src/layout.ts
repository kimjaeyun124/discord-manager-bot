import { CONTENT_TYPES, type ChannelMap, type ContentType } from './types.js';

export const CATEGORY_NAME = '📁 정리';

export const DEFAULT_CHANNEL_NAMES: Record<ContentType, string> = {
  image: '이미지',
  video: '영상',
  link: '링크',
  file: '파일',
  text: '텍스트',
};

export interface ListedChannel {
  id: string;
  name: string;
  kind: 'category' | 'text' | 'other';
  parentId: string | null;
}

export interface GuildLayout {
  categoryId: string;
  channels: ChannelMap;
}

export interface LayoutPlan {
  categoryId?: string;
  createCategory: boolean;
  channels: ChannelMap;
  createChannels: ContentType[];
}

function sameName(left: string, right: string): boolean {
  return left.normalize('NFC') === right.normalize('NFC');
}

function findCategory(storedId: string | undefined, channels: readonly ListedChannel[]): ListedChannel | undefined {
  if (storedId) {
    const byId = channels.find((channel) => channel.id === storedId && channel.kind === 'category');
    if (byId) return byId;
  }
  return channels.find((channel) => channel.kind === 'category' && sameName(channel.name, CATEGORY_NAME));
}

function findText(
  storedId: string | undefined,
  name: string,
  categoryId: string | undefined,
  channels: readonly ListedChannel[],
): ListedChannel | undefined {
  if (storedId) {
    const byId = channels.find((channel) => channel.id === storedId && channel.kind === 'text');
    if (byId) return byId;
  }
  const named = channels.filter((channel) => channel.kind === 'text' && sameName(channel.name, name));
  if (categoryId) {
    const inside = named.find((channel) => channel.parentId === categoryId);
    if (inside) return inside;
  }
  return named[0];
}

/**
 * Reuse a stored channel ID when it still exists, otherwise a channel with the
 * default name, otherwise mark it to be created. Restarts therefore keep the
 * same channels.
 */
export function planGuildLayout(input: {
  stored?: GuildLayout;
  channels: readonly ListedChannel[];
  types: readonly ContentType[];
}): LayoutPlan {
  const category = findCategory(input.stored?.categoryId, input.channels);
  const resolved: ChannelMap = {};
  const createChannels: ContentType[] = [];
  for (const type of input.types) {
    const existing = findText(input.stored?.channels[type], DEFAULT_CHANNEL_NAMES[type], category?.id, input.channels);
    if (existing) resolved[type] = existing.id;
    else createChannels.push(type);
  }
  const plan: LayoutPlan = {
    createCategory: !category && input.types.length > 0,
    channels: resolved,
    createChannels,
  };
  if (category) plan.categoryId = category.id;
  return plan;
}

export function managedTypes(input: { routePlainText: boolean; channelOverrides: ChannelMap }): ContentType[] {
  return CONTENT_TYPES.filter((type) => {
    if (type === 'text' && !input.routePlainText) return false;
    if (input.channelOverrides[type]) return false;
    return true;
  });
}

export function mergeDestinations(layout: GuildLayout | undefined, overrides: ChannelMap): ChannelMap {
  const channels: ChannelMap = { ...layout?.channels };
  for (const type of CONTENT_TYPES) {
    const override = overrides[type];
    if (override) channels[type] = override;
  }
  return channels;
}
