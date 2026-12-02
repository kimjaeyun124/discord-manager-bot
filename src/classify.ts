import { ROUTE_PRIORITY, type ContentPart, type ContentType, type EmbedInfo, type MessageSnapshot } from './types.js';

const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'svg',
  'avif',
  'heic',
  'heif',
  'jfif',
  'tif',
  'tiff',
  'ico',
]);

const VIDEO_EXTENSIONS = new Set([
  'mp4',
  'webm',
  'mov',
  'mkv',
  'avi',
  'm4v',
  'mpeg',
  'mpg',
  'wmv',
  'flv',
  'ogv',
  '3gp',
  'qt',
]);

const TRAILING_URL_PUNCTUATION = /[)\].,;!?'"。、，>]+$/u;

export type AttachmentKind = 'image' | 'video' | 'file';

export function fileExtension(name: string | null | undefined): string {
  if (!name) return '';
  const base = name.split(/[/\\]/).pop() ?? name;
  const withoutQuery = base.split('?')[0] ?? base;
  const dot = withoutQuery.lastIndexOf('.');
  if (dot <= 0 || dot === withoutQuery.length - 1) return '';
  return withoutQuery.slice(dot + 1).toLowerCase();
}

export function classifyAttachment(attachment: {
  contentType?: string | null;
  name?: string | null;
}): AttachmentKind {
  const mime = (attachment.contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  const extension = fileExtension(attachment.name);
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  return 'file';
}

export function extractUrls(content: string): string[] {
  const pattern = /https?:\/\/[^\s<>]+/gi;
  const urls: string[] = [];
  for (const match of content.matchAll(pattern)) {
    const raw = match[0] ?? '';
    const trimmed = raw.replace(TRAILING_URL_PUNCTUATION, '');
    if (trimmed.length > 'https://'.length) urls.push(trimmed);
  }
  return urls;
}

export function containsUrl(content: string): boolean {
  return extractUrls(content).length > 0;
}

/** Page URLs may gain a gifv or image embed. Direct file URLs are already classified. */
export function shouldWaitForEmbed(message: MessageSnapshot, embedWaitMs: number): boolean {
  if (embedWaitMs <= 0) return false;
  if (message.attachments.length > 0 || message.embeds.length > 0) return false;
  return classifyLinkTarget(message.content) === 'link';
}

function pathnameOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split('?')[0] ?? url;
  }
}

function isDirectVideoFile(url: string | null | undefined): boolean {
  if (!url) return false;
  return VIDEO_EXTENSIONS.has(fileExtension(pathnameOf(url)));
}

function urlKind(url: string): 'image' | 'video' | 'link' {
  const extension = fileExtension(pathnameOf(url));
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  return 'link';
}

/**
 * Direct image or video file URLs are that media type.
 * A normal page URL (including YouTube) makes the whole text a link.
 * Returns null when the text has no URL.
 */
export function classifyLinkTarget(content: string): 'image' | 'video' | 'link' | null {
  const urls = extractUrls(content);
  if (urls.length === 0) return null;
  const kinds = urls.map(urlKind);
  if (kinds.every((kind) => kind === 'image')) return 'image';
  if (kinds.every((kind) => kind === 'image' || kind === 'video') && kinds.includes('video')) return 'video';
  return 'link';
}

/**
 * Embeds are only consulted when the message has no attachments.
 * gifv (Tenor/Giphy) and a direct video-file embed count as video.
 * An image embed counts as image.
 * YouTube-style `type: video` previews are links, handled by URL detection.
 */
export function classifyEmbeds(embeds: readonly EmbedInfo[]): 'image' | 'video' | null {
  const types = embeds.map((embed) => (embed.type ?? '').toLowerCase());
  if (types.includes('gifv')) return 'video';
  if (embeds.some((embed) => (embed.type ?? '').toLowerCase() === 'video' && isDirectVideoFile(embed.videoUrl))) {
    return 'video';
  }
  if (types.includes('image')) return 'image';
  return null;
}

function withPrimary(parts: ContentPart[]): ContentPart[] {
  const primary = ROUTE_PRIORITY.find((type) => parts.some((part) => part.type === type));
  return parts.map((part) => ({ ...part, includeContent: part.type === primary }));
}

/**
 * Split attachments by type. The message body is not duplicated into a separate
 * link/text part when any attachment is present; it rides on the highest-priority part.
 * With no attachments, prefer a gifv embed, then direct file URLs, then other embeds, then plain text.
 */
export function classifyMessage(message: MessageSnapshot): ContentPart[] {
  const groups: Record<AttachmentKind, number[]> = { image: [], video: [], file: [] };
  message.attachments.forEach((attachment, index) => {
    groups[classifyAttachment(attachment)].push(index);
  });

  const parts: ContentPart[] = [];
  const attachmentOrder: readonly AttachmentKind[] = ['video', 'image', 'file'];
  for (const type of attachmentOrder) {
    const indexes = groups[type];
    if (indexes.length > 0) {
      parts.push({ type, attachmentIndexes: indexes, includeContent: false });
    }
  }

  if (parts.length === 0) {
    const embeds = message.embeds;
    const gifv = embeds.some((embed) => (embed.type ?? '').toLowerCase() === 'gifv');
    const type: ContentType = gifv
      ? 'video'
      : (classifyLinkTarget(message.content) ?? classifyEmbeds(embeds) ?? 'text');
    parts.push({ type, attachmentIndexes: [], includeContent: false });
  }

  return withPrimary(parts);
}
