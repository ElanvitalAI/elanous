import { describe, expect, test } from 'bun:test';
import { pendingPrompt } from './rotation-prompt';

const pending = [{ site: 'example.test', since: '2026-01-01' }, { site: 'other.test', since: '2026-01-02' }];

describe('pending rotation prompt', () => {
  test('visit and failure ask about the matching site once', () => {
    expect(pendingPrompt(pending, { kind: 'visit', site: 'example.test' }, new Set())).toEqual({ sites: ['example.test'], ask: 'Did you change the password on example.test?' });
    expect(pendingPrompt(pending, { kind: 'fill-failed', site: 'other.test' }, new Set())).toEqual({ sites: ['other.test'], ask: 'Did you change the password on other.test?' });
    expect(pendingPrompt(pending, { kind: 'visit', site: 'example.test' }, new Set(['example.test']))).toBeNull();
    expect(pendingPrompt(pending, { kind: 'visit', site: 'missing.test' }, new Set())).toBeNull();
  });
  test('app start asks each pending site once', () => {
    expect(pendingPrompt(pending, { kind: 'app-start' }, new Set())).toEqual({ sites: ['example.test', 'other.test'], ask: 'Did you change the password on example.test?\nDid you change the password on other.test?' });
  });
});
