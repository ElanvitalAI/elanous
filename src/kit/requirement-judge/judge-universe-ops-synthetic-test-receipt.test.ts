import { expect, test } from 'bun:test';
import { parseGoalContract } from '../goal-contract/index.js';
import { contractEvidence } from './contract-evidence.js';

const command = 'bun test change.test.ts';
const parsed = parseGoalContract({
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'Test change', security4: 'none', proof: { kind: 'test', ref: 'change.test.ts', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'ops-synthetic', event: 'Run isolated test',
    proof: { kind: 'synthetic', ref: command, status: 'exists' } }],
});
if ('error' in parsed) throw new Error(parsed.error);
const contract = parsed.value;
const settled = (line: string, universe: 'test' | 'ops-synthetic' = 'ops-synthetic') =>
  contractEvidence({ ...contract, universe: contract.universe!.map(row => ({ ...row, universe })) },
    { sim: { need: 'none' }, focusedTests: [], eventReceipts: [line] }).passedUniverseRows?.has('U1');
const receipt = (layer: string, cmd: string, rc: string) => `E4 ${layer} 층 — runId x · 명령: ${cmd} · rc ${rc}`;

test('ops-synthetic row accepts the isolated test receipt for the exact command', () => {
  expect(settled(receipt('test', command, '0'))).toBe(true);
});
test('mismatches and failed receipts remain rejected; test rows stay isolated', () => {
  expect(settled(receipt('test', `${command} other`, '0'))).toBe(false);
  expect(settled(receipt('test', command, '1'))).toBe(false);
  expect(settled(receipt('sim', command, '0'))).toBe(false);
  expect(settled(receipt('ops-synthetic', command, '0'), 'test')).toBe(false);
  expect(settled(receipt('test', command, '0'), 'test')).toBe(true);
  expect(settled(receipt('ops-synthetic', command, '0'))).toBe(true);
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/judge-universe-ops-synthetic-test-receipt.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`supervisors scenario runs the real judge tick: ${engine}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'judge-universe-'));
    try {
      const ctx = { world: 'supervisors', scenarioId: 'JUDGE-UNIVERSE-OPS-SYNTHETIC-TEST-RECEIPT', seed: 1,
        engine, universeRoot: root, recorder: { event: () => {} }, random: () => 0.5,
        device: () => { throw new Error('unexpected device'); } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}
