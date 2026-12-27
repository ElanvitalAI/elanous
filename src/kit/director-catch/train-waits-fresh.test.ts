import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catchTick } from './live.js';
import { trainAsidesPath } from '../../land-graph/train/queue.js';
import { readJson, writeJsonAtomic } from '../homeostasis/ledger.js';

test('stopped train waits are unmeasured and cannot heal', () => {
  const root = mkdtempSync(join(tmpdir(), 'train-waits-'));
  try {
    const now = Date.UTC(2026, 11, 23), iso = (n: number) => new Date(now + n * 60000).toISOString();
    const io = { snapshot: { at: now, count: 1 }, decisions: [], hosts: () => [], git: (args: readonly string[]) => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? 'a'.repeat(40) : '25' }), door: () => ({ rc: 0, out: '' }) };
    writeJsonAtomic(trainAsidesPath(root), { at: iso(0), called: null, waiting: [{ pr: 7, since: iso(-140) }] });
    expect(catchTick(root, now, io).result.active).toContain('Train wakes nobody:land');
    const stale = catchTick(root, now + 60 * 60000, io).result;
    expect(stale.missing).toContain('train asides');
    expect(stale.active).not.toContain('Train wakes nobody:land');
    const heal = readJson<any>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
    expect(heal.episodes['Train wakes nobody:land'].status).not.toBe('closed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
