// SMART-MERGE-FINISHER-SEAT: the finisher worker seat may run smart merge and nothing else; the same refusal 3× signals the owner once.
import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mayRunLandOps, mayRunSmartMerge, landingOwner } from '../../org/land-authority.js';
import { finishHeadMoveJob } from '../../cli/land-graph-cli.js';
import { failures } from '../../kit/failure-inbox/index.js';
import type { Job } from '../../kit/gate-desk/index.js';
import { offloadOutPaths } from '../../kit/gate-desk/live.js';
import type { PrInfo } from '../land-graph.js';
import { history, signalRepeatedRefusal } from './head-move.js';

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

test('finishHeadMoveJob with done status, nonzero or missing rc, and absent/unreadable output reports exit code and diagnostics', async () => {
  const root = mkdtempSync(join(tmpdir(), 'head-move-rc-'));
  try {
    const pr = (n: number): PrInfo => ({
      number: n, title: `PR ${n}`, state: 'OPEN', draft: false, base: 'main',
      head: String(n).padStart(40, 'b'), headRef: `feat-${n}`, crossRepo: false,
      headMove: 'CONFLICTING',
    } as PrInfo);
    let clock = 1_700_000_000_000;
    const deps = {
      stateRoot: root,
      now: () => new Date(clock),
      prNow: async (n: number) => pr(n),
    } as unknown as Parameters<typeof finishHeadMoveJob>[0];
    const mkJob = (n: number, result?: Job['result']): Job => ({
      schema: 1, key: `job-${n}`, kind: 'offload-run', by: 'land-graph-head-move',
      params: { observed: String(clock), candidates: JSON.stringify([{ kind: 'head-move', pr: pr(n) }]) },
      status: 'done', attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '',
      ...(result !== undefined ? { result } : {}),
    });

    // 1. status done, nonzero rc, no output, 3x -> retry rows and repeated-refusal signal identify rc 17
    for (let i = 1; i <= 3; i++) {
      clock += 1000;
      await expect(finishHeadMoveJob(deps, mkJob(i, { rc: 17, outTail: '' }), { seat: 'land-graph-finisher' }))
        .rejects.toThrow('remote job done (rc 17)');
    }
    const retries = history(root).filter(r => r.event === 'retry');
    expect(retries).toHaveLength(3);
    for (const r of retries) {
      expect(r.why).toContain('remote job done');
      expect(r.why).toContain('rc 17');
      expect(r.why).not.toBe('Error: remote job done');
    }
    const inbox = failures(root);
    expect(inbox.some(f => f.line.includes('Smart merge refused 3× in a row:') && f.line.includes('rc 17') && !f.line.endsWith('Error: remote job done'))).toBe(true);

    // 2. missing rc (rc: null and omitted result) -> explicitly says rc unavailable
    clock += 1000;
    await expect(finishHeadMoveJob(deps, mkJob(4, { rc: null, outTail: '' }), { seat: 'land-graph-finisher' }))
      .rejects.toThrow('remote job done (rc unavailable)');
    clock += 1000;
    await expect(finishHeadMoveJob(deps, mkJob(5), { seat: 'land-graph-finisher' }))
      .rejects.toThrow('remote job done (rc unavailable)');

    // 3. available remote reason and output tail -> preserves status, rc, reason, and tail
    clock += 1000;
    await expect(finishHeadMoveJob(deps, mkJob(6, { rc: 255, why: 'ssh exited 255', outTail: 'first line\nfatal: connection reset' }), { seat: 'land-graph-finisher' }))
      .rejects.toThrow('remote job done (rc 255): ssh exited 255: fatal: connection reset');

    // 4. missing rc with available output tail -> preserves rc unavailable and tail
    clock += 1000;
    await expect(finishHeadMoveJob(deps, mkJob(7, { rc: null, outTail: 'line 1\nremote stderr boom' }), { seat: 'land-graph-finisher' }))
      .rejects.toThrow('remote job done (rc unavailable): remote stderr boom');

    // 5. unreadable stdout output file (directory at stdout path) must not hide status and rc
    clock += 1000;
    mkdirSync(offloadOutPaths(root, 'job-8').stdout, { recursive: true });
    await expect(finishHeadMoveJob(deps, mkJob(8, { rc: 2, outTail: '' }), { seat: 'land-graph-finisher' }))
      .rejects.toThrow('remote job done (rc 2)');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
