import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadAuditPolicy } from '../../../kit/landing-audit/index.js';
import { runAudit } from '../../../kit/landing-audit/live.js';
import type { SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-22T01:00:00Z');
const at = (min: number) => new Date(now - min * 60_000).toISOString();
function setup(root: string) {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const put = (file: string, rows: unknown[]) => writeFileSync(join(root, 'land-graph', file), rows.map(r => JSON.stringify(r)).join('\n'));
  const policy = { ...loadAuditPolicy(), receivers: {} };
  const run = () => ({ rc: 0, out: 'synthetic delivery' });
  return { put, policy, run };
}

export function skippedWorld(root: string) {
  const { put, policy, run } = setup(root);
  // HQ measured fixture: 32 draft holds versus 20 receipt refusals.
  put('ledger.jsonl', [
    ...Array.from({ length: 32 }, (_, i) => ({ event: 'decision', at: at(5), pr: i + 1, head: 'draft', action: 'hold', cls: 'hold', why: 'held: draft (GitHub) — the train skips it too' })),
    ...Array.from({ length: 20 }, (_, i) => ({ event: 'decision', at: at(4), pr: i + 100, head: 'receipt', action: 'refuse', cls: 'stale-head', why: 'receipt stale' })),
    { event: 'decision', at: at(3), pr: 201, head: 'held', action: 'skip', cls: 'held', why: 'hold by SETTER: repaired cause' },
    { event: 'decision', at: at(3), pr: 202, head: 'claimed', action: 'skip', why: 'claimed by the single-PR land graph' },
    { event: 'decision', at: at(3), pr: 203, head: 'merged', action: 'refuse', cls: 'stale-head', why: 'receipt stale' },
  ]);
  put('train.jsonl', [{ event: 'train.unpark-drop', at: at(2), pr: 203, why: 'state MERGED' }]);
  writeFileSync(join(root, 'land-graph', 'holds.json'), JSON.stringify({
    201: { by: 'SETTER', at: at(policy.hold_age_min! + 1), reason: 'cause repaired' },
    204: { by: 'FRESH-SETTER', at: at(1), reason: 'new hold' },
  }));
  mkdirSync(join(root, 'stage-capacity'), { recursive: true });
  writeFileSync(join(root, 'stage-capacity', 'latest.json'), JSON.stringify({ at: at(0), stages: [
    { id: 'land', label: 'Land', lever: 'measure', target: 1, queue: 20, queueNeed: 1, red: false, value: 33 },
  ] }));
  const history = Array.from({ length: 33 }, (_, i) => `\x1ecommit${i}\x1f${at(10)}\x1ffeat (#${300 + i})\x1fLand-Path: direct\n`).join('');
  const output = { git: () => history };
  const first = runAudit({ stateRoot: root, nowMs: now, run, policy, output });
  assert(!('reason' in first));
  assert.equal(first.first?.class, 'stale-receipt');
  assert.equal(first.first?.count, 20);
  assert.deepEqual(first.skipped, { count: 35, byClass: { draft: 32, hold: 1, claimed: 1, merged: 1 } });
  assert.deepEqual(first.landsPerHour, { total: 33, train: 0, hand: 33, unknown: 0 });
  assert.equal(first.pipeline?.stages[0]?.red, true);
  assert.equal(first.pipeline?.stages[0]?.value, 0);
  assert.equal(first.escalate, null);
  const notices = first.acts.filter(a => a.act === 'hold-owner-request');
  assert.deepEqual(notices.map(a => [a.owner, a.pr, a.rc]), [['SETTER', 201, 0]]);
  assert(notices[0]!.argv.includes('SETTER'));
  const second = runAudit({ stateRoot: root, nowMs: now + 1, run, policy, output });
  assert(!('reason' in second));
  assert.equal(second.acts.filter(a => a.act === 'hold-owner-request').length, 0);
  return { skipped: first.skipped, first: first.first, lands: first.landsPerHour };
}

export function missingRefWorld(root: string) {
  const { put, policy, run } = setup(root);
  put('ledger.jsonl', [1, 2].map(pr => ({ event: 'decision', at: at(1), pr, head: `head${pr}`, action: 'refuse', cls: 'merge-conflict', why: 'merge-tree conflict' })));
  const calls: string[][] = [];
  // Exercise the branch-bearing act explicitly; the current default repair-one queues a wake without a branch.
  const branchPolicy = { ...policy, acts: { ...policy.acts, 'repair-one': ['land', 'repair', 'one', '{pr}', '--head', '{head}', '--branch', '{branch}'] } };
  const result = runAudit({ stateRoot: root, nowMs: now, policy: branchPolicy, output: { git: () => null },
    branchOf: head => { if (head === 'head1') throw new Error('ref missing'); return 'repair-second'; },
    run: argv => { calls.push([...argv]); return run(); } });
  assert(!('reason' in result));
  assert.equal(result.landsPerHour, null);
  const repairs = result.acts.filter(a => a.act === 'repair-one');
  assert.equal(repairs[0]?.rc, null);
  assert.match(repairs[0]?.out ?? '', /branch-unreadable/);
  assert.equal(repairs[1]?.rc, 0);
  assert(calls.some(argv => argv.includes('repair-second')));
  assert(!calls.some(argv => argv.includes('{branch}')));
  return { repairs: repairs.map(a => ({ pr: a.pr, rc: a.rc })), lands: result.landsPerHour };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-LANDING-AUDIT-SKIP-NOT-REFUSAL-PROOF', title: 'L2 stale hold with repaired cause, repeated audit, and hand-only landings', async run(ctx) {
    ctx.recorder.event('landing-audit.skip', skippedWorld(ctx.universeRoot)); return { ok: true };
  } },
  { id: 'LANDING-AUDIT-MISSING-REF', title: 'L2 one missing PR ref and unreadable history do not stop the batch', async run(ctx) {
    ctx.recorder.event('landing-audit.missing-ref', missingRefWorld(ctx.universeRoot)); return { ok: true };
  } },
];
