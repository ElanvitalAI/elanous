import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { healSkipReason, recordFailureEvent, startHealLoop } from './heal-intake.js';

// HEAL-LOOP-SKIP-ABORTED-RUNS — aborted / reason-less crashed runs close before triage.
const dirs: string[] = [];
afterEach(() => { for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true }); });
function root(): string {
  const path = mkdtempSync(join(tmpdir(), 'heal-skip-aborted-'));
  dirs.push(path);
  return path;
}
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setTimeout(resolve, 5)); };
const base = { source: 'harness-run' as const, ref: 'run-1', summary: 'mission text first line', at: '2026-12-06T10:00:00.000Z' };

test('healSkipReason: aborted always, crashed only without a reason, others never', () => {
  expect(healSkipReason({ kind: 'aborted' })).toBe('aborted-run');
  expect(healSkipReason({ kind: 'crashed' })).toBe('crashed-without-reason');
  expect(healSkipReason({ kind: 'crashed', reason: '  ' })).toBe('crashed-without-reason');
  expect(healSkipReason({ kind: 'crashed', reason: 'ENOSPC writing ledger' })).toBeUndefined();
  expect(healSkipReason({ kind: 'gate-failed' })).toBeUndefined();
  expect(healSkipReason({ kind: 'graph-run' })).toBeUndefined();
});

test('aborted and reason-less crashed incidents never reach triage; the next healable one still runs', async () => {
  const dir = root();
  const started: string[] = [];
  const run = async (_file: string, options: { runId: string; input: { failureEvent: { kind: string } } }) => {
    started.push(options.input.failureEvent.kind);
  };
  const start = (file: string, options: Parameters<typeof startHealLoop>[1]) => startHealLoop(file, options, {}, run);
  recordFailureEvent({ ...base, kind: 'aborted', ref: 'run-aborted' }, dir, start);
  await settle();
  recordFailureEvent({ ...base, kind: 'crashed', ref: 'run-crashed' }, dir, start);
  await settle();
  expect(started).toEqual([]);
  const claims = readdirSync(join(dir, 'heal', 'starts')).map(name =>
    JSON.parse(readFileSync(join(dir, 'heal', 'starts', name), 'utf8')) as { skipped?: string; started?: boolean; active?: boolean });
  expect(claims.map(claim => claim.skipped).sort()).toEqual(['aborted-run', 'crashed-without-reason']);
  expect(claims.every(claim => claim.started === true && claim.active === false)).toBe(true);
  recordFailureEvent({ ...base, kind: 'gate-failed', ref: 'run-gate' }, dir, start);
  await settle();
  expect(started).toEqual(['gate-failed']);
  // A crashed run that does carry a reason is still healable.
  recordFailureEvent({ ...base, kind: 'crashed', ref: 'run-crashed-reason', reason: 'ENOSPC' }, dir, start);
  await settle();
  expect(started).toEqual(['gate-failed', 'crashed']);
});
