import { ChannelType } from 'discord.js';

export const WEBHOOK_NAME = 'sorter';

export function isRoutableGuildChannel(type: ChannelType): boolean {
  return type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement;
}
