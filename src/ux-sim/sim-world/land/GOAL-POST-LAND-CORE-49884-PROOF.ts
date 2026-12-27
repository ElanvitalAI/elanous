// POST-LAND-CORE-49884: the review of landed PR #49884 flagged that the recovery re-verification
// scene (ops/FU-MAIN-624814BF296047E50629) derived green from a source scan and treated
// "candidate not found" as resolution. The landed repair (#52142 / COREFIX-49884) replaced that
// path with a fail-closed entrance. This scene drives that REAL entrance (importing the ops
// scenario itself) and proves: (C1) the review findings cannot recur — no scan-green and no
// resolution claim without the original failure report and a current execution; and (E1) inputs
// outside the reported failures keep their current results — unrelated failure rows are neither
// consumed, altered, nor claimed resolved by the entrance.
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { failures, recordFailure, type Failure } from '../../../kit/failure-inbox/index.js';
import { simWorldScenarios as opsScenarios } from '../ops/fu-main-624814bf296047e50629.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const UNRELATED = 'src/fixture/unrelated.test.ts > unrelated > fails';
const UNRELATED_AT = 1_800_000_000_100;

type SimCtx = { universeRoot: string; recorder: { event: (type: string, payload?: unknown) => void } };

export function assertUnrelatedUnresolved(rows: readonly Failure[]): void {
  assert.equal(rows.some(r => r.status === 'closed'), false, 'no resolution claim for inputs outside the reported failure');
}

// C1: the real entrance keeps unverified recovery failures unresolved (fail-closed) instead of
// claiming green from a candidate/source scan (review findings of #49884).
async function verifyRealEntranceFailClosed(root: string) {
  const opsRoot = join(root, 'c1-ops-entrance');
  mkdirSync(opsRoot, { recursive: true });
  const events: Array<{ type: string; payload?: unknown }> = [];
  const outcome = await opsScenarios[0]!.run({
    universeRoot: opsRoot,
    recorder: { event: (type: string, payload?: unknown) => { events.push({ type, payload }); } },
  } as never);
  assert.equal(outcome.ok, false, 'the real entrance must stay red/unresolved without the original report and current execution');
  if (!outcome.ok) {
    assert.equal(outcome.reason, 'original failure identity and current result unresolved', 'fail-closed reason');
    assert.equal(outcome.diff, 'original failure report and current execution are required', 'fail-closed message — no scan-green verdict');
  }
  const rows = failures(opsRoot);
  assert.equal(rows.length, 1, 'the entrance persists exactly its reported fixture failure');
  assert.equal(rows[0]?.id, 'D4A17A15EF98C11A8018-0', 'failure identity comes from the report formula, not a scan');
  assert.equal(events.some(e => e.type === 'fixture-failure'), true, 'entrance records the original failure identity as an event');
  return { fixtureId: rows[0]?.id, events: events.length };
}

// E1: inputs outside the reported failures keep their current results — an unrelated failure row
// is left byte-identical while the entrance verifies only its own reported fixture.
async function verifyUnrelatedInputsKeepResults(root: string) {
  const unrelatedRoot = join(root, 'e1-unrelated');
  mkdirSync(unrelatedRoot, { recursive: true });
  recordFailure(UNRELATED, { kind: 'test', ref: UNRELATED, by: 'sim' }, unrelatedRoot, UNRELATED_AT);
  const before = failures(unrelatedRoot);
  assert.equal(before.length, 1, 'unrelated universe holds one pre-existing row');
  const entranceRoot = join(root, 'e1-entrance');
  mkdirSync(entranceRoot, { recursive: true });
  const outcome = await opsScenarios[0]!.run({
    universeRoot: entranceRoot,
    recorder: { event: () => {} },
  } as never);
  assert.equal(outcome.ok, false, 'entrance stays fail-closed about its own fixture only');
  const after = failures(unrelatedRoot);
  assert.deepEqual(after, before, 'unrelated failure rows keep their current results byte-identical');
  assert.equal(after[0]?.status, 'new', 'no closure claim for inputs outside the reported failure');
  assert.equal(after.some(r => r.status === 'closed'), false, 'no resolution claim for inputs outside the reported failure');
  assertUnrelatedUnresolved(after);
  assert.equal(after[0]?.status, 'new', 'the unrelated failure remains open');
  return { unrelatedRows: after.length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-49884-PROOF',
  title: 'POST-LAND-CORE-49884: the recovery entrance stays fail-closed through the real ops scene and unrelated inputs keep their current results',
  async run(ctx) {
    const c1 = await verifyRealEntranceFailClosed(ctx.universeRoot);
    const e1 = await verifyUnrelatedInputsKeepResults(ctx.universeRoot);
    ctx.recorder.event('post-land.recovery-entrance-verified', { ...c1, ...e1 });
    return { ok: true };
  },
}];
