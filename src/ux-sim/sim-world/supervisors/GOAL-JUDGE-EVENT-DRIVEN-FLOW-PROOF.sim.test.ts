import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-JUDGE-EVENT-DRIVEN-FLOW-PROOF.js';

test('60 mixed receipt pairs sign once each without ticks', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'decision-shards-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { subscribe } from '../../../kit/judge-queue/events.js';
import { decisionFlow, type Wake } from '../../../kit/judge-queue/flow.js';

test('real subscriptions deliver snapshot deltas and completed ledger lines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-listen-'));
  const snapshot = join(root, 'snapshot');
  const land = join(root, 'land-graph/ledger.jsonl'), desk = join(root, 'gate-desk/events.jsonl');
  for (const dir of ['land-graph', 'gate-desk']) mkdirSync(join(root, dir));
  for (const file of [snapshot, land, desk]) writeFileSync(file, '');
  const seen: Wake[] = [], errors: unknown[] = [];
  let heads = new Map([[1, 'a']]);
  const stop = subscribe({ root, snapshot, green: root, interval: 25, heads: () => heads,
    job: key => ({ kind: key, params: { pr: '1' } }),
  }, e => seen.push(e), e => errors.push(e));
  try {
    heads = new Map([[1, 'b'], [2, 'c']]);
    appendFileSync(snapshot, 'next');
    appendFileSync(land, '{"mode":"live","pr":1}\n{"mode":"live"');
    appendFileSync(desk, '{"ev":"done","key":"pr-facts"}\n{"ev":"done","key":"sim-scene"}\n');
    for (let n = 0; n < 100 && seen.length < 5; n++) await Bun.sleep(20);
    expect(seen.map(e => e.kind).sort()).toEqual(['evidence', 'facts', 'head', 'ledger', 'opened']);
    appendFileSync(land, ',"pr":2}\n');
    for (let n = 0; n < 100 && seen.length < 6; n++) await Bun.sleep(20);
    expect(seen.at(-1)).toEqual({ kind: 'ledger', pr: 2 });
    expect(errors).toEqual([]);
  } finally { stop(); rmSync(root, { recursive: true, force: true }); }
});

test('one stalled shard cannot hold the rest of the queue', async () => {
  const stalled = Promise.withResolvers<void>(), next = Promise.withResolvers<void>();
  const seen = new Set<string>();
  const flow = decisionFlow(e => [e.cell!], async ({ cell }) => {
    if (cell === '0') await stalled.promise;
    seen.add(cell);
    if (cell === '59') next.resolve();
  }, e => { throw e; });
  for (let i = 0; i < 60; i++) flow.push({ kind: 'facts', cell: String(i) });
  await next.promise;
  expect(seen.has('0')).toBe(false);
  stalled.resolve();
  await flow.idle();
  expect(seen.size).toBe(60);
});
