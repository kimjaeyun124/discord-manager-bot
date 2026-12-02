import { ChannelType } from 'discord.js';
import { describe, expect, it } from 'vitest';

import { isRoutableGuildChannel } from '../src/channels.js';

describe('isRoutableGuildChannel', () => {
  it('accepts guild text and announcement channels', () => {
    expect(isRoutableGuildChannel(ChannelType.GuildText)).toBe(true);
    expect(isRoutableGuildChannel(ChannelType.GuildAnnouncement)).toBe(true);
  });

  it('rejects threads, forums, and direct messages', () => {
    expect(isRoutableGuildChannel(ChannelType.PublicThread)).toBe(false);
    expect(isRoutableGuildChannel(ChannelType.AnnouncementThread)).toBe(false);
    expect(isRoutableGuildChannel(ChannelType.GuildForum)).toBe(false);
    expect(isRoutableGuildChannel(ChannelType.DM)).toBe(false);
  });
});
