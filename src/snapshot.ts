import type { AttachmentInfo, EmbedInfo, MessageSnapshot } from './types.js';

export interface RawAttachment {
  contentType?: string | null;
  name?: string | null;
  url: string;
  spoiler?: boolean;
  size?: number | null;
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
    const copied: AttachmentInfo = {
      contentType: attachment.contentType,
      name: attachment.name,
      url: attachment.url,
      spoiler: attachment.spoiler,
    };
    if (typeof attachment.size === 'number' && Number.isFinite(attachment.size) && attachment.size >= 0) {
      copied.size = attachment.size;
    }
    attachments.push(copied);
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
