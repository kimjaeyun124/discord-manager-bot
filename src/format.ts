import type { ContentType, MessageSnapshot, RoutePlan } from './types.js';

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

export interface DeliverySource {
  index: number;
  routeType: ContentType;
  url: string;
  name: string;
  mimeType: string;
  size?: number;
  /** The file is larger than the guild upload cap, so the repost carries a link instead of bytes. */
  oversized?: boolean;
}

export interface WorkItem {
  channelId: string;
  payload: OutboundPayload;
  sources?: DeliverySource[];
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

export function messageJumpUrl(guildId: string, channelId: string, messageId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}

function safeLinkLabel(name: string): string {
  const cleaned = name.replace(/[[\]()]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 80) || 'file';
}

/** Links for files the guild cannot accept as uploads. Kept short enough to sit with the source line. */
export function formatOversizedNote(files: readonly { name: string; url: string }[], limit = 1500): string {
  if (files.length === 0) return '';
  const lines: string[] = [];
  for (const file of files) {
    const next = [...lines, `용량 초과: [${safeLinkLabel(file.name)}](${file.url})`];
    const omitted = files.length - next.length;
    const suffix = omitted > 0 ? `\n외 ${omitted}개` : '';
    if (`${next.join('\n')}${suffix}`.length > limit) break;
    lines.push(`용량 초과: [${safeLinkLabel(file.name)}](${file.url})`);
  }
  if (lines.length === 0) return fitText(`용량 초과: ${files[0]?.url ?? ''}`, limit);
  const omitted = files.length - lines.length;
  return omitted > 0 ? `${lines.join('\n')}\n외 ${omitted}개` : lines.join('\n');
}

/** One Discord line listing Drive links. Long lists drop labels, then extra links. */
export function formatDriveNote(links: readonly { name: string; url: string }[], limit = DISCORD_CONTENT_LIMIT): string {
  if (links.length === 0) return '';
  const labeled = `드라이브: ${links.map((link) => `[${safeLinkLabel(link.name)}](${link.url})`).join(' ')}`;
  if (labeled.length <= limit) return labeled;
  const urls = links.map((link) => link.url);
  const plain = `드라이브: ${urls.join(' ')}`;
  if (plain.length <= limit) return plain;

  const kept: string[] = [];
  for (const url of urls) {
    const next = [...kept, url];
    const omitted = urls.length - next.length;
    const suffix = omitted > 0 ? ` 외 ${omitted}개` : '';
    if (`드라이브: ${next.join(' ')}${suffix}`.length > limit) break;
    kept.push(url);
  }
  if (kept.length === 0) return fitText(`드라이브: ${urls[0] ?? ''}`, limit);
  const omitted = urls.length - kept.length;
  const suffix = omitted > 0 ? ` 외 ${omitted}개` : '';
  return `드라이브: ${kept.join(' ')}${suffix}`;
}

/**
 * Edit the repost when the note fits. Otherwise the caller sends a follow-up
 * so a long caption is not truncated to make room for a backup link.
 */
export function placeDriveNote(input: {
  content: string;
  note: string;
  canEdit: boolean;
  limit?: number;
}): { mode: 'edit' | 'follow-up'; content: string } {
  const limit = input.limit ?? DISCORD_CONTENT_LIMIT;
  const note = fitText(input.note.trim(), limit);
  if (!note) return { mode: 'follow-up', content: '' };
  if (!input.canEdit) return { mode: 'follow-up', content: note };
  const separator = input.content.trim() ? '\n' : '';
  const combined = `${input.content}${separator}${note}`;
  if (combined.length <= limit) return { mode: 'edit', content: combined };
  return { mode: 'follow-up', content: note };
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
  extraNote?: string;
}): OutboundPayload {
  const source = sourceLine(input.guildId, input.sourceChannelId);
  const note = input.extraNote?.trim() ?? '';
  const suffix = note ? `${source}\n${note}` : source;
  const body = input.includeContent ? input.content : '';
  const authorName = input.authorName.trim() || 'member';
  const avatarURL = input.avatarURL.trim();
  return {
    content: composeContent(body, suffix),
    username: sanitizeWebhookUsername(authorName),
    avatarURL,
    files: input.files,
    fallback: {
      authorName: clip(authorName, 256),
      ...(avatarURL ? { authorIconURL: avatarURL } : {}),
      description: fitText(
        [fallbackDescription(input.content, input.includeContent, input.files.length), note].filter(Boolean).join('\n\n'),
        DISCORD_EMBED_DESCRIPTION_LIMIT,
      ),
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

function sourceFor(snapshot: MessageSnapshot, index: number, routeType: ContentType): DeliverySource | null {
  const attachment = snapshot.attachments[index];
  if (!attachment?.url) return null;
  const mime = (attachment.contentType ?? '').split(';')[0]?.trim().toLowerCase() || 'application/octet-stream';
  const source: DeliverySource = {
    index,
    routeType,
    url: attachment.url,
    name: attachment.name?.trim() || 'file',
    mimeType: mime,
  };
  if (typeof attachment.size === 'number' && Number.isFinite(attachment.size) && attachment.size >= 0) {
    source.size = attachment.size;
  }
  return source;
}

export function expandDeliveries(input: {
  snapshot: MessageSnapshot;
  plan: RoutePlan;
  authorName: string;
  avatarURL: string;
  guildId: string;
  sourceChannelId: string;
  uploadLimitBytes?: number;
}): WorkItem[] {
  const items: WorkItem[] = [];
  for (const delivery of input.plan.deliveries) {
    const sources = delivery.attachmentIndexes.flatMap((index) => {
      const source = sourceFor(input.snapshot, index, delivery.type);
      if (!source) return [];
      const oversized =
        input.uploadLimitBytes !== undefined && source.size !== undefined && source.size > input.uploadLimitBytes;
      return [oversized ? { ...source, oversized: true } : source];
    });
    const batches = sources.length > 0 ? chunk(sources, DISCORD_ATTACHMENT_BATCH) : [[]];
    batches.forEach((batch, index) => {
      const sendable = batch.filter((source) => !source.oversized);
      const oversizedNote = formatOversizedNote(batch.filter((source) => source.oversized));
      items.push({
        channelId: delivery.channelId,
        sources: batch,
        payload: buildPayload({
          content: input.snapshot.content,
          includeContent: delivery.includeContent && index === 0,
          authorName: input.authorName,
          avatarURL: input.avatarURL,
          files: filesFor(
            input.snapshot,
            sendable.map((source) => source.index),
          ),
          guildId: input.guildId,
          sourceChannelId: input.sourceChannelId,
          ...(oversizedNote ? { extraNote: oversizedNote } : {}),
        }),
      });
    });
  }
  return items;
}
