import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { describe, expect, it } from 'vitest';

import { DriveError, GoogleDriveClient, buildDriveDescription, buildDriveFileName, escapeDriveQuery, yearMonthFolder } from '../src/drive.js';
import { DISCORD_CONTENT_LIMIT, formatDriveNote, placeDriveNote } from '../src/format.js';

const CLIENT = {
  clientId: 'client-id',
  clientSecret: 'GOCSPX-test-secret',
  refreshToken: '1//refresh-token',
};

describe('drive names and notes', () => {
  it('keeps the original name and adds the message id so names do not collide', () => {
    expect(buildDriveFileName('SPOILER_report.pdf', '99', 1)).toBe('report-99-1.pdf');
    expect(buildDriveFileName('a/b.png', '99', 0)).toBe('a_b-99-0.png');
    expect(buildDriveFileName('noext', '99', 0)).toBe('noext-99-0');
    const long = buildDriveFileName(`${'a'.repeat(300)}.pdf`, '123456789012345678', 0);
    expect(long.endsWith('-123456789012345678-0.pdf')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(180);
  });

  it('stores the uploader, source channel, and jump link', () => {
    expect(
      buildDriveDescription({
        authorName: 'Mina',
        sourceChannelId: '123',
        sourceChannelName: '일반',
        jumpUrl: 'https://discord.com/channels/1/2/3',
      }),
    ).toBe('업로더: Mina\n출처 채널: 일반 (123)\n점프: https://discord.com/channels/1/2/3');
  });

  it('uses the Seoul year and month', () => {
    expect(yearMonthFolder(new Date('2026-12-31T14:00:00.000Z'))).toBe('2026-12');
    expect(yearMonthFolder(new Date('2026-12-31T15:30:00.000Z'))).toBe('2027-01');
  });

  it('escapes drive query quotes', () => {
    expect(escapeDriveQuery("a'b\\c")).toBe("a\\'b\\\\c");
  });

  it('edits the repost when the drive line fits and otherwise sends a follow-up', () => {
    const note = formatDriveNote([{ name: 'a.pdf', url: 'https://drive.google.com/file/d/abc/view' }]);
    expect(note).toBe('드라이브: [a.pdf](https://drive.google.com/file/d/abc/view)');
    expect(placeDriveNote({ content: 'hello', note, canEdit: true })).toEqual({
      mode: 'edit',
      content: `hello\n${note}`,
    });
    expect(placeDriveNote({ content: 'x'.repeat(DISCORD_CONTENT_LIMIT), note, canEdit: true }).mode).toBe('follow-up');
    expect(placeDriveNote({ content: 'hello', note, canEdit: false })).toEqual({ mode: 'follow-up', content: note });
    const tight = formatDriveNote(
      [
        { name: 'one.pdf', url: 'https://drive.google.com/file/d/aaaaaaaa/view' },
        { name: 'two.pdf', url: 'https://drive.google.com/file/d/bbbbbbbb/view' },
      ],
      70,
    );
    expect(tight.startsWith('드라이브:')).toBe(true);
    expect(tight.length).toBeLessThanOrEqual(70);
  });
});

interface Recorded {
  url: string;
  method: string;
  headers: Headers;
  body: Uint8Array;
}

function textOf(body: Uint8Array): string {
  return new TextDecoder().decode(body);
}

async function readBody(body: RequestInit['body']): Promise<Uint8Array> {
  if (body == null) return new Uint8Array();
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body instanceof URLSearchParams) return new TextEncoder().encode(body.toString());
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (body instanceof ReadableStream) return new Uint8Array(await new Response(body).arrayBuffer());
  return new Uint8Array();
}

