// SMART-MERGE-FINISHER-SEAT: the finisher worker seat may run smart merge and nothing else; the same refusal 3× signals the owner once.
import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mayRunLandOps, mayRunSmartMerge, landingOwner } from '../../org/land-authority.js';
import { signalRepeatedRefusal } from './head-move.js';

test('land-graph-finisher may run smart merge only — every other land op stays refused', () => {
  expect(mayRunSmartMerge('land-graph-finisher')).toBe(true);
  expect(mayRunLandOps('land-graph-finisher')).toBe(false);   // land · waiver · train ops · repair lane · triage keep refusing it
  expect(mayRunSmartMerge('some-hand')).toBe(false);
  expect(mayRunSmartMerge(landingOwner())).toBe(true);        // the landing owner keeps its door
});

test('the same refusal three times in a row signals once per run of refusals; a merge outcome in between resets it', () => {
  const root = mkdtempSync(join(tmpdir(), 'head-move-signal-'));
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const row = (pr: number, event: string, why?: string) => appendFileSync(join(root, 'land-graph', 'head-moves.jsonl'),
      JSON.stringify({ at: pr, observed: pr, pr, head: String(pr).padStart(40, 'a'), event, ...(why ? { why } : {}) }) + '\n');
    const refusal = 'Error: seat land-graph-finisher may not run land ops (smart-merge-graph pushes to PR branches)';
    const signals: string[] = [];
    const sig = () => signalRepeatedRefusal(root, 1, line => { signals.push(line); });
    row(1, 'retry', refusal); expect(sig()).toBe(false);
    row(2, 'retry', refusal); expect(sig()).toBe(false);
    row(3, 'retry', refusal); expect(sig()).toBe(true);
    expect(signals[0]).toContain('Smart merge refused 3× in a row: Error: seat land-graph-finisher');
    row(4, 'success'); row(5, 'retry', refusal); row(6, 'retry', refusal); expect(sig()).toBe(false);   // a success breaks the run
    row(7, 'retry', 'conflict'); row(8, 'retry', 'conflict'); row(9, 'retry', 'conflict'); expect(sig()).toBe(false);   // a merge outcome is not a refusal
    row(10, 'retry', refusal); row(11, 'retry', refusal); row(12, 'skip', 'head moved'); row(13, 'retry', refusal);
    expect(sig()).toBe(false);   // review r1: refusal 2× → skip → refusal 1× is not «3 in a row»
  } finally { rmSync(root, { recursive: true, force: true }); }
});
