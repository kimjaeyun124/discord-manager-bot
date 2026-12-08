import { describe, expect, it } from 'vitest';

import {
  classifyAttachment,
  classifyEmbeds,
  classifyMessage,
  extractUrls,
  shouldWaitForEmbed,
} from '../src/classify.js';
import { toSnapshot } from '../src/snapshot.js';
import { snap } from './fixtures.js';

describe('extractUrls', () => {
  it('reads http and https urls and strips wrapping punctuation', () => {
    expect(extractUrls('see (https://example.com/a). and <https://youtu.be/abcdefghijk>')).toEqual([
      'https://example.com/a',
      'https://youtu.be/abcdefghijk',
    ]);
  });

  it('ignores schemeless hosts', () => {
    expect(extractUrls('www.example.com is not a link')).toEqual([]);
  });
});

describe('classifyAttachment', () => {
  it('uses the mime type before the file name', () => {
    expect(classifyAttachment({ contentType: 'IMAGE/PNG; charset=binary', name: 'notes.txt' })).toBe('image');
    expect(classifyAttachment({ contentType: 'video/webm', name: 'clip.bin' })).toBe('video');
    expect(classifyAttachment({ contentType: 'audio/mpeg', name: 'song.mp3' })).toBe('file');
  });

  it('falls back to the extension when the mime type is generic or missing', () => {
    expect(classifyAttachment({ contentType: 'application/octet-stream', name: 'clip.MP4' })).toBe('video');
    expect(classifyAttachment({ contentType: null, name: 'photo.JPG' })).toBe('image');
    expect(classifyAttachment({ name: 'archive.tar.gz' })).toBe('file');
    expect(classifyAttachment({ contentType: 'application/pdf', name: 'spec.pdf' })).toBe('file');
  });
});

describe('classifyEmbeds', () => {
  it('treats gifv and direct video files as video, image embeds as image, and youtube previews as neither', () => {
    expect(classifyEmbeds([{ type: 'gifv' }])).toBe('video');
    expect(classifyEmbeds([{ type: 'video', videoUrl: 'https://cdn.example.com/clip.mp4?dl=1' }])).toBe('video');
    expect(classifyEmbeds([{ type: 'image' }])).toBe('image');
    expect(classifyEmbeds([{ type: 'video', videoUrl: 'https://www.youtube.com/embed/dQw4w9WgXcQ' }])).toBeNull();
    expect(classifyEmbeds([{ type: 'rich' }])).toBeNull();
  });

  it('prefers gifv over an image embed in the same message', () => {
    expect(classifyEmbeds([{ type: 'image' }, { type: 'gifv' }])).toBe('video');
  });
});

