import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildShipInput, harvestChores, ledgerPath, nodeHarvest, nodePass, nodePlace, readLedger, takeShipTicketsFromLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

const id = 'END-NAMES-WHAT-IS-LEFT';
const head = 'a'.repeat(40);
const proof = { kind: 'test' as const, ref: 'test/scene', status: 'exists' as const };
const contract = { contract: 'goal-contract@1' as const, goal: id, sim: { device: 'supervisors', status: 'exists' as const },
  core: [{ id: 'D1', claim: 'the code works', security4: 'none' as const, proof }, { id: 'D2', claim: 'the scene works', security4: 'none' as const, proof }], edges: [], universe: [] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'An unfinished condition stays on its cell and becomes its one next step', async run(ctx) {
  let answer = '', criterion = 'the code and scene work';
  const added: string[] = [];
  const r = rig(join(ctx.universeRoot, 'conductor'), id, () => true, {
    readBatch: () => answer,
    cellAdd: c => { throw new Error(`a cell of its own: ${c.id}`); },
    pieceNote: (fits, line) => { if (!fits({ id })) return null; if (!added.includes(line)) added.push(line); return id; },
    boardList: () => [{ id, doneCriterion: criterion }],
    boardSet: (_id, _version, done) => { criterion = done; return true; },
    shipToHq: () => ({ ok: true, pr: 22, head }),
  });
  const d = r.d(new Date('2026-12-23T00:00:00Z'));
  const l = readLedger(d); l.goals[id]!.contract = contract; writeFileSync(ledgerPath(d), JSON.stringify(l));
  r.hosts = ['worker']; nodePlace(d);
  assert.match(r.launches[0]!.goals[0]!.goal, /DONE_CONDITION/);
  answer = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary: `CAPSULE_SHIP ${id} branch=fleet/work head=${head}`, reply: 'DONE_CONDITION D1 proven tests pass\nDONE_CONDITION D2 not-done scene missing'  }] });
  nodeHarvest(d);
  const harvested = readLedger(d);
  assert.match(harvested.goals[id]!.rest ?? '', /D2.*not-done: scene missing/);
  const job = takeShipTicketsFromLedger(d, harvested)[0]!;
  const built = buildShipInput(d, job); assert.ok(built.ok); assert.match(built.input.body, /part.*not all conditions/s);
  await harvestChores(d); await harvestChores(d);
  assert.deepEqual([added, readLedger(d).goals[id]!.steps?.map(s => s.pieces.map(p => p.claim))], [[`Open after ${id}, for the next body: the scene works (not-done: scene missing)`], [['the scene works']]]);
  const after = readLedger(d);
  after.pregates['22'] = { pr: 22, state: 'merged', tried: [], requeues: 0, head, at: d.now.toISOString(), cell: id, version: '0.4.12', world: 'supervisors' };
  writeFileSync(ledgerPath(d), JSON.stringify(after));
  await nodePass(d);
  assert.match(criterion, /part: REST:.*scene missing/);
  assert.doesNotMatch(criterion, /eln sim run/);
  assert.match(readFileSync(ledgerPath(d), 'utf8'), /restRegistered/);
  return { ok: true };
} }];
