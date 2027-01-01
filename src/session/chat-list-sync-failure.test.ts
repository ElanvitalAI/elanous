import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const child = `
import { mock } from 'bun:test';
import * as fs from 'node:fs';
const real = { ...fs };
mock.module('node:fs', () => ({ ...real, fsyncSync() { throw new Error('sync failed'); } }));
const { replaceChat } = await import('./src/session/chat-list-file.ts');
replaceChat(process.argv.at(-1), 'new complete');
`;

test('a failed sync does not replace a complete chat', () => {
  const root = mkdtempSync(join(tmpdir(), 'chat-sync-failure-'));
  try {
    const path = join(root, 'chat.jsonl');
    writeFileSync(path, 'old complete');
    const run = Bun.spawnSync([process.execPath, '-e', child, path]);
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain('sync failed');
    expect(readFileSync(path, 'utf8')).toBe('old complete');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
