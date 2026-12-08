import { scrubSecrets } from './logger.js';

const MAX_NOTE = 1800;
const MAX_QUEUED = 10;

/**
 * Sends scrubbed error lines to a Discord channel. Off when `channelId` is empty.
 * A send failure is not reported again, and a burst past the queue cap is dropped.
 */
export function createErrorNotifier(input: {
  channelId: string;
  send: (channelId: string, content: string) => Promise<void>;
  onSendError?: (error: unknown) => void;
}): (line: string) => void {
  if (!input.channelId) return () => undefined;
  let tail: Promise<void> = Promise.resolve();
  let queued = 0;

  return (line: string) => {
    if (queued >= MAX_QUEUED) return;
    const content = scrubSecrets(line).slice(0, MAX_NOTE);
    if (!content) return;
    queued += 1;
    tail = tail
      .then(() => input.send(input.channelId, content))
      .catch((error: unknown) => {
        input.onSendError?.(error);
      })
      .finally(() => {
        queued -= 1;
      });
  };
}