function jsonResponse(status: number, payload: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

class FakeDrive {
  readonly calls: Recorded[] = [];
  tokenStatus = 200;
  tokenBody: unknown = { access_token: 'ya29.test-token', expires_in: 3600 };
  failListWith: Response | null = null;
  unauthorizedLists = 0;
  private folders = new Map<string, string>();
  private files = new Map<string, { id: string; name: string }>();
  private folderSeq = 1;
  private fileSeq = 1;
  private meta: { name?: string; parents?: string[]; description?: string; mimeType?: string } = {};

  async fetch(url: string, init?: RequestInit): Promise<Response> {
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const body = await readBody(init?.body);
    this.calls.push({ url, method, headers, body });
    const parsed = new URL(url);

    if (parsed.hostname === 'oauth2.googleapis.com') {
      return jsonResponse(this.tokenStatus, this.tokenBody);
    }

    if (parsed.hostname === 'cdn.example') {
      if (parsed.pathname.endsWith('/nosize')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('hello'));
            controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }
      const bytes = new TextEncoder().encode(parsed.pathname.endsWith('/empty') ? '' : 'hello!');
      return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.byteLength) } });
    }

    if (parsed.hostname === 'upload.example') {
      const range = headers.get('content-range') ?? '';
      const match = range.match(/bytes (\d+)-(\d+)\/(\d+)/);
      const empty = range === 'bytes */0';
      const done = empty || (match !== null && Number(match[2]) + 1 === Number(match[3]));
      if (!done) return new Response('', { status: 308 });
      const parent = this.meta.parents?.[0] ?? 'root';
      const name = this.meta.name ?? 'file';
      const id = `file-${this.fileSeq}`;
      this.fileSeq += 1;
      this.files.set(`${parent}/${name}`, { id, name });
      return jsonResponse(200, {
        id,
        name,
        webViewLink: `https://drive.google.com/file/d/${id}/view`,
      });
    }

    if (parsed.pathname === '/upload/drive/v3/files' && method === 'POST') {
      this.meta = JSON.parse(textOf(body)) as typeof this.meta;
      return new Response('', { status: 200, headers: { location: 'https://upload.example/session' } });
    }

    if (parsed.pathname === '/drive/v3/files' && method === 'GET') {
      if (this.unauthorizedLists > 0) {
        this.unauthorizedLists -= 1;
        return new Response('nope', { status: 401 });
      }
      if (this.failListWith) return this.failListWith;
      const query = parsed.searchParams.get('q') ?? '';
      const name = query.match(/name = '((?:\\'|[^'])*)'/)?.[1]?.replace(/\\'/g, "'");
      const parent = query.match(/'((?:\\'|[^'])*)' in parents/)?.[1]?.replace(/\\'/g, "'");
      const folder = query.includes("mimeType = 'application/vnd.google-apps.folder'");
      if (folder) {
        const id = this.folders.get(`${parent}/${name}`);
        return jsonResponse(200, { files: id ? [{ id, name }] : [] });
      }
      const found = this.files.get(`${parent}/${name}`);
      return jsonResponse(200, {
        files: found
          ? [{ id: found.id, name: found.name, webViewLink: `https://drive.google.com/file/d/${found.id}/view` }]
          : [],
      });
    }

    if (parsed.pathname === '/drive/v3/files' && method === 'POST') {
      const payload = JSON.parse(textOf(body)) as { name: string; parents: string[] };
      const id = `folder-${this.folderSeq}`;
      this.folderSeq += 1;
      this.folders.set(`${payload.parents[0]}/${payload.name}`, id);
      return jsonResponse(200, { id });
    }

    return jsonResponse(404, { error: { message: 'missing' } });
  }
}

function client(fake: FakeDrive, options: { folderId?: string; chunkSize?: number } = {}) {
  return new GoogleDriveClient({
    ...CLIENT,
    folderId: options.folderId ?? '',
    chunkSize: options.chunkSize ?? 4,
    fetchImpl: (url, init) => fake.fetch(url, init),
  });
}

const job = {
  filename: 'report-99-0.pdf',
  originalName: 'report.pdf',
  mimeType: 'application/pdf',
  description: '업로더: Mina\n출처 채널: 일반 (123)\n점프: https://discord.com/channels/1/2/3',
  folders: ['파일', '2026-12'],
  url: 'https://cdn.example/report.pdf',
  size: 6,
};

describe('GoogleDriveClient', () => {
  it('creates type and month folders, streams chunks, and reuses the file and token', async () => {
    const fake = new FakeDrive();
    const drive = client(fake);
    const stored = await drive.uploadFromUrl(job);
    expect(stored.webViewLink).toBe('https://drive.google.com/file/d/file-1/view');
    const again = await drive.uploadFromUrl(job);
    expect(again.id).toBe(stored.id);

    const tokenCalls = fake.calls.filter((call) => call.url.includes('oauth2.googleapis.com/token'));
    expect(tokenCalls).toHaveLength(1);
    expect(textOf(tokenCalls[0]?.body ?? new Uint8Array())).toContain('refresh_token=1%2F%2Frefresh-token');
    expect(fake.calls.filter((call) => call.method === 'PUT')).toHaveLength(2);

    const metadata = fake.calls.find((call) => call.url.includes('/upload/drive/v3/files'));
    const meta = JSON.parse(textOf(metadata?.body ?? new Uint8Array())) as { description: string; name: string };
    expect(meta.description).toContain('업로더: Mina');
    expect(meta.description).toContain('https://discord.com/channels/1/2/3');
    expect(meta.name).toBe('report-99-0.pdf');
    const ranges = fake.calls.filter((call) => call.method === 'PUT').map((call) => call.headers.get('content-range'));
    expect(ranges).toEqual(['bytes 0-3/6', 'bytes 4-5/6']);
    expect(fake.calls.some((call) => call.headers.get('authorization')?.includes(CLIENT.refreshToken))).toBe(false);
    expect(fake.calls.some((call) => call.method !== 'POST' && call.url.includes('googleapis.com') && call.headers.get('authorization') === 'Bearer ya29.test-token')).toBe(true);
  });

  it('uses a configured folder instead of creating the default root', async () => {
    const fake = new FakeDrive();
    const drive = client(fake, { folderId: 'presetFolder' });
    await drive.uploadFromUrl(job);
    const created = fake.calls
      .filter((call) => call.method === 'POST' && call.url.startsWith('https://www.googleapis.com/drive/v3/files'))
      .map((call) => JSON.parse(textOf(call.body)) as { name: string; parents: string[] });
    expect(created.some((entry) => entry.name === 'Discord Manager Bot')).toBe(false);
    expect(created[0]?.parents).toEqual(['presetFolder']);
    expect(created.map((entry) => entry.name)).toEqual(['파일', '2026-12']);
  });

  it('spools a download that has no length, then removes the temp file', async () => {
    const fake = new FakeDrive();
    const drive = client(fake, { folderId: 'presetFolder' });
    const before = readdirSync(tmpdir()).filter((name) => name.startsWith('discord-manager-drive-'));
    const stored = await drive.uploadFromUrl({ ...job, url: 'https://cdn.example/nosize', size: undefined });
    const after = readdirSync(tmpdir()).filter((name) => name.startsWith('discord-manager-drive-'));
    expect(stored.id).toBe('file-1');
    expect(after).toEqual(before);
    const puts = fake.calls.filter((call) => call.method === 'PUT');
    expect(puts.at(-1)?.headers.get('content-range')).toBe('bytes 4-4/5');
  });

  it('refreshes once after a 401 and does not echo secrets from Google', async () => {
    const unauthorized = new FakeDrive();
    unauthorized.unauthorizedLists = 1;
    const drive = client(unauthorized, { folderId: 'presetFolder' });
    await drive.uploadFromUrl(job);
    expect(unauthorized.calls.filter((call) => call.url.includes('/token'))).toHaveLength(2);

    const denied = new FakeDrive();
    denied.tokenStatus = 400;
    denied.tokenBody = {
      error: 'invalid_grant',
      error_description: `${CLIENT.clientSecret} ${CLIENT.refreshToken} ya29.nope`,
    };
    await expect(client(denied).uploadFromUrl(job)).rejects.toThrow('drive authorization failed (invalid_grant)');
    await expect(client(denied).uploadFromUrl(job)).rejects.not.toThrow(/GOCSPX|1\/\/|ya29/);

    const quota = new FakeDrive();
    quota.failListWith = jsonResponse(403, { error: { message: 'ya29.LEAKED storage quota exceeded' } }, { 'retry-after': '3' });
    const error = await client(quota, { folderId: 'presetFolder' }).uploadFromUrl(job).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DriveError);
    const driveError = error as DriveError;
    expect(driveError.retryable).toBe(false);
    expect(driveError.status).toBe(403);
    expect(driveError.message).toContain('storage quota exceeded');
    expect(driveError.message).not.toContain('ya29.');
  });

  it('marks rate limits as retryable', async () => {
    const fake = new FakeDrive();
    fake.failListWith = jsonResponse(429, { error: { message: 'slow down' } }, { 'retry-after': '3' });
    const error = await client(fake, { folderId: 'presetFolder' }).uploadFromUrl(job).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ retryable: true, status: 429, retryAfterMs: 3000 });
  });
});
