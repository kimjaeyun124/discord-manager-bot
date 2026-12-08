import { DriveUploadQueue, type DriveUploader } from './drive-queue.js';
import {
  DRIVE_TYPE_FOLDERS,
  buildDriveDescription,
  buildDriveFileName,
  yearMonthFolder,
  type DriveUploadJob,
} from './drive.js';
import { formatDriveNote, type DeliverySource } from './format.js';
import { logger, publicError } from './logger.js';
import { DRIVE_UPLOAD_TYPES, type DriveUploadType } from './types.js';

export interface RepostedFile {
  url: string;
  contentType?: string | null;
  size?: number;
}

export interface DriveBackupContext {
  authorName: string;
  sourceChannelId: string;
  sourceChannelName?: string;
  jumpUrl: string;
  messageId: string;
  createdAt: Date;
  uploadTypes: readonly DriveUploadType[];
}

export interface DriveBackupTarget {
  sources: readonly DeliverySource[];
  /** Attachment URLs copied from the repost, in the same order as `sources`. */
  reposted?: readonly RepostedFile[];
  appendNote: (note: string) => Promise<void>;
}

export interface DriveBackupScheduler {
  schedule(targets: readonly DriveBackupTarget[], context: DriveBackupContext): Promise<void>;
}

function isUploadType(value: string): value is DriveUploadType {
  return (DRIVE_UPLOAD_TYPES as readonly string[]).includes(value);
}

export function withRepostedFiles(sources: readonly DeliverySource[], reposted: readonly RepostedFile[]): DeliverySource[] {
  let attached = 0;
  return sources.map((source) => {
    // Oversized files were not uploaded to Discord, so the repost has no fresh URL for them.
    if (source.oversized) return source;
    const fresh = reposted[attached];
    attached += 1;
    if (!fresh?.url) return source;
    const mime = fresh.contentType?.split(';')[0]?.trim().toLowerCase();
    return {
      ...source,
      url: fresh.url,
      ...(mime ? { mimeType: mime } : {}),
      ...(typeof fresh.size === 'number' && fresh.size >= 0 ? { size: fresh.size } : {}),
    };
  });
}

export function selectDriveSources(
  sources: readonly DeliverySource[],
  reposted: readonly RepostedFile[],
  uploadTypes: readonly DriveUploadType[],
): DeliverySource[] {
  const allowed = new Set<string>(uploadTypes);
  return withRepostedFiles(sources, reposted).filter(
    (source) => isUploadType(source.routeType) && allowed.has(source.routeType) && source.url.trim().length > 0,
  );
}

export function createDriveBackup(options: {
  client: DriveUploader;
  concurrency?: number;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  log?: (level: 'info' | 'warn', message: string, fields?: Record<string, unknown>) => void;
}): DriveBackupScheduler {
  const queue = new DriveUploadQueue(options.client, {
    concurrency: options.concurrency ?? 2,
    maxAttempts: options.maxAttempts ?? 3,
    sleep:
      options.sleep ??
      ((ms) => new Promise((resolve) => {
        setTimeout(resolve, ms);
      })),
    random: options.random ?? Math.random,
  });
  const log =
    options.log ??
    ((level, message, fields) => {
      logger[level](message, fields);
    });

  const enqueue = (targets: readonly DriveBackupTarget[], context: DriveBackupContext): Promise<void> => {
    const batches = targets.flatMap((target) => {
      const sources = selectDriveSources(target.sources, target.reposted ?? [], context.uploadTypes);
      if (sources.length === 0) return [];
      const description = buildDriveDescription(context);
      const month = yearMonthFolder(context.createdAt);
      const jobs: DriveUploadJob[] = [];
      for (const source of sources) {
        if (!isUploadType(source.routeType)) continue;
        jobs.push({
          filename: buildDriveFileName(source.name, context.messageId, source.index),
          originalName: source.name,
          mimeType: source.mimeType || 'application/octet-stream',
          description,
          folders: [DRIVE_TYPE_FOLDERS[source.routeType], month],
          url: source.url,
          ...(source.size !== undefined ? { size: source.size } : {}),
        });
      }
      if (jobs.length === 0) return [];
      return [{ jobs, appendNote: target.appendNote }];
    });
    if (batches.length === 0) return Promise.resolve();
    return runBatches(batches, queue, log, context).catch((error: unknown) => {
      log('warn', 'drive backup failed', { messageId: context.messageId, err: publicError(error) });
    });
  };

  return {
    schedule(targets, context) {
      try {
        return enqueue(targets, context);
      } catch (error) {
        log('warn', 'drive backup failed', { messageId: context.messageId, err: publicError(error) });
        return Promise.resolve();
      }
    },
  };
}

async function runBatches(
  batches: Array<{ jobs: DriveUploadJob[]; appendNote: (note: string) => Promise<void> }>,
  queue: DriveUploadQueue,
  log: (level: 'info' | 'warn', message: string, fields?: Record<string, unknown>) => void,
  context: DriveBackupContext,
): Promise<void> {
  await Promise.all(
    batches.map(async (batch) => {
      const settled = await Promise.all(
        batch.jobs.map(async (job) => {
          try {
            const stored = await queue.enqueue(job);
            return { name: job.originalName, url: stored.webViewLink };
          } catch (error) {
            log('warn', 'drive upload failed', {
              messageId: context.messageId,
              file: job.originalName.slice(0, 200),
              err: publicError(error),
            });
            return null;
          }
        }),
      );
      const links = settled.filter((link): link is { name: string; url: string } => link !== null);
      if (links.length === 0) return;
      try {
        await batch.appendNote(formatDriveNote(links));
        log('info', 'drive backup saved', { messageId: context.messageId, files: links.length });
      } catch (error) {
        log('warn', 'failed to add drive links to the repost', {
          messageId: context.messageId,
          err: publicError(error),
        });
      }
    }),
  );
}
