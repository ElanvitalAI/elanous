import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policyPath } from './node.js';
import { receiptCursor } from './index.js';
import { triageInputs } from '../../cli/land-graph-cli.js';
import { pregateLaneDir } from '../receipt/index.js';

test('cached receipt evidence bypasses the red carry lookup while fresh PR metadata survives', async () => {
  const root = mkdtempSync(join(tmpdir(), 'triage-'));
  try {
    const prs = Array.from({ length: parse(readFileSync(policyPath(), 'utf8')).observe_sim.open_prs }, (_, i) => ({
      number: i + 1, state: 'OPEN' as const, head: 'current', title: 'current', draft: false,
      author: '', files: [], base: 'main', updatedAt: new Date(i).toISOString(),
    }));
    for (const p of prs) mkdirSync(join(pregateLaneDir('PREGATE-RED', root), p.number + '-old'), { recursive: true });
    const reads: number[] = [];
    const { inputs } = await triageInputs({
      stateRoot: root, listPrs: async () => prs, receipt(pr) { reads.push(pr); return null; },
    }, { seatRoot: root, cellOf: () => null }, p => p.number === prs.at(-1)!.number ? undefined :
      { green: 'cached', olderReceipt: true, redSteps: ['cached'] });
    expect(reads).toEqual([prs.length]);
    expect(inputs[0]).toMatchObject({ title: 'current', green: 'cached', olderReceipt: true, redSteps: ['cached'] });
    expect(inputs.at(-1)?.green).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('cursor rejects a new head, missing timestamp and structurally corrupt evidence', () => {
  const info = { number: 1, head: 'current', updatedAt: new Date().toISOString() };
  const row = { ...info, pr: info.number, receiptStatus: null, redSteps: [], olderReceipt: false };
  const lookup = receiptCursor([row]);
  expect(lookup(info)).toEqual({ green: null, redSteps: [], olderReceipt: false });
  expect(lookup({ ...info, head: 'new' })).toBeUndefined();
  expect(lookup({ number: info.number, head: info.head })).toBeUndefined();
  expect(receiptCursor([row, { ...row, pr: 2, updatedAt: 'broken' }])(info)).toBeUndefined();
});
