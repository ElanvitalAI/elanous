import { expect, test } from 'bun:test';
import { withAppPublishRenderEntry } from './app-publish.js';
import type { NexusAppHost } from './app-host.js';

test('publish wrapper preserves the host metrics, logs and protection capabilities', async () => {
  const calls: string[] = [];
  const host = {
    readNumbers: (slug: string) => { calls.push(`numbers:${slug}`); return null; },
    readRunLogs: async (slug: string, user: string) => { calls.push(`logs:${slug}:${user}`); return null; },
    limitSnapshot: (slug: string) => { calls.push(`limits:${slug}`); return { refused: 0, visitors: [] }; },
    blockVisitorForDay: (slug: string, hash: string) => { calls.push(`block:${slug}:${hash}`); return false; },
  } as unknown as NexusAppHost;
  const wrapped = withAppPublishRenderEntry(host, {} as never);
  expect(wrapped.readNumbers?.('notes')).toBeNull();
  expect(await wrapped.readRunLogs?.('notes', 'owner')).toBeNull();
  expect(wrapped.limitSnapshot?.('notes')).toEqual({ refused: 0, visitors: [] });
  expect(wrapped.blockVisitorForDay?.('notes', 'hash')).toBe(false);
  expect(calls).toEqual(['numbers:notes', 'logs:notes:owner', 'limits:notes', 'block:notes:hash']);
});
