import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveStageSlotsPolicy, readStageSignals, recordStageSignal, withTickReads } from './live.js';

const roots: string[] = [];
function root(): string { const dir = mkdtempSync(join(tmpdir(), 'stage-signal-retention-')); roots.push(dir); return dir; }
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('retention enforces bytes, refuses oversized rows, and keeps recent signals', () => {
  const path = join(root(), 'signals.jsonl');
  const policy = liveStageSlotsPolicy();
  expect(recordStageSignal({ at: 'a', payload: 'x'.repeat(policy.signalsMaxRowBytes) }, { path })).toBe(false);
  expect(recordStageSignal({ at: 'first' }, { path })).toBe(true);
  expect(recordStageSignal({ at: 'first' }, { path })).toBe(true);
  // source: graphs/policies/stage-slots.yaml signals_max_bytes and signals_max_row_bytes.
  for (let i = 0; i < 40; i++) expect(recordStageSignal({ at: String(i), payload: 'x'.repeat(4000) }, { path })).toBe(true);
  expect(statSync(path).size).toBeLessThanOrEqual(policy.signalsMaxBytes);
  expect((readStageSignals(path).at(-1) as { at: string }).at).toBe('39');
});

test('failed read is not success and a torn old line does not stop a new signal', () => {
  const dir = root();
  const unreadable = join(dir, 'directory');
  mkdirSync(unreadable);
  expect(recordStageSignal({ at: 'no' }, { path: unreadable })).toBe(false);
  const path = join(dir, 'signals.jsonl');
  writeFileSync(path, 'broken\n');
  expect(recordStageSignal({ at: 'yes' }, { path })).toBe(true);
  expect(readStageSignals(path)).toEqual([{ at: 'yes' }]);
});

test('tick writes see another writer instead of overwriting the cached view', () => {
  const path = join(root(), 'signals.jsonl');
  expect(recordStageSignal({ at: 'initial' }, { path })).toBe(true);
  withTickReads(() => {
    readStageSignals(path);
    // A separate process represents another producer while this tick holds a cached read.
    const child = Bun.spawnSync([process.execPath, '-e', "import {recordStageSignal} from './src/kit/stage-slots/live.ts'; if (!recordStageSignal({at:'other'}, {path:process.argv[1]})) process.exit(1)", path]);
    expect(child.exitCode).toBe(0);
    expect(recordStageSignal({ at: 'local' }, { path })).toBe(true);
  });
  expect(readStageSignals(path)).toEqual([{ at: 'initial' }, { at: 'other' }, { at: 'local' }]);
});

test('simultaneous processes retain both writes and recover a dead lock', async () => {
  const path = join(root(), 'signals.jsonl');
  const script = "import {recordStageSignal} from './src/kit/stage-slots/live.ts'; if (!recordStageSignal({at:process.argv[2]}, {path:process.argv[1]})) process.exit(1)";
  const a = Bun.spawn([process.execPath, '-e', script, path, 'a'], { stdout: 'ignore', stderr: 'pipe' });
  const b = Bun.spawn([process.execPath, '-e', script, path, 'b'], { stdout: 'ignore', stderr: 'pipe' });
  expect(await a.exited).toBe(0);
  expect(await b.exited).toBe(0);
  expect(readStageSignals(path).map((r: any) => r.at).sort()).toEqual(['a', 'b']);
  // source: src/storage/file-lock.ts breakDeadHolder; PID 2147483647 cannot be a live OS PID here.
  writeFileSync(`${path}.lock`, '2147483647\n');
  writeFileSync(`${path}.tmp`, 'interrupted');
  expect(recordStageSignal({ at: 'after' }, { path })).toBe(true);
  expect(readFileSync(path, 'utf8')).not.toContain('interrupted');
  expect(readStageSignals(path)).toHaveLength(3);
});
