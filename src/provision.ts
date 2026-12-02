import { ChannelType, type Client, type Guild, type GuildBasedChannel } from 'discord.js';

import {
  CATEGORY_NAME,
  DEFAULT_CHANNEL_NAMES,
  managedTypes,
  mergeDestinations,
  planGuildLayout,
  type GuildLayout,
  type ListedChannel,
} from './layout.js';
import { JsonChannelStore } from './store.js';
import type { AppConfig, ChannelMap } from './types.js';

export interface PreparedGuild {
  channels: ChannelMap;
  categoryIds: string[];
}

export interface DestinationDirectory {
  prepare(guildId: string): Promise<PreparedGuild>;
}

function listedFrom(channel: GuildBasedChannel): ListedChannel {
  if (channel.type === ChannelType.GuildCategory) {
    return { id: channel.id, name: channel.name, kind: 'category', parentId: null };
  }
  if (channel.isThread()) {
    return { id: channel.id, name: channel.name, kind: 'other', parentId: channel.parentId };
  }
  if (channel.isTextBased()) {
    return { id: channel.id, name: channel.name, kind: 'text', parentId: channel.parentId };
  }
  return {
    id: channel.id,
    name: channel.name,
    kind: 'other',
    parentId: 'parentId' in channel && typeof channel.parentId === 'string' ? channel.parentId : null,
  };
}

export async function ensureGuildLayout(guild: Guild, config: AppConfig, store: JsonChannelStore): Promise<GuildLayout> {
  const types = managedTypes(config);
  const fetched = await guild.channels.fetch();
  const channels: ListedChannel[] = [];
  for (const channel of fetched.values()) {
    if (channel) channels.push(listedFrom(channel));
  }
  const stored = store.read().guilds[guild.id];
  const plan = planGuildLayout({ stored, channels, types });

  let categoryId = plan.categoryId;
  if (plan.createCategory) {
    const created = await guild.channels.create({
      name: CATEGORY_NAME,
      type: ChannelType.GuildCategory,
      reason: 'Discord Manager Bot destination category',
    });
    categoryId = created.id;
  }

  const resolved: ChannelMap = { ...plan.channels };
  if (categoryId) {
    for (const type of plan.createChannels) {
      const created = await guild.channels.create({
        name: DEFAULT_CHANNEL_NAMES[type],
        type: ChannelType.GuildText,
        parent: categoryId,
        reason: 'Discord Manager Bot destination channel',
      });
      resolved[type] = created.id;
    }
  }

  const layout: GuildLayout = { categoryId: categoryId ?? '', channels: resolved };
  if (layout.categoryId) {
    const data = store.read();
    data.guilds[guild.id] = layout;
    store.write(data);
  }
  return layout;
}

export function createDestinationDirectory(client: Client, config: AppConfig, store: JsonChannelStore): DestinationDirectory {
  const cache = new Map<string, PreparedGuild>();
  const inflight = new Map<string, Promise<PreparedGuild>>();

  return {
    prepare(guildId: string): Promise<PreparedGuild> {
      const cached = cache.get(guildId);
      if (cached) return Promise.resolve(cached);
      const pending = inflight.get(guildId);
      if (pending) return pending;
      const job = (async () => {
        const guild = await client.guilds.fetch(guildId);
        const layout = await ensureGuildLayout(guild, config, store);
        const prepared: PreparedGuild = {
          channels: mergeDestinations(layout, config.channelOverrides),
          categoryIds: layout.categoryId ? [layout.categoryId] : [],
        };
        cache.set(guildId, prepared);
        return prepared;
      })().finally(() => {
        inflight.delete(guildId);
      });
      inflight.set(guildId, job);
      return job;
    },
  };
}