describe('classifyMessage', () => {
  it('classifies plain text', () => {
    expect(classifyMessage(snap({ content: '  hello  ' }))).toEqual([
      { type: 'text', attachmentIndexes: [], includeContent: true },
    ]);
  });

  it('classifies direct media urls by extension and page urls as links', () => {
    expect(classifyMessage(snap({ content: 'https://cdn.example.com/a.png?size=2' }))).toEqual([
      { type: 'image', attachmentIndexes: [], includeContent: true },
    ]);
    expect(classifyMessage(snap({ content: 'https://cdn.example.com/clip.mp4' }))[0]?.type).toBe('video');
    expect(
      classifyMessage(
        snap({ content: 'https://cdn.example.com/a.png https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
      )[0]?.type,
    ).toBe('link');
  });

  it('classifies a youtube url as a link', () => {
    const parts = classifyMessage(
      snap({
        content: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        embeds: [{ type: 'video', videoUrl: 'https://www.youtube.com/embed/dQw4w9WgXcQ' }],
      }),
    );
    expect(parts).toEqual([{ type: 'link', attachmentIndexes: [], includeContent: true }]);
  });

  it('classifies an image embed as an image', () => {
    expect(classifyMessage(snap({ content: 'https://cdn.example.com/a.png', embeds: [{ type: 'image' }] }))).toEqual([
      { type: 'image', attachmentIndexes: [], includeContent: true },
    ]);
    expect(classifyMessage(snap({ content: '', embeds: [{ type: 'image' }] }))[0]?.type).toBe('image');
  });

  it('keeps a tenor page as a link until the gifv embed arrives', () => {
    expect(classifyMessage(snap({ content: 'https://tenor.com/view/cat' }))[0]?.type).toBe('link');
    expect(classifyMessage(snap({ content: 'https://tenor.com/view/cat', embeds: [{ type: 'gifv' }] }))[0]?.type).toBe(
      'video',
    );
  });

  it('groups attachments by type and puts the body on the highest-priority part', () => {
    const parts = classifyMessage(
      snap({
        content: 'trip https://example.com/album',
        attachments: [
          { url: 'https://cdn.discordapp.com/a.png', contentType: 'image/png', name: 'a.png' },
          { url: 'https://cdn.discordapp.com/b.png', contentType: 'image/png', name: 'b.png' },
          { url: 'https://cdn.discordapp.com/c.mp4', contentType: 'video/mp4', name: 'c.mp4' },
          { url: 'https://cdn.discordapp.com/d.pdf', contentType: 'application/pdf', name: 'd.pdf' },
        ],
      }),
    );
    expect(parts).toEqual([
      { type: 'video', attachmentIndexes: [2], includeContent: true },
      { type: 'image', attachmentIndexes: [0, 1], includeContent: false },
      { type: 'file', attachmentIndexes: [3], includeContent: false },
    ]);
  });

  it('keeps a caption with images when there is no video', () => {
    const parts = classifyMessage(
      snap({
        content: 'notes',
        attachments: [
          { url: 'https://cdn.discordapp.com/a.png', name: 'a.png' },
          { url: 'https://cdn.discordapp.com/b.pdf', name: 'b.pdf' },
        ],
      }),
    );
    expect(parts).toEqual([
      { type: 'image', attachmentIndexes: [0], includeContent: true },
      { type: 'file', attachmentIndexes: [1], includeContent: false },
    ]);
  });

  it('does not turn a discord attachment url into a link', () => {
    const parts = classifyMessage(
      snap({
        content: '',
        attachments: [{ url: 'https://cdn.discordapp.com/attachments/1/2/spec.pdf', name: 'spec.pdf' }],
      }),
    );
    expect(parts.map((part) => part.type)).toEqual(['file']);
  });
});

describe('shouldWaitForEmbed', () => {
  it('waits only for page urls that do not already have an embed or attachment', () => {
    expect(shouldWaitForEmbed(snap({ content: 'https://tenor.com/view/cat' }), 1500)).toBe(true);
    expect(shouldWaitForEmbed(snap({ content: 'https://cdn.example.com/a.png' }), 1500)).toBe(false);
    expect(shouldWaitForEmbed(snap({ content: 'https://youtu.be/abcdefghijk' }), 0)).toBe(false);
    expect(
      shouldWaitForEmbed(
        snap({ content: 'https://youtu.be/abcdefghijk', embeds: [{ type: 'video', videoUrl: 'https://www.youtube.com/embed/x' }] }),
        1500,
      ),
    ).toBe(false);
  });
});

describe('toSnapshot', () => {
  it('copies attachment and embed fields the router needs', () => {
    const snapshot = toSnapshot({
      content: 'hi',
      attachments: [
        {
          contentType: 'image/gif',
          name: 'fun.gif',
          url: 'https://cdn.discordapp.com/fun.gif',
          spoiler: true,
          size: 12,
        },
      ],
      embeds: [{ type: 'image', video: null }],
    });
    expect(snapshot).toEqual({
      content: 'hi',
      attachments: [
        {
          contentType: 'image/gif',
          name: 'fun.gif',
          url: 'https://cdn.discordapp.com/fun.gif',
          spoiler: true,
          size: 12,
        },
      ],
      embeds: [{ type: 'image', videoUrl: null }],
    });
  });
});
