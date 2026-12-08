import type { WorkItem } from './format.js';
import { logger } from './logger.js';

export interface SentAttachment {
  url: string;
  contentType?: string | null;
  size?: number;
}

export interface SentHandle {
  id: string;
  remove: () => Promise<void>;
  appendDriveNote?: (note: string) => Promise<void>;
  files?: SentAttachment[];
}

export interface DeliveryClient {
  send(item: WorkItem): Promise<SentHandle>;
  deleteOriginal(): Promise<void>;
}

export type ExecuteStatus = 'skipped' | 'deleted' | 'kept';

/**
 * Send every item, then delete the source message when requested.
 * If any step fails, delete the copies that already went out and leave the original.
 */
export async function executeRoute(input: {
  items: WorkItem[];
  deleteOriginal: boolean;
  client: DeliveryClient;
}): Promise<ExecuteStatus> {
  if (input.items.length === 0) return 'skipped';

  const sent: SentHandle[] = [];
  try {
    for (const item of input.items) {
      sent.push(await input.client.send(item));
    }
    if (input.deleteOriginal) {
      await input.client.deleteOriginal();
      return 'deleted';
    }
    return 'kept';
  } catch (error) {
    for (const handle of [...sent].reverse()) {
      try {
        await handle.remove();
      } catch (rollbackError) {
        logger.error('failed to remove a repost during rollback', {
          messageId: handle.id,
          err: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
        });
      }
    }
    throw error;
  }
}
