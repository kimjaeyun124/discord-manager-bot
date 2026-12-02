import type { MessageSnapshot, RoutePlan } from './types.js';

export const DISCORD_CONTENT_LIMIT = 2000;
export const DISCORD_EMBED_DESCRIPTION_LIMIT = 4096;
export const DISCORD_ATTACHMENT_BATCH = 10;
export const FALLBACK_COLOR = 0x5865f2;

export interface NamedFile {
  url: string;
  name: string;
}

export interface FallbackEmbed {
  authorName: string;
  authorIconURL?: string;
  description: string;
  sourceChannelId: string;
  jumpUrl: string;
  color: number;
}

export interface OutboundPayload {
  content: string;
  username: string;
  avatarURL: string;
  files: NamedFile[];
  fallback: FallbackEmbed;
}

export interface WorkItem {
  channelId: string;
  payload: OutboundPayload;
}

export function fitText(text: string, limit: number): string {
  if (limit <= 0) return '';
  if (text.length <= limit) return text;
  if (limit === 1) return '…';
  return `${text.slice(0, limit - 1)}…`;
}

export function sourceUrl(guildId: string, channelId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}`;
}

export function sourceLine(guildId: string, channelId: string): string {
  return `출처: <#${channelId}> ${sourceUrl(guildId, channelId)}`;
}

export function composeContent(body: string, source: string, limit = DISCORD_CONTENT_LIMIT): string {
  const trimmed = body.trim();
  if (!trimmed) return fitText(source, limit);
  const suffix = `\n\n${source}`;
  if (trimmed.length + suffix.length <= limit) return `${trimmed}${suffix}`;
  const room = limit - suffix.length;
  if (room <= 1) return fitText(source, limit);
  const sliced = trimmed.slice(0, room - 1).trimEnd();
  return `${sliced}…${suffix}`;
}

export function sanitizeWebhookUsername(name: string): string {
  let cleaned = name.replace(/[\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim();
  cleaned = cleaned.replace(/@everyone/gi, 'everyone').replace(/@here/gi, 'here');
  cleaned = cleaned.replace(/discord/gi, 'chat').replace(/clyde/gi, 'chat');
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (!cleaned || /^(everyone|here)$/i.test(cleaned)) cleaned = 'member';
  if (cleaned.length > 80) cleaned = cleaned.slice(0, 80).trim();
  return cleaned || 'member';
}

export function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return text.slice(0, limit);
}

export function filesFor(snapshot: MessageSnapshot, indexes: readonly number[]): NamedFile[] {
  const files: NamedFile[] = [];
  for (const index of indexes) {
    const attachment = snapshot.attachments[index];
    if (!attachment?.url) continue;
    const base = attachment.name?.trim() || 'file';
    const name = attachment.spoiler && !base.startsWith('SPOILER_') ? `SPOILER_${base}` : base;
    files.push({ url: attachment.url, name: clip(name, 256) });
  }
  return files;
}

function fallbackDescription(content: string, includeContent: boolean, fileCount: number): string {
  if (includeContent && content.trim()) return fitText(content.trim(), DISCORD_EMBED_DESCRIPTION_LIMIT);
  if (fileCount > 0) return '(첨부 파일)';
  if (includeContent) return '(내용 없음)';
  return '(첨부 파일)';
}

export function buildPayload(input: {
  content: string;
  includeContent: boolean;
  authorName: string;
  avatarURL: string;
  files: NamedFile[];
  guildId: string;
  sourceChannelId: string;
}): OutboundPayload {
  const source = sourceLine(input.guildId, input.sourceChannelId);
  const body = input.includeContent ? input.content : '';
  const authorName = input.authorName.trim() || 'member';
  const avatarURL = input.avatarURL.trim();
  return {
    content: composeContent(body, source),
    username: sanitizeWebhookUsername(authorName),
    avatarURL,
    files: input.files,
    fallback: {
      authorName: clip(authorName, 256),
      ...(avatarURL ? { authorIconURL: avatarURL } : {}),
      description: fallbackDescription(input.content, input.includeContent, input.files.length),
      sourceChannelId: input.sourceChannelId,
      jumpUrl: sourceUrl(input.guildId, input.sourceChannelId),
      color: FALLBACK_COLOR,
    },
  };
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }
  return batches;
}

export function expandDeliveries(input: {
  snapshot: MessageSnapshot;
  plan: RoutePlan;
  authorName: string;
  avatarURL: string;
  guildId: string;
  sourceChannelId: string;
}): WorkItem[] {
  const items: WorkItem[] = [];
  for (const delivery of input.plan.deliveries) {
    const files = filesFor(input.snapshot, delivery.attachmentIndexes);
    const batches = files.length > 0 ? chunk(files, DISCORD_ATTACHMENT_BATCH) : [[]];
    batches.forEach((batch, index) => {
      items.push({
        channelId: delivery.channelId,
        payload: buildPayload({
          content: input.snapshot.content,
          includeContent: delivery.includeContent && index === 0,
          authorName: input.authorName,
          avatarURL: input.avatarURL,
          files: batch,
          guildId: input.guildId,
          sourceChannelId: input.sourceChannelId,
        }),
      });
    });
  }
  return items;
}
