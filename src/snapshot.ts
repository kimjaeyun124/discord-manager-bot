import type { AttachmentInfo, EmbedInfo, MessageSnapshot } from './types.js';

export interface RawAttachment {
  contentType?: string | null;
  name?: string | null;
  url: string;
  spoiler?: boolean;
}

export interface RawEmbed {
  type?: string | null;
  video?: { url?: string | null } | null;
}

export function toSnapshot(message: {
  content?: string | null;
  attachments: Iterable<RawAttachment>;
  embeds: Iterable<RawEmbed>;
}): MessageSnapshot {
  const attachments: AttachmentInfo[] = [];
  for (const attachment of message.attachments) {
    attachments.push({
      contentType: attachment.contentType,
      name: attachment.name,
      url: attachment.url,
      spoiler: attachment.spoiler,
    });
  }

  const embeds: EmbedInfo[] = [];
  for (const embed of message.embeds) {
    embeds.push({
      type: embed.type,
      videoUrl: embed.video?.url ?? null,
    });
  }

  return {
    content: message.content ?? '',
    attachments,
    embeds,
  };
}
