import { failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import type { OpCoreDisposition } from '../../../land-graph/op-core-waiver.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { regateRepairs } from '../../../land-graph/train/regate-repair.js';
import { reviewSplit } from '../../../land-graph/train/review-split.js';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('GOAL-TRAIN-REVIEW-FAIL-OUT-TO-REPAIR-PROOF drops only the failed head', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-review-hold-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'GOAL-TRAIN-REVIEW-FAIL-OUT-TO-REPAIR-PROOF',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/train-regate-repair.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map((row) => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30000);

test('the six dispositions stay in the rejection record and cannot lower a core', () => {
  const dispositions: OpCoreDisposition[] = ['carried-over', 'op-decision-split', 'reviewer-context-truncated',
    'reviewer-error', 'security-post-fu', 'post-fix-likely'];
  const findings = dispositions.map(disposition => ({ class: 'edge', text: 'Advisory finding', disposition }));
  const split = reviewSplit({ findings: [...findings, { class: 'core', text: 'Lost update', disposition: 'reviewer-error' }] });
  expect(split.core).toEqual(['Lost update']);
  expect(split.rejected.map(r => r.disposition)).toEqual(dispositions);
});

test('a locked conductor delays only the repair and a restart delivers it once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-busy-'));
  try {
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    mkdirSync(dir, { recursive: true });
    const lock = join(dir, 'conductor.lock');
    writeFileSync(lock, JSON.stringify({ run: 'other', at: new Date().toISOString() }));
    const file = join(root, 'queue');
    writeFileSync(file, '7|failed\n8|green\n');
    const queue = fileQueueStore(file);
    const events: unknown[] = [];
    const port = () => regateRepairs(root, file, queue, e => events.push(e.event), Date.now);
    expect(await port().drop({ pr: 7, head: 'a'.repeat(40), cls: 'tsc', core: ['TS2322'] })).toBe(true);
    expect(queue.read().map(l => l.pr)).toEqual([8]);
    unlinkSync(lock);
    expect(failures(root)[0]).toMatchObject({ status: 'routed', owner: 'RECOVERY', queued: expect.any(Number) });
    expect(existsSync(join(dir, 'ledger.json'))).toBe(false);
    await sweepFailures(root);
    await sweepFailures(root);
    expect(failures(root)[0]?.status).toBe('routed');
    expect(failures(root)[0]?.count).toBe(1);
    expect(events).toEqual(['train.queue-drop', 'train.repair-goal']);
    expect(JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).goals['LAND-REPAIR-7'].goal).toContain('TS2322');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('TRAIN-REPAIR-DROP-STALE-LINE: the repair drop takes an older-head line too, so the next pass does not re-drop', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-stale-line-'));
  try {
    const file = join(root, 'queue');
    const old = '1d5be13b6e7c', current = '287fe796ad58'.padEnd(40, '0');
    writeFileSync(file, `49253|p1 green-intake head=${old} receipt=49253-${old}-msb1\n8|green\n`);
    const queue = fileQueueStore(file);
    const events: Record<string, unknown>[] = [];
    const port = regateRepairs(root, file, queue, e => events.push(e), Date.now);
    expect(await port.drop({ pr: 49253, head: current, cls: 'baseline-failing-focused', core: ['focused 0 pass 5 fail'] })).toBe(true);
    expect(queue.read().map(l => l.pr)).toEqual([8]);
    const drop = events.find(e => e.event === 'train.queue-drop')!;
    expect((drop.removed as string[]).length).toBe(1);
    expect(drop.kept).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
