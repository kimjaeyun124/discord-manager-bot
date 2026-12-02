import { ChannelType } from 'discord.js';

/** Name of the channel webhook. Discord rejects webhook names that contain "discord". */
export const WEBHOOK_NAME = 'Manager Bot';

export function isRoutableGuildChannel(type: ChannelType): boolean {
  return type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement;
}
