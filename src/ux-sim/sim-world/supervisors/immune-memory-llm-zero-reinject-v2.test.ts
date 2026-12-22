import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as llm from '../../../llm.js';
import { convergeEvents, reinforce, loadMemoryPolicy, recall } from '../../../kit/immune/memory-ledger.js';
import { signatureKey } from '../../../kit/immune/types.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './immune-memory-llm-zero-reinject-v2.js';

for (const scene of simWorldScenarios) for (const seed of [1, 2]) test(`${scene.id} seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'immune-reinject-'));
  const calls = [spyOn(llm, 'streamLLM'), spyOn(llm, 'streamLLMWithTools')];
  try {
    const outcome = await scene.run({ universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(outcome).toEqual({ ok: true });
    for (const call of calls) expect(call).not.toHaveBeenCalled();
  } finally {
    for (const call of calls) call.mockRestore();
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('legacy failure memory cannot swallow a successful retry or count its receipt twice', () => {
  const signature = { zone: 'queue' as const, antigen: 'car-left-queue', cause: 'unloaded', target: '17' };
  const treatment = { action: 'requeue', target: '17', undo: 'drop-row' };
  const at = '2026-12-21T10:00:00.000Z';
  const id = `queue:17:${at}`;
  const legacy = reinforce(signatureKey(signature), { at, eventId: id, result: 'failure' }, treatment);
  const pending = convergeEvents([
    { signature, treatment, at, eventId: `${id}:failure:${at}`, outcome: 'failure' },
    { signature, treatment, at, eventId: id, outcome: 'success' },
  ], [legacy]);
  expect(pending).toHaveLength(1);
  const hit = recall(signature, [legacy, ...pending], loadMemoryPolicy(), Date.parse(at));
  expect(hit.kind).toBe('hit');
  if (hit.kind === 'hit') expect(hit.row.body.successRate).toBe(0.5);
});
