import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const cell = 'HOT-FILE-SPLIT-RED-RECEIPT-736136';

test.each(['GOAL-LIFE-CHAIN', 'GOAL-LIFE-CHAIN-EDGE'])('%s runs through the land product entrance', async (scenario) => {
  const runDir = mkdtempSync(join(tmpdir(), 'goal-life-chain-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'land', seed: 1, engine: 'graph', only: scenario, runDir,
      packRoot: worlds, expectFile: join(worlds, 'expect', 'land', 'red-receipt-hot-split.json'), expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ verdict: 'pass', scenario })]);
    const events = readFileSync(join(rows[0]!.dir, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    expect(events.some(row => row.kind === 'done-when' && row.data.pass === true)).toBe(true);
    const ledger = readFileSync(join(runDir, '.universe', scenario, 'land-graph', 'receipts.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    expect(ledger.map(row => row.kind)).toEqual(expect.arrayContaining(['contract', 'proof', 'pregate', 'review', 'train', 'land']));
    // the proof/pregate puts of four heads with one own diff fold into one row each (twins)
    expect(ledger.filter(row => row.kind === 'pregate')).toHaveLength(1);
    const { goal, pr, odi } = ledger[0];
    expect(goal).toBe('goal-life-chain');
    expect(pr).toBe(17);
    expect(odi).toMatch(/^[0-9a-f]{40}$/);
    for (const row of ledger) {
      expect({ goal: row.goal, pr: row.pr, odi: row.odi }).toEqual({ goal, pr, odi });
      expect(row.id).toMatch(new RegExp(`^${row.kind}:${odi.slice(0, 8)}:[0-9]+$`));
    }
    // the contract row stays at the first head; train and land carry the landed head — one chain across the head changes
    const heads = ledger.map(row => row.head);
    expect(heads[0]).not.toBe(heads.at(-1));
    const observed = events.find(row => row.kind === 'life-chain-observed')?.data;
    expect(observed?.heads).toHaveLength(4);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);

test('the land pack records the synthetic seven-day before and after receipt', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-hot-split-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'land', seed: 1, engine: 'graph', only: cell, runDir,
      packRoot: worlds,
      expectFile: join(worlds, 'expect', 'land', 'red-receipt-hot-split.json'),
      expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ verdict: 'pass', scenario: cell })]);
    const records = readFileSync(join(runDir, cell, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const measured = records.filter(row => row.kind === 'feature-overlap.hot-split' && row.data.event === 'measured');
    expect(measured).toEqual([expect.objectContaining({
      data: expect.objectContaining({ cell, file: 'src/land-graph/red-receipt.ts', before: 15.11, after: 0.5, decreased: true }),
    })]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
