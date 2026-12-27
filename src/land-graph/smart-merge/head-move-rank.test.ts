import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { headMoveRank } from './head-move-clock.js';
import { eligibleMove, runHeadMoveJob } from './head-move.js';
import type { PrInfo } from '../land-graph.js';
import { readOpsRegistry } from '../../kit/ops-values/registry.js';
import { parse } from 'yaml';

test('head move priority is registered once in its policy piece', () => {
  const policies = join(import.meta.dir, '../../../graphs/policies');
  const piece = parse(readFileSync(join(policies, 'ops-values/smart-merge-graph.yaml'), 'utf8'));
  expect(piece.keys['smart-merge-graph.yaml#head_move_first']).toEqual({ type: 'string', owner: 'OP', reach: 'headquarters' });
  const rules = readOpsRegistry(join(policies, 'ops-values.yaml')).keys.filter(r => r.pattern === 'smart-merge-graph.yaml#head_move_first');
  expect(rules).toHaveLength(1);
  expect(rules[0]).toMatchObject({ type: 'string', owner: 'OP', reach: 'headquarters' });
});

test('only a merge without resolutions carries the parent review; an exact head result takes precedence', () => {
  const root = mkdtempSync(join(tmpdir(), 'clash-review-'));
  try {
    const old = 'a'.repeat(40), head = 'b'.repeat(40);
    const p = { number: 1, head, state: 'OPEN', base: 'main', headRef: 'pr', title: 'change', headMove: 'CONFLICTING', draft: false } as PrInfo;
    const row = (h: string, verdict: string) => JSON.stringify({ stage: 'review', id: h, phase: 'result', at: '2026-12-26T00:00:00Z', subject: `1@${h}`, meta: { pr: 1, head: h, state: 'result', reviewed: true, verdict, must: verdict === 'fail' ? ['bad'] : [] } });
    const ledger = join(root, 'stage-ledger', 'review.jsonl'), dir = join(root, 'land-graph', 'smart-merge');
    mkdirSync(join(root, 'stage-ledger'), { recursive: true }); mkdirSync(dir, { recursive: true });
    writeFileSync(ledger, row(old, 'pass') + '\n');
    const receipt = (resolutions: unknown[]) => writeFileSync(join(dir, `1-${head.slice(0, 12)}.json`), JSON.stringify({ pr: 1, headBefore: old, headAfter: head, status: 'merged', resolutions }));
    expect(headMoveRank(root, 0).category(p)).toBe(1);
    receipt([]); expect(headMoveRank(root, 0).category(p)).toBe(0);
    receipt([{ path: 'x', type: 'llm' }]); expect(headMoveRank(root, 0).category(p)).toBe(1);
    receipt([]); writeFileSync(ledger, row(old, 'pass') + '\n' + row(head, 'fail') + '\n');
    expect(headMoveRank(root, 0).category(p)).toBe(1);
    writeFileSync(ledger, 'bad'); expect(headMoveRank(root, 0).category(p)).toBe(1);
    // a draft is handed out only with a clear review, and after everything that may land
    expect(headMoveRank(root, 0).wanted({ ...p, draft: true })).toBe(false);
    writeFileSync(ledger, row(head, 'pass') + '\n');
    expect(headMoveRank(root, 0).wanted({ ...p, draft: true })).toBe(true);
    expect(headMoveRank(root, 0).order({ ...p, draft: true })).toBeGreaterThan(headMoveRank(root, 0).order({ ...p, number: 2 }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a draft selected for a spare place is accepted by the worker without changing its draft state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clash-draft-'));
  try {
    const p = { number: 1, head: 'a'.repeat(40), state: 'OPEN', base: 'main', headRef: 'pr', title: 'change', headMove: 'CONFLICTING', draft: true } as PrInfo;
    expect(eligibleMove(p)).toBe(false); expect(eligibleMove(p, true)).toBe(true);
    let seen = false;
    await runHeadMoveJob(root, p, 10, () => 11, async () => p, () => false, async x => { seen = x.draft; });
    expect(seen).toBe(true); expect(p.draft).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
