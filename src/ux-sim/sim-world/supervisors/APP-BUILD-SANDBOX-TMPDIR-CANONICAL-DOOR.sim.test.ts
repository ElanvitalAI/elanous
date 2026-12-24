import { expect, test } from 'bun:test';
import { simWorldScenarios } from './APP-BUILD-SANDBOX-TMPDIR-CANONICAL-DOOR.js';
import type { SimWorldScenarioContext } from '../types.js';
import { checkCoreEdgeProof } from '../../../kit/principles-lint/core-edge-proof.js';

const ref = 'supervisors/APP-BUILD-SANDBOX-TMPDIR-CANONICAL-DOOR';
const proof = { kind: 'sim', ref, status: 'exists' };
const contract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'Measure canonical sandbox temp paths', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'EPERM and wrong input are refused', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Run the shipped verifier', proof }] };

test('cell-door core-edge-proof accepts both direct product imports', () => {
  const result = checkCoreEdgeProof('cell-door', { subject: 'cell', id: 'APP-BUILD-SANDBOX-TMPDIR-CANONICAL',
    dispatchKind: 'code', contract, targetPaths: ['src/graph-runner/app-build/build-execution.ts', 'src/graph-runner/app-build/contracts.ts'] });
  expect(result.error).toBeUndefined();
}, 120_000);

test('canonical tmpdir and failing test cross the shipped verifier boundary', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event(_name: string, value: unknown) { events.push(value); } } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(1);
}, 120_000);
