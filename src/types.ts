export const CONTENT_TYPES = ['image', 'video', 'link', 'file', 'text'] as const;

export type ContentType = (typeof CONTENT_TYPES)[number];

/**
 * Caption priority when one message is split across channels.
 * The original text is attached only to the highest item that is actually sent.
 */
export const ROUTE_PRIORITY: readonly ContentType[] = ['video', 'image', 'file', 'link', 'text'];

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type ChannelKind = 'guild-text' | 'other';

export interface AttachmentInfo {
  contentType?: string | null;
  name?: string | null;
  url: string;
  spoiler?: boolean;
}

export interface EmbedInfo {
  type?: string | null;
  videoUrl?: string | null;
}

export interface MessageSnapshot {
  content: string;
  attachments: AttachmentInfo[];
  embeds: EmbedInfo[];
}

export interface ContentPart {
  type: ContentType;
  attachmentIndexes: number[];
  includeContent: boolean;
}

export interface MessageMeta {
  authorIsBot: boolean;
  /** Set on webhook messages, including this bot's own reposts. */
  webhookId: string | null;
  system: boolean;
  guildId: string | null;
  channelId: string;
  parentId: string | null;
  channelKind: ChannelKind;
}

export interface ChannelMap {
  image?: string;
  video?: string;
  link?: string;
  file?: string;
  text?: string;
}

export interface AppConfig {
  token: string;
  /** Empty means every guild the bot has joined. */
  guildIds: string[];
  sourceChannelIds: string[];
  deleteOriginal: boolean;
  routePlainText: boolean;
  embedWaitMs: number;
  logLevel: LogLevel;
  /** Optional fixed channel IDs. Unset types are created per guild. */
  channelOverrides: ChannelMap;
  /** Effective destinations for one routing decision, including created channels. */
  channels: ChannelMap;
  /** Managed category IDs. Channels inside them are never sources. */
  categoryIds: string[];
  dataDir: string;
}

export type IgnoreReason =
  | 'bot'
  | 'system'
  | 'guild'
  | 'unsupported-channel'
  | 'destination'
  | 'not-source'
  | 'nothing-to-route'
  | 'missing-destination';

export interface Delivery {
  type: ContentType;
  channelId: string;
  attachmentIndexes: number[];
  includeContent: boolean;
}

export interface RoutePlan {
  deliveries: Delivery[];
  deleteOriginal: boolean;
  ignoreReason?: IgnoreReason;
  missing?: ContentType[];
}
