import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { enqueueUndoMeasurement } from '../../../kit/undo-records/measurement-goal.js';
import { buildShipInput, loadFleetConductorPolicy, readLedger, takeShipTicketsFromLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import type { SimWorldScenario } from '../types.js';

export async function proveUndoShipment(root: string, probeRefusal = false): Promise<string | undefined> {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  assert.equal(enqueueUndoMeasurement(root, { cell: 'CELL', rows: ['C1'] }), true, 'enqueue succeeds');
  assert.equal(enqueueUndoMeasurement(root, { cell: 'CELL', rows: ['C1'] }), true, 'repeat enqueue joins the existing goal');
  const ledger = readLedger({ dir });
  assert.equal(Object.keys(ledger.goals).length, 1, 'repeat enqueue does not duplicate the goal');
  const generated = Object.values(ledger.goals)[0]!;
  assert.equal(generated.status, 'verified', 'external goal is verified');
  const text = generated.goal!;
  assert.equal(text.split('\n')[0], 'UNDO-MEASURE-0ee01f4e20a796e9cbc65c2e', 'first line remains the deduplication identifier');
  const legacy = 'UNDO-MEASURE-0ee01f4e20a796e9cbc65c2e\nMeasure the missing undo records for board cell CELL, rows C1. Read the cell contract and landed product changes; prepare take-out patches for each independent promise and run sim undo-measure on an eligible pool host. Verify the resulting sealed records answer the judge. Do not change the product merely to make the measurement pass.';
  const sent: { title: string; branch: string }[] = [];
  const ports = { shipToHq: (input: { title: string; branch: string }) => { sent.push(input); return { ok: true, pr: 101, head: 'a'.repeat(40) }; } } as unknown as ConductorPorts;
  const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy: loadFleetConductorPolicy(), ports, runId: 'undo-proof' };
  const row = (id: string, goal: string, title: string) => ({ ...generated, id, goal, title, status: 'ship' as const, summary: 'finished', ship: { host: 'worker', branch: `fleet/${id}`, tries: 0 } });
  ledger.goals = { NEW: row('NEW', text, generated.title), LEGACY: row('LEGACY', legacy, 'Stored legacy title'), BAD: row('BAD', 'unrelated headingless goal', 'Board title'), INVALID: row('INVALID', legacy, 'none') };
  const jobs = takeShipTicketsFromLedger(d, structuredClone(ledger));
  const inputs = Object.fromEntries(jobs.map(job => [job.goalId, buildShipInput(d, job)]));
  if (probeRefusal) {
    ledger.goals = { LEGACY: ledger.goals.LEGACY! };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const round = await nodeShipRound(d);
    assert.equal(sent.length, 0, 'a refused legacy goal never reaches HQ');
    return round.shipped.LEGACY;
  }
  assert.equal(inputs.LEGACY?.ok, true, 'legacy ticket has a PR title, not push-refused');
  assert.equal(inputs.NEW?.ok, true, 'new ticket has a PR title, not push-refused');
  assert.equal(inputs.BAD?.ok, false, 'unrelated headingless goal is refused');
  assert.equal(inputs.INVALID?.ok, false, 'invalid legacy title is refused');
  assert.equal(text.includes('\n# Measure undo records for CELL\n'), true, 'new goal has a meaningful level-one heading');
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
  await nodeShipRound(d);
  await nodeShipRound(d);
  assert.deepEqual(sent.map(({ title, branch }) => ({ title, branch })).sort((a, b) => a.branch.localeCompare(b.branch)), [
    { title: 'Stored legacy title', branch: 'fleet/LEGACY' },
    { title: 'Measure undo records for CELL', branch: 'fleet/NEW' },
  ], 'both branches ship to HQ with PR titles');
  assert.deepEqual([generated.status, text.split('\n')[0], text.includes('\n# Measure undo records for CELL\n'), inputs.NEW?.ok, inputs.LEGACY?.ok, sent.length], ['verified', 'UNDO-MEASURE-0ee01f4e20a796e9cbc65c2e', true, true, true, 2], 'C1 generated and legacy undo goals reach HQ');
  assert.deepEqual([text.split('\n')[0], text.includes('\n# Measure undo records for CELL\n')], ['UNDO-MEASURE-0ee01f4e20a796e9cbc65c2e', true], 'W1 identifier and meaningful heading');
  assert.deepEqual([inputs.NEW?.ok, inputs.LEGACY?.ok, sent.map(({ title, branch }) => [title, branch]).sort()], [true, true, [['Measure undo records for CELL', 'fleet/NEW'], ['Stored legacy title', 'fleet/LEGACY']]], 'W2 both tickets and branches ship with titles');
  assert.deepEqual([inputs.BAD?.ok, inputs.INVALID?.ok], [false, false], 'W3 unrelated and invalid-title goals are refused');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-B044D247-22348-1-PROOF', title: 'Undo measurement goals ship with valid titles',
  async run(ctx) {
    try {
      await proveUndoShipment(join(ctx.universeRoot, 'undo-shipment'));
      // source: src/ux-sim/sim-world/supervisors/GOAL-ELAN-TRAIN-MANAGER-CLEAR-49212-9AF1FBC89E01-PROOF.ts
      const child = spawnSync(process.execPath, [resolve(import.meta.dir, 'goal-case-repair-b044d247-22348-1-proof.fixture.ts'), join(ctx.universeRoot, 'undo-without-repair')], { encoding: 'utf8', timeout: 120_000 });
      assert.equal(child.status, 0, `mutation subprocess failed: ${child.stderr}`);
      const mutant = JSON.parse(child.stdout.trim()) as { mutated: number; refusal: string };
      assert.deepEqual([mutant.mutated > 0, mutant.refusal], [true, 'failed: Goal heading is missing; pull request creation refused.'], 'W4 removing legacy recognition reproduces push-refused');
      ctx.recorder.event('undo goals shipped and invalid titles refused', { withoutRepair: mutant.refusal });
      return { ok: true };
    } catch (e) { return { ok: false, diff: e instanceof Error ? e.message : String(e) }; }
  },
}];
