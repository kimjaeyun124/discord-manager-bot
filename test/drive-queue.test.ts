import { describe, expect, it } from 'vitest';

import { DriveError, type DriveUploadJob } from '../src/drive.js';
import { DriveUploadQueue } from '../src/drive-queue.js';

function job(filename: string): DriveUploadJob {
  return {
    filename,
    originalName: filename,
    mimeType: 'application/pdf',
    description: '업로더: Mina',
    folders: ['파일', '2026-12'],
    url: `https://cdn.example/${filename}`,
    size: 4,
  };
}

const link = (filename: string) => ({
  id: filename,
  name: filename,
  webViewLink: `https://drive.google.com/file/d/${filename}/view`,
});

describe('DriveUploadQueue', () => {
  it('limits how many uploads run at once', async () => {
    const resolvers: Array<() => void> = [];
    let active = 0;
    let max = 0;
    const queue = new DriveUploadQueue(
      {
        uploadFromUrl: (item) => {
          active += 1;
          max = Math.max(max, active);
          return new Promise((resolve) => {
            resolvers.push(() => {
              active -= 1;
              resolve(link(item.filename));
            });
          });
        },
      },
      { concurrency: 2, maxAttempts: 3, sleep: () => Promise.resolve(), random: () => 0 },
    );
    const pending = Promise.all([queue.enqueue(job('a')), queue.enqueue(job('b')), queue.enqueue(job('c'))]);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    expect(active).toBe(2);
    expect(resolvers).toHaveLength(2);
    resolvers[0]?.();
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    expect(active).toBe(2);
    expect(max).toBe(2);
    resolvers[1]?.();
    resolvers[2]?.();
    await pending;
    expect(active).toBe(0);
  });

  it('retries retryable errors with backoff and stops on a hard failure', async () => {
    const delays: number[] = [];
    let calls = 0;
    const queue = new DriveUploadQueue(
      {
        uploadFromUrl: () => {
          calls += 1;
          if (calls < 3) throw new DriveError('temporary', true, 503);
          return Promise.resolve(link('a'));
        },
      },
      {
        concurrency: 1,
        maxAttempts: 3,
        sleep: (ms) => {
          delays.push(ms);
          return Promise.resolve();
        },
        random: () => 0,
      },
    );
    await expect(queue.enqueue(job('a'))).resolves.toMatchObject({ id: 'a' });
    expect(calls).toBe(3);
    expect(delays).toEqual([1000, 2000]);

    let forbidden = 0;
    const once = new DriveUploadQueue(
      {
        uploadFromUrl: () => {
          forbidden += 1;
          throw new DriveError('drive request failed (403): forbidden', false, 403);
        },
      },
      { concurrency: 1, maxAttempts: 3, sleep: () => Promise.resolve(), random: () => 0 },
    );
    await expect(once.enqueue(job('b'))).rejects.toThrow(/403/);
    expect(forbidden).toBe(1);

    const waits: number[] = [];
    let rated = 0;
    const limited = new DriveUploadQueue(
      {
        uploadFromUrl: () => {
          rated += 1;
          if (rated === 1) throw new DriveError('slow down', true, 429, 120_000);
          return Promise.resolve(link('c'));
        },
      },
      {
        concurrency: 1,
        maxAttempts: 3,
        sleep: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
        random: () => 0,
      },
    );
    await limited.enqueue(job('c'));
    expect(waits).toEqual([60_000]);
  });

  it('scrubs secrets from a retried network error', async () => {
    const queue = new DriveUploadQueue(
      {
        uploadFromUrl: () => Promise.reject(new Error('Bearer ya29.super-secret')),
      },
      { concurrency: 1, maxAttempts: 2, sleep: () => Promise.resolve(), random: () => 0 },
    );
    await expect(queue.enqueue(job('a'))).rejects.toThrow('[redacted]');
    await expect(queue.enqueue(job('a'))).rejects.not.toThrow(/ya29/);
  });
});
