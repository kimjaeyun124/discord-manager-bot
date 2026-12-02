import { describe, expect, it } from 'vitest';

import { scrubSecrets } from '../src/logger.js';

describe('scrubSecrets', () => {
  it('removes webhook tokens and bot tokens from log text', () => {
    const text = 'post https://discord.com/api/webhooks/123/abc.DEF-gh failed for Bot mfa.token_value';
    expect(scrubSecrets(text)).toBe('post https://discord.com/api/webhooks/[redacted] failed for Bot [redacted]');
  });
});
