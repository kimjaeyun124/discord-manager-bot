import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface WorkflowJob {
  'runs-on'?: string | string[];
  steps?: { name?: string; run?: string }[];
  if?: string;
}

interface WorkflowFile {
  name?: string;
  on?: unknown;
  jobs?: Record<string, WorkflowJob>;
}

function loadWorkflow(name: string): WorkflowFile {
  const text = readFileSync(path.join(root, '.github', 'workflows', name), 'utf8');
  return parse(text) as WorkflowFile;
}

describe('GitHub Actions workflows', () => {
  it('parses every workflow file as a GitHub Actions document', () => {
    const names = readdirSync(path.join(root, '.github', 'workflows')).filter((name) => name.endsWith('.yml'));
    expect(names.sort()).toEqual(['cd.yml', 'ci.yml']);
    for (const name of names) {
      const doc = loadWorkflow(name);
      expect(doc.name).toBeTruthy();
      expect(doc.on).toBeTruthy();
      expect(doc.jobs && Object.keys(doc.jobs).length > 0).toBe(true);
    }
  });

  it('runs install, lint, and tests on GitHub-hosted runners', () => {
    const ci = loadWorkflow('ci.yml');
    expect(ci.name).toBe('CI');
    expect(ci.on).toMatchObject({ push: null, pull_request: null });
    const job = ci.jobs?.verify;
    expect(job?.['runs-on']).toBe('ubuntu-latest');
    const script = (job?.steps ?? []).map((step) => step.run ?? '').join('\n');
    expect(script).toContain('npm ci');
    expect(script).toContain('npm run lint');
    expect(script).toContain('npm test');
    expect(script).toContain('npm run build');
    expect(script).toContain('npm run typecheck');
  });

  it('deploys to a self-hosted runner after CI succeeds on main', () => {
    const cd = loadWorkflow('cd.yml');
    expect(cd.name).toBe('CD');
    expect(cd.on).toMatchObject({
      workflow_run: {
        workflows: ['CI'],
        types: ['completed'],
        branches: ['main'],
      },
    });
    const deploy = cd.jobs?.deploy;
    expect(deploy?.['runs-on']).toEqual(['self-hosted']);
    expect(deploy?.if).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(deploy?.if).toContain("github.event.workflow_run.head_branch == 'main'");
    const script = (deploy?.steps ?? []).map((step) => step.run ?? '').join('\n');
    expect(script).toContain('bash scripts/deploy.sh');
  });

  it('has a bash-valid deploy script that only requires the bot token', () => {
    const script = readFileSync(path.join(root, 'scripts', 'deploy.sh'), 'utf8');
    execFileSync('bash', ['-n', path.join(root, 'scripts', 'deploy.sh')], { stdio: 'pipe' });
    expect(script).toContain('DISCORD_TOKEN is empty');
    expect(script).not.toContain('DISCORD_GUILD_ID is empty');
    expect(script).not.toContain('Set at least one CHANNEL_');
    expect(script).toContain('GOOGLE_REFRESH_TOKEN');
    expect(script).toContain('DRIVE_UPLOAD_TYPES');
    expect(script).toContain('BACKFILL_LIMIT');
    expect(script).toContain('LOG_CHANNEL_ID');
    expect(script).not.toContain('BACKFILL_LIMIT is missing');
    expect(script).not.toContain('GOOGLE_REFRESH_TOKEN is missing');
    expect(script).not.toContain('GOOGLE_CLIENT_ID is missing');
  });

  it('keeps the drive auth helper on the drive.file scope', () => {
    const scriptPath = path.join(root, 'scripts', 'google-drive-auth.mjs');
    const script = readFileSync(scriptPath, 'utf8');
    execFileSync(process.execPath, ['--check', scriptPath], { stdio: 'pipe' });
    expect(script).toContain('https://www.googleapis.com/auth/drive.file');
    expect(script).not.toMatch(/auth\/drive(?!\.file)/);
    expect(script).toContain("authUrl.searchParams.set('access_type', 'offline')");
    expect(script).toContain("authUrl.searchParams.set('prompt', 'consent')");
    expect(script).not.toContain('console.log(tokens.access_token');
    expect(script).not.toContain('console.log(accessToken');
  });

  it('checks gateway health from the heartbeat file', () => {
    const dockerfile = readFileSync(path.join(root, 'Dockerfile'), 'utf8');
    const compose = readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');
    expect(dockerfile).toContain('HEALTHCHECK');
    expect(dockerfile).toContain('/healthy');
    expect(compose).toContain('healthcheck:');
    expect(compose).toContain('/healthy');
  });
});
