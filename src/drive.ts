import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { scrubSecrets } from './logger.js';
import type { DriveUploadType } from './types.js';

/** Narrowest Drive scope that can create files. It only sees files this app creates. */
export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DEFAULT_DRIVE_ROOT_NAME = 'Discord Manager Bot';
/** Google requires resumable chunks to be multiples of 256 KiB, except the final chunk. */
export const DRIVE_CHUNK_SIZE = 256 * 1024;

export const DRIVE_TYPE_FOLDERS: Record<DriveUploadType, string> = {
  image: '이미지',
  video: '영상',
  file: '파일',
};

export interface DriveUploadJob {
  filename: string;
  originalName: string;
  mimeType: string;
  description: string;
  folders: readonly string[];
  url: string;
  size?: number;
}

export interface DriveStoredFile {
  id: string;
  name: string;
  webViewLink: string;
}

export class DriveError extends Error {
  readonly retryable: boolean;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(message: string, retryable: boolean, status?: number, retryAfterMs?: number) {
    super(scrubSecrets(message).slice(0, 300));
    this.name = 'DriveError';
    this.retryable = retryable;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

type DriveFetch = (input: string, init?: RequestInit & { duplex?: 'half' }) => Promise<Response>;

export interface GoogleDriveClientOptions {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  folderId: string;
  fetchImpl?: DriveFetch;
  now?: () => number;
  rootFolderName?: string;
  /** Test hook. Production uses 256 KiB so Google accepts every chunk but the last. */
  chunkSize?: number;
}

interface OpenedBody {
  stream: ReadableStream<Uint8Array>;
  size?: number;
  cleanup: () => Promise<void>;
}

export function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function yearMonthFolder(date: Date, timeZone = 'Asia/Seoul'): string {
  const when = Number.isNaN(date.getTime()) ? new Date() : date;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(when);
  const year = parts.find((part) => part.type === 'year')?.value ?? '0000';
  const month = parts.find((part) => part.type === 'month')?.value ?? '01';
  return `${year}-${month}`;
}

function oneLine(value: string): string {
  return value.replace(/[\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function buildDriveDescription(input: {
  authorName: string;
  sourceChannelId: string;
  sourceChannelName?: string;
  jumpUrl: string;
}): string {
  const author = oneLine(input.authorName).slice(0, 80) || 'member';
  const channelName = input.sourceChannelName ? oneLine(input.sourceChannelName).slice(0, 100) : '';
  const channelId = oneLine(input.sourceChannelId);
  const channel = channelName ? `${channelName} (${channelId})` : channelId;
  const jump = oneLine(input.jumpUrl);
  return [`업로더: ${author}`, `출처 채널: ${channel}`, `점프: ${jump}`].join('\n').slice(0, 1000);
}

const DRIVE_NAME_LIMIT = 180;

function safeDriveChars(value: string): string {
  let cleaned = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    cleaned += code < 32 || '/\\?%*:|"<>'.includes(char) ? '_' : char;
  }
  return cleaned;
}

export function buildDriveFileName(original: string, messageId: string, index: number): string {
  const cleaned = safeDriveChars(original || 'file')
    .replace(/^SPOILER_/i, '')
    .replace(/\s+/g, ' ')
    .trim() || 'file';
  const dot = cleaned.lastIndexOf('.');
  const hasExt = dot > 0 && cleaned.length - dot <= 16;
  const stem = hasExt ? cleaned.slice(0, dot) : cleaned;
  const ext = hasExt ? cleaned.slice(dot) : '';
  const suffix = `-${messageId}-${index}`;
  const room = Math.max(1, DRIVE_NAME_LIMIT - suffix.length - ext.length);
  const trimmed = stem.slice(0, room).trim() || 'file';
  return `${trimmed}${suffix}${ext}`;
}

function viewLink(id: string): string {
  return `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`;
}

function stringField(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== 'object' || !(key in value)) return undefined;
  const inner = (value as Record<string, unknown>)[key];
  return typeof inner === 'string' && inner ? inner : undefined;
}

function oauthErrorCode(payload: unknown): string | undefined {
  const code = stringField(payload, 'error');
  if (!code || code.length >= 40 || !/^[a-z0-9_]+$/i.test(code)) return undefined;
  return code;
}

function googleDetail(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return '';
  const error = (payload as { error?: unknown }).error;
  if (typeof error === 'string') return oauthErrorCode(payload) ?? '';
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return '';
}

function googleMessage(payload: unknown, status: number): string {
  const detail = scrubSecrets(googleDetail(payload)).slice(0, 200);
  return detail ? `drive request failed (${status}): ${detail}` : `drive request failed (${status})`;
}

function retryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(Math.round(seconds * 1000), 60_000);
}

function concatBytes(left: Uint8Array<ArrayBufferLike>, right: Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBufferLike> {
  const merged = new Uint8Array(left.byteLength + right.byteLength);
  if (left.byteLength > 0) merged.set(left, 0);
  if (right.byteLength > 0) merged.set(right, left.byteLength);
  return merged;
}

async function spoolStream(stream: ReadableStream<Uint8Array>): Promise<OpenedBody & { size: number }> {
  const filePath = path.join(tmpdir(), `discord-manager-drive-${randomBytes(8).toString('hex')}`);
  const cleanup = async (): Promise<void> => {
    await unlink(filePath).catch(() => undefined);
  };
  try {
    const nodeStream = Readable.fromWeb(stream as import('node:stream/web').ReadableStream);
    await pipeline(nodeStream, createWriteStream(filePath));
    const info = await stat(filePath);
    const body = Readable.toWeb(createReadStream(filePath, { highWaterMark: DRIVE_CHUNK_SIZE })) as ReadableStream<Uint8Array>;
    return { stream: body, size: info.size, cleanup };
  } catch (error) {
    await cleanup();
    if (error instanceof DriveError) throw error;
    throw new DriveError('attachment download failed', true);
  }
}

export class GoogleDriveClient {
  private token = '';
  private tokenExpiresAt = 0;
  private refreshing: Promise<string> | null = null;
  private readonly folderIds = new Map<string, string>();
  private readonly folderLocks = new Map<string, Promise<string>>();
  private resolvedRoot: Promise<string> | null = null;
  private readonly fetchImpl: DriveFetch;
  private readonly now: () => number;
  private readonly rootFolderName: string;
  private readonly chunkSize: number;

  constructor(private readonly options: GoogleDriveClientOptions) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? Date.now;
    this.rootFolderName = options.rootFolderName?.trim() || DEFAULT_DRIVE_ROOT_NAME;
    this.chunkSize = options.chunkSize && options.chunkSize > 0 ? options.chunkSize : DRIVE_CHUNK_SIZE;
  }

  async uploadFromUrl(job: DriveUploadJob): Promise<DriveStoredFile> {
    const parent = await this.ensurePath(job.folders);
    const existing = await this.findByName(parent, job.filename);
    if (existing) return existing;
    const downloaded = await this.download(job.url, job.size);
    try {
      return await this.sendFile(parent, job, downloaded);
    } finally {
      await downloaded.cleanup();
    }
  }

  private async rootFolder(): Promise<string> {
    const configured = this.options.folderId.trim();
    if (configured) return configured;
    if (!this.resolvedRoot) {
      this.resolvedRoot = this.ensureChild('root', this.rootFolderName).catch((error: unknown) => {
        this.resolvedRoot = null;
        throw error;
      });
    }
    return this.resolvedRoot;
  }

  private async ensurePath(folders: readonly string[]): Promise<string> {
    let parent = await this.rootFolder();
    for (const name of folders) {
      parent = await this.ensureChild(parent, name);
    }
    return parent;
  }

  private ensureChild(parentId: string, name: string): Promise<string> {
    const key = `${parentId}/${name}`;
    const cached = this.folderIds.get(key);
    if (cached) return Promise.resolve(cached);
    const pending = this.folderLocks.get(key);
    if (pending) return pending;
    const created = this.findOrCreateFolder(parentId, name)
      .then((id) => {
        this.folderIds.set(key, id);
        return id;
      })
      .finally(() => {
        this.folderLocks.delete(key);
      });
    this.folderLocks.set(key, created);
    return created;
  }

  private async findOrCreateFolder(parentId: string, name: string): Promise<string> {
    const query = [
      "mimeType = 'application/vnd.google-apps.folder'",
      `name = '${escapeDriveQuery(name)}'`,
      `'${escapeDriveQuery(parentId)}' in parents`,
      'trashed = false',
    ].join(' and ');
    const existing = await this.listFiles(query);
    const found = existing[0];
    if (found) return found.id;
    return this.createFolder(parentId, name);
  }

  private async findByName(parentId: string, name: string): Promise<DriveStoredFile | null> {
    const query = [
      `name = '${escapeDriveQuery(name)}'`,
      `'${escapeDriveQuery(parentId)}' in parents`,
      "mimeType != 'application/vnd.google-apps.folder'",
      'trashed = false',
    ].join(' and ');
    const existing = await this.listFiles(query);
    const found = existing[0];
    if (!found) return null;
    return {
      id: found.id,
      name: found.name,
      webViewLink: found.webViewLink ?? viewLink(found.id),
    };
  }

  private async sendFile(parentId: string, job: DriveUploadJob, downloaded: OpenedBody): Promise<DriveStoredFile> {
    let stream = downloaded.stream;
    let size = downloaded.size;
    let cleanup = async (): Promise<void> => undefined;
    if (size === undefined) {
      const spooled = await spoolStream(downloaded.stream);
      stream = spooled.stream;
      size = spooled.size;
      cleanup = spooled.cleanup;
    }
    try {
      const location = await this.openSession(parentId, job, size);
      return await this.putInChunks(location, job.mimeType, stream, size, job.filename);
    } finally {
      await cleanup();
    }
  }

  private accessToken(): Promise<string> {
    if (this.token && this.now() < this.tokenExpiresAt - 60_000) return Promise.resolve(this.token);
    if (!this.refreshing) {
      this.refreshing = this.refresh().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  private async refresh(): Promise<string> {
    const body = new URLSearchParams({
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
      refresh_token: this.options.refreshToken,
      grant_type: 'refresh_token',
    });
    let response: Response;
    try {
      response = await this.fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
    } catch {
      throw new DriveError('drive token request failed', true);
    }
    let payload: unknown = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    if (!response.ok) {
      const code = oauthErrorCode(payload);
      const retryable = response.status === 429 || response.status >= 500;
      throw new DriveError(code ? `drive authorization failed (${code})` : 'drive authorization failed', retryable, response.status);
    }
    const accessToken = stringField(payload, 'access_token');
    if (!accessToken) throw new DriveError('drive authorization failed', false);
    const expiresRaw =
      payload && typeof payload === 'object' && 'expires_in' in payload
        ? (payload as { expires_in?: unknown }).expires_in
        : undefined;
    const expiresIn = typeof expiresRaw === 'number' && expiresRaw > 0 ? expiresRaw : 3600;
    this.token = accessToken;
    this.tokenExpiresAt = this.now() + expiresIn * 1000;
    return accessToken;
  }

  private async authorized(url: URL | string, init: RequestInit, allowRefresh = true): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${await this.accessToken()}`);
    let response: Response;
    try {
      response = await this.fetchImpl(String(url), { ...init, headers });
    } catch {
      throw new DriveError('drive request failed', true);
    }
    if (response.status === 401 && allowRefresh) {
      await response.body?.cancel();
      this.token = '';
      this.tokenExpiresAt = 0;
      return this.authorized(url, init, false);
    }
    if (!response.ok) throw await this.failure(response);
    return response;
  }

  private async failure(response: Response): Promise<DriveError> {
    let payload: unknown = {};
    try {
      const text = await response.text();
      payload = text ? (JSON.parse(text) as unknown) : {};
    } catch {
      payload = {};
    }
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    return new DriveError(googleMessage(payload, response.status), retryable, response.status, retryAfterMs(response.headers.get('retry-after')));
  }

  private async readJson(response: Response): Promise<unknown> {
    const text = await response.text();
    if (!text) return {};
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new DriveError('drive response was not valid JSON', true);
    }
  }

  private async listFiles(query: string): Promise<Array<{ id: string; name: string; webViewLink?: string }>> {
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set('q', query);
    url.searchParams.set('fields', 'files(id,name,webViewLink)');
    url.searchParams.set('pageSize', '10');
    url.searchParams.set('spaces', 'drive');
    const response = await this.authorized(url, { method: 'GET' });
    const payload = await this.readJson(response);
    if (!payload || typeof payload !== 'object' || !('files' in payload)) return [];
    const entries = (payload as { files?: unknown }).files;
    if (!Array.isArray(entries)) return [];
    const files: Array<{ id: string; name: string; webViewLink?: string }> = [];
    for (const entry of entries) {
      const id = stringField(entry, 'id');
      const name = stringField(entry, 'name');
      if (!id || !name) continue;
      const webViewLink = stringField(entry, 'webViewLink');
      files.push(webViewLink ? { id, name, webViewLink } : { id, name });
    }
    return files;
  }

  private async createFolder(parentId: string, name: string): Promise<string> {
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set('fields', 'id');
    const response = await this.authorized(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        name,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId],
      }),
    });
    const id = stringField(await this.readJson(response), 'id');
    if (!id) throw new DriveError('drive folder id missing', true);
    return id;
  }

  private async openSession(parentId: string, job: DriveUploadJob, size: number): Promise<string> {
    const url = new URL('https://www.googleapis.com/upload/drive/v3/files');
    url.searchParams.set('uploadType', 'resumable');
    url.searchParams.set('fields', 'id,name,webViewLink');
    const response = await this.authorized(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': job.mimeType,
        'X-Upload-Content-Length': String(size),
      },
      body: JSON.stringify({
        name: job.filename,
        mimeType: job.mimeType,
        description: job.description,
        parents: [parentId],
      }),
    });
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) throw new DriveError('drive upload location missing', true);
    return location;
  }

  private async putInChunks(
    location: string,
    mimeType: string,
    stream: ReadableStream<Uint8Array>,
    size: number,
    fallbackName: string,
  ): Promise<DriveStoredFile> {
    if (size === 0) {
      const response = await this.putRange(location, mimeType, new Uint8Array(0), 0, 0, 0);
      if (response.status !== 200 && response.status !== 201) throw await this.failure(response);
      return this.parseStored(response, fallbackName);
    }

    const reader = stream.getReader();
    let pending: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
    let offset = 0;
    try {
      while (offset < size) {
        const want = Math.min(this.chunkSize, size - offset);
        while (pending.byteLength < want) {
          const next = await reader.read();
          if (next.done) break;
          if (next.value.byteLength > 0) pending = concatBytes(pending, next.value);
        }
        if (pending.byteLength < want) throw new DriveError('attachment download ended early', true);
        const chunk = pending.slice(0, want);
        pending = pending.subarray(want);
        const end = offset + want;
        const response = await this.putRange(location, mimeType, chunk, offset, end, size);
        offset = end;
        if (offset < size) {
          if (response.status !== 308) throw await this.failure(response);
          await response.body?.cancel();
          continue;
        }
        if (response.status !== 200 && response.status !== 201) throw await this.failure(response);
        return this.parseStored(response, fallbackName);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    throw new DriveError('drive upload failed', true);
  }

  private async putRange(
    location: string,
    mimeType: string,
    bytes: Uint8Array<ArrayBufferLike>,
    start: number,
    end: number,
    total: number,
  ): Promise<Response> {
    const range = total === 0 ? 'bytes */0' : `bytes ${start}-${end - 1}/${total}`;
    try {
      return await this.fetchImpl(location, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${await this.accessToken()}`,
          'Content-Type': mimeType,
          'Content-Length': String(bytes.byteLength),
          'Content-Range': range,
        },
        body: bytes,
      });
    } catch {
      throw new DriveError('drive upload failed', true);
    }
  }

  private async parseStored(response: Response, fallbackName: string): Promise<DriveStoredFile> {
    const payload = await this.readJson(response);
    const id = stringField(payload, 'id');
    if (!id) throw new DriveError('drive file id missing', true);
    return {
      id,
      name: stringField(payload, 'name') ?? fallbackName,
      webViewLink: stringField(payload, 'webViewLink') ?? viewLink(id),
    };
  }

  private async download(url: string, hintedSize?: number): Promise<OpenedBody> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(120_000) });
    } catch {
      throw new DriveError('attachment download failed', true);
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
      throw new DriveError(`attachment download failed (${response.status})`, retryable, response.status);
    }
    const header = response.headers.get('content-length');
    const parsed = header === null || header.trim() === '' ? Number.NaN : Number(header);
    const size = Number.isFinite(parsed) && parsed >= 0 ? parsed : hintedSize;
    return {
      stream: response.body,
      ...(size !== undefined ? { size } : {}),
      cleanup: async () => undefined,
    };
  }
}
