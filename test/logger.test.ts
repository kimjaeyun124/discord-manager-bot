import { describe, expect, it } from 'vitest';

import { scrubSecrets } from '../src/logger.js';

describe('scrubSecrets', () => {
  it('removes webhook tokens and bot tokens from log text', () => {
    const text = 'post https://discord.com/api/webhooks/123/abc.DEF-gh failed for Bot mfa.token_value';
    expect(scrubSecrets(text)).toBe('post https://discord.com/api/webhooks/[redacted] failed for Bot [redacted]');
  });

  it('removes Google tokens and client secrets', () => {
    const text = 'Bearer ya29.access refresh_token=1//refresh GOCSPX-secret client_secret=abc';
    const scrubbed = scrubSecrets(text);
    expect(scrubbed).not.toContain('ya29.');
    expect(scrubbed).not.toContain('1//refresh');
    expect(scrubbed).not.toContain('GOCSPX-secret');
    expect(scrubbed).not.toContain('client_secret=abc');
    expect(scrubbed).toContain('Bearer [redacted]');
    expect(scrubbed).toContain('refresh_token=[redacted]');
  });
});
