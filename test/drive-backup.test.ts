import { describe, expect, it } from 'vitest';

import { createDriveBackup, selectDriveSources, type DriveBackupContext } from '../src/drive-backup.js';
import { DriveError, type DriveUploadJob } from '../src/drive.js';
import type { DeliverySource } from '../src/format.js';

function source(overrides: Partial<DeliverySource> = {}): DeliverySource {
  return {
    index: 0,
    routeType: 'file',
    url: 'https://cdn.example/original.pdf',
    name: 'notes.pdf',
    mimeType: 'application/pdf',
    size: 4,
    ...overrides,
  };
}

const context = (uploadTypes: DriveBackupContext['uploadTypes']): DriveBackupContext => ({
  authorName: 'Mina',
  sourceChannelId: '100000000000000002',
  sourceChannelName: '일반',
  jumpUrl: 'https://discord.com/channels/1/2/3',
  messageId: '100000000000000099',
  createdAt: new Date('2026-12-08T00:00:00.000Z'),
  uploadTypes,
});

describe('selectDriveSources', () => {
  it('keeps enabled types and prefers the repost URL', () => {
    const selected = selectDriveSources(
      [source(), source({ index: 1, routeType: 'image', name: 'a.png', mimeType: 'image/png', url: 'https://cdn.example/a.png' })],
      [{ url: 'https://cdn.example/repost.pdf', contentType: 'application/pdf', size: 9 }],
      ['file'],
    );
    expect(selected).toHaveLength(1);
    expect(selected[0]?.url).toBe('https://cdn.example/repost.pdf');
    expect(selected[0]?.name).toBe('notes.pdf');
    expect(selected[0]?.size).toBe(9);
    expect(selected[0]?.mimeType).toBe('application/pdf');
  });
});

describe('createDriveBackup', () => {
  it('does not reject when an upload fails, and still links the files that succeeded', async () => {
    const seen: DriveUploadJob[] = [];
    const notes: string[] = [];
    const logs: Array<{ level: string; message: string; fields?: Record<string, unknown> }> = [];
    const backup = createDriveBackup({
      maxAttempts: 1,
      sleep: () => Promise.resolve(),
      random: () => 0,
      log: (level, message, fields) => logs.push({ level, message, fields }),
      client: {
        uploadFromUrl: (job) => {
          seen.push(job);
          if (job.originalName === 'bad.pdf') return Promise.reject(new DriveError('Bearer ya29.super-secret', false, 403));
          return Promise.resolve({
            id: 'ok',
            name: job.filename,
            webViewLink: 'https://drive.google.com/file/d/ok/view',
          });
        },
      },
    });
    await expect(
      backup.schedule(
        [
          {
            sources: [source({ name: 'bad.pdf' }), source({ index: 1, name: 'good.pdf', url: 'https://cdn.example/good.pdf' })],
            appendNote: (note) => {
              notes.push(note);
              return Promise.resolve();
            },
          },
        ],
        context(['file']),
      ),
    ).resolves.toBeUndefined();
    expect(seen.map((item) => item.originalName)).toEqual(['bad.pdf', 'good.pdf']);
    expect(seen[0]?.folders).toEqual(['파일', '2026-12']);
    expect(seen[0]?.filename).toBe('bad-100000000000000099-0.pdf');
    expect(seen[0]?.description).toContain('업로더: Mina');
    expect(seen[0]?.description).toContain('점프: https://discord.com/channels/1/2/3');
    expect(notes).toEqual(['드라이브: [good.pdf](https://drive.google.com/file/d/ok/view)']);
    expect(logs.some((entry) => entry.level === 'warn' && entry.message === 'drive upload failed')).toBe(true);
    expect(JSON.stringify(logs)).not.toContain('ya29.super-secret');
  });

  it('skips types that are not enabled and returns before the upload finishes', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const events: string[] = [];
    const backup = createDriveBackup({
      sleep: () => Promise.resolve(),
      random: () => 0,
      log: () => undefined,
      client: {
        uploadFromUrl: () =>
          gate.then(() => {
            events.push('upload');
            return { id: '1', name: 'a', webViewLink: 'https://drive.google.com/file/d/1/view' };
          }),
      },
    });
    await backup.schedule(
      [{ sources: [source({ routeType: 'image', name: 'a.png' })], appendNote: () => Promise.resolve() }],
      context(['file']),
    );
    expect(events).toEqual([]);

    events.push('routed');
    let settled = false;
    const pending = backup
      .schedule([{ sources: [source()], appendNote: () => Promise.resolve() }], context(['file']))
      .then(() => {
        settled = true;
      });
    events.push('returned');
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(settled).toBe(false);
    expect(events).toEqual(['routed', 'returned']);
    release();
    await pending;
    expect(events).toEqual(['routed', 'returned', 'upload']);
  });

  it('logs a warning when the repost cannot be updated', async () => {
    const logs: string[] = [];
    const backup = createDriveBackup({
      maxAttempts: 1,
      sleep: () => Promise.resolve(),
      random: () => 0,
      log: (level, message) => logs.push(`${level}:${message}`),
      client: {
        uploadFromUrl: (item) =>
          Promise.resolve({ id: '1', name: item.filename, webViewLink: 'https://drive.google.com/file/d/1/view' }),
      },
    });
    await expect(
      backup.schedule(
        [
          {
            sources: [source()],
            appendNote: () => Promise.reject(new Error('edit failed')),
          },
        ],
        context(['file']),
      ),
    ).resolves.toBeUndefined();
    expect(logs).toContain('warn:failed to add drive links to the repost');
  });
});
