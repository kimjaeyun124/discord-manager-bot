import { describe, expect, it } from 'vitest';

import { executeRoute, type SentHandle } from '../src/execute.js';
import type { WorkItem } from '../src/format.js';

function item(channelId: string): WorkItem {
  return {
    channelId,
    payload: {
      content: 'hello',
      username: 'Mina',
      avatarURL: '',
      files: [],
      fallback: {
        authorName: 'Mina',
        description: 'hello',
        sourceChannelId: '100000000000000002',
        jumpUrl: 'https://discord.com/channels/1/2',
        color: 1,
      },
    },
  };
}

describe('executeRoute', () => {
  it('skips an empty plan', async () => {
    const status = await executeRoute({
      items: [],
      deleteOriginal: true,
      client: {
        send: () => Promise.reject(new Error('should not send')),
        deleteOriginal: () => Promise.reject(new Error('should not delete')),
      },
    });
    expect(status).toBe('skipped');
  });

  it('deletes the original only after every send succeeds', async () => {
    const order: string[] = [];
    const status = await executeRoute({
      items: [item('a'), item('b')],
      deleteOriginal: true,
      client: {
        send: (work) => {
          order.push(`send:${work.channelId}`);
          return Promise.resolve({ id: work.channelId, remove: () => Promise.resolve() });
        },
        deleteOriginal: () => {
          order.push('delete');
          return Promise.resolve();
        },
      },
    });
    expect(status).toBe('deleted');
    expect(order).toEqual(['send:a', 'send:b', 'delete']);
  });

  it('keeps the original when deletion is disabled', async () => {
    let deleted = false;
    const status = await executeRoute({
      items: [item('a')],
      deleteOriginal: false,
      client: {
        send: () => Promise.resolve({ id: '1', remove: () => Promise.resolve() }),
        deleteOriginal: () => {
          deleted = true;
          return Promise.resolve();
        },
      },
    });
    expect(status).toBe('kept');
    expect(deleted).toBe(false);
  });

  it('rolls back earlier reposts when a later send fails', async () => {
    const removed: string[] = [];
    const handles = new Map<string, SentHandle>();
    await expect(
      executeRoute({
        items: [item('a'), item('b')],
        deleteOriginal: true,
        client: {
          send: (work) => {
            if (work.channelId === 'b') return Promise.reject(new Error('upload failed'));
            const handle = {
              id: 'sent-a',
              remove: () => {
                removed.push('sent-a');
                return Promise.resolve();
              },
            };
            handles.set(work.channelId, handle);
            return Promise.resolve(handle);
          },
          deleteOriginal: () => Promise.reject(new Error('should not delete')),
        },
      }),
    ).rejects.toThrow(/upload failed/);
    expect(removed).toEqual(['sent-a']);
  });

  it('rolls back reposts when deleting the original fails', async () => {
    const removed: string[] = [];
    await expect(
      executeRoute({
        items: [item('a')],
        deleteOriginal: true,
        client: {
          send: () =>
            Promise.resolve({
              id: 'sent-a',
              remove: () => {
                removed.push('sent-a');
                return Promise.resolve();
              },
            }),
          deleteOriginal: () => Promise.reject(new Error('missing permissions')),
        },
      }),
    ).rejects.toThrow(/missing permissions/);
    expect(removed).toEqual(['sent-a']);
  });

  it('still throws the original error when rollback fails', async () => {
    await expect(
      executeRoute({
        items: [item('a'), item('b')],
        deleteOriginal: true,
        client: {
          send: (work) => {
            if (work.channelId === 'b') return Promise.reject(new Error('upload failed'));
            return Promise.resolve({
              id: 'sent-a',
              remove: () => Promise.reject(new Error('cannot delete webhook message')),
            });
          },
          deleteOriginal: () => Promise.resolve(),
        },
      }),
    ).rejects.toThrow(/upload failed/);
  });
});
