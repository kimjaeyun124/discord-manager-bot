#!/usr/bin/env node
// One-time local helper. Prints a refresh token and Drive folder id for the bot.
// Run from a terminal on the owner's machine, not inside the bot container.
// Scope stays https://www.googleapis.com/auth/drive.file (see src/drive.ts).

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const ROOT_NAME = 'Discord Manager Bot';
const WAIT_MS = 5 * 60 * 1000;

function formatEnv(key, value) {
  if (/[\s#"'\\]/u.test(value)) return `${key}=${JSON.stringify(value)}`;
  return `${key}=${value}`;
}

async function readValue(key, label) {
  const existing = process.env[key]?.trim();
  if (existing) {
    console.log(`환경 변수 ${key}를 사용합니다.`);
    return existing;
  }
  if (!stdin.isTTY) {
    console.error(`${key}가 없습니다. 환경 변수로 넘기거나 터미널에서 실행합니다.`);
    process.exit(1);
  }
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    const answer = (await rl.question(`${label}: `)).trim();
    if (!answer) {
      console.error(`${key}가 비어 있습니다.`);
      process.exit(1);
    }
    return answer;
  } finally {
    rl.close();
  }
}

function openBrowser(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // The URL printed above is enough when no browser launcher is installed.
    return;
  }
}

function waitForCode(server, state) {
  return new Promise((resolve, reject) => {
    server.on('request', (req, res) => {
      let url;
      try {
        url = new URL(req.url ?? '/', 'http://127.0.0.1');
      } catch {
        res.statusCode = 400;
        res.end();
        return;
      }
      if (url.pathname === '/favicon.ico') {
        res.statusCode = 404;
        res.end();
        return;
      }
      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      const gotState = url.searchParams.get('state');
      if (!code && !error) {
        res.statusCode = 204;
        res.end();
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (gotState !== state) {
        res.statusCode = 400;
        res.end('<!doctype html><meta charset="utf-8"><p>요청을 확인하지 못했습니다. 스크립트를 다시 실행합니다.</p>');
        reject(new Error('state mismatch'));
        return;
      }
      if (error || !code) {
        res.statusCode = 400;
        res.end('<!doctype html><meta charset="utf-8"><p>허용이 취소되었습니다. 터미널을 확인합니다.</p>');
        reject(new Error(error || 'missing code'));
        return;
      }
      res.statusCode = 200;
      res.end('<!doctype html><meta charset="utf-8"><p>완료되었습니다. 이 창을 닫고 터미널로 돌아가세요.</p>');
      resolve(code);
    });
  });
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function exchangeCode(input) {
  const body = new URLSearchParams({
    code: input.code,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    redirect_uri: input.redirectUri,
    grant_type: 'authorization_code',
  });
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const code = typeof payload.error === 'string' && /^[a-z0-9_]+$/i.test(payload.error) ? payload.error : '';
    throw new Error(code ? `토큰 교환에 실패했습니다 (${code}).` : `토큰 교환에 실패했습니다 (HTTP ${response.status}).`);
  }
  return payload;
}

async function ensureRootFolder(accessToken) {
  const query = [
    "mimeType = 'application/vnd.google-apps.folder'",
    `name = '${ROOT_NAME.replace(/'/g, "\\'")}'`,
    "'root' in parents",
    'trashed = false',
  ].join(' and ');
  const listUrl = new URL('https://www.googleapis.com/drive/v3/files');
  listUrl.searchParams.set('q', query);
  listUrl.searchParams.set('fields', 'files(id,name)');
  listUrl.searchParams.set('pageSize', '1');
  listUrl.searchParams.set('spaces', 'drive');
  const headers = { Authorization: `Bearer ${accessToken}` };
  const listed = await fetch(listUrl, { headers });
  if (!listed.ok) throw new Error(`폴더 조회에 실패했습니다 (HTTP ${listed.status}).`);
  const listedBody = await listed.json();
  const existing = Array.isArray(listedBody.files) ? listedBody.files[0] : undefined;
  if (existing && typeof existing.id === 'string') return existing.id;

  const created = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({
      name: ROOT_NAME,
      mimeType: 'application/vnd.google-apps.folder',
      parents: ['root'],
    }),
  });
  if (!created.ok) throw new Error(`폴더 생성에 실패했습니다 (HTTP ${created.status}).`);
  const createdBody = await created.json();
  if (typeof createdBody.id !== 'string' || !createdBody.id) throw new Error('폴더 ID가 응답에 없습니다.');
  return createdBody.id;
}

async function main() {
  const clientId = await readValue('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_ID');
  const clientSecret = await readValue('GOOGLE_CLIENT_SECRET', 'GOOGLE_CLIENT_SECRET');

  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('로컬 포트를 열지 못했습니다.');
  }
  const redirectUri = `http://127.0.0.1:${address.port}/callback`;
  const state = randomBytes(16).toString('hex');
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', SCOPE);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');
  authUrl.searchParams.set('state', state);

  console.log('\n요청 범위는 drive.file 입니다. 이 앱이 만든 파일만 열고 수정합니다.');
  console.log('브라우저에서 아래 주소를 열고, 본인 Google 계정으로 허용을 누릅니다.\n');
  console.log(authUrl.toString());
  console.log('');
  openBrowser(authUrl.toString());

  let code;
  try {
    code = await withTimeout(waitForCode(server, state), WAIT_MS);
  } catch (error) {
    server.close();
    if (error instanceof Error && error.message === 'timeout') {
      console.error('5분 안에 허용이 끝나지 않았습니다. 다시 실행합니다.');
    } else if (error instanceof Error && error.message === 'state mismatch') {
      console.error('응답의 state가 맞지 않습니다. 스크립트를 다시 실행합니다.');
    } else {
      console.error('허용이 취소되었습니다. 스크립트를 다시 실행합니다.');
    }
    process.exit(1);
  }
  server.close();

  const tokens = await exchangeCode({ code, clientId, clientSecret, redirectUri });
  if (typeof tokens.refresh_token !== 'string' || !tokens.refresh_token) {
    console.error(
      '갱신 토큰이 응답에 없습니다. https://myaccount.google.com/permissions 에서 이 앱의 액세스를 삭제한 뒤 다시 실행합니다.',
    );
    process.exit(1);
  }

  let folderId = '';
  if (typeof tokens.access_token === 'string' && tokens.access_token) {
    try {
      folderId = await ensureRootFolder(tokens.access_token);
    } catch (error) {
      const message = error instanceof Error ? error.message : '폴더를 만들지 못했습니다.';
      console.error(`${message} DRIVE_FOLDER_ID를 비우면 봇이 첫 업로드 때 다시 만듭니다.`);
    }
  }

  console.log('\n서버 env 파일에 아래 값을 넣습니다. 이 출력은 채팅, 커밋, 로그에 남기지 않습니다.\n');
  console.log(formatEnv('GOOGLE_CLIENT_ID', clientId));
  console.log(formatEnv('GOOGLE_CLIENT_SECRET', clientSecret));
  console.log(formatEnv('GOOGLE_REFRESH_TOKEN', tokens.refresh_token));
  if (folderId) console.log(formatEnv('DRIVE_FOLDER_ID', folderId));
  console.log('\n파일 채널 첨부만 올리려면 DRIVE_UPLOAD_TYPES를 비웁니다. 이미지와 영상도 올리려면 DRIVE_UPLOAD_TYPES=file,image,video 를 추가합니다.\n');
}

try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : '실패했습니다.';
  console.error(message);
  process.exit(1);
}
