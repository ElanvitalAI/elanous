import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeHarvest, readLedger, loadFleetConductorPolicy, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { proofRepairBrief } from '../../../kit/fleet-conductor/light-repair.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';
import { runGoalFlow } from '../../../land-graph/goal-flow/live.js';
import type { FlowPorts, FlowRow } from '../../../land-graph/goal-flow/index.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'The scene land/EXAMPLE looks at the promised behavior.';
const product = 'The product saves the result.';
const refusal = 'proof only: CELL-1 asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.';
const head = 'a'.repeat(40), pr = 57980;
const quote = (s: string) => `PROOF_ONLY_ANSWER: tests only — "${s}"`;

async function seed(root: string, n: number, ctx: Parameters<SimWorldScenario['run']>[0]) {
  const dir = join(root, `fleet-${n}`); mkdirSync(dir, { recursive: true });
  const id = `LAND-REPAIR-${pr}`, at = new Date('2026-12-26T15:40:00Z').toISOString();
  let body = '', headNow = head, clock = 0, repairs = 0;
  let cell: { title: string; doneCriterion: string; body?: string } | null = { title: 'The scene of EXAMPLE', doneCriterion: scene };
  const rows: FlowRow[] = [];
  const policy = loadFleetConductorPolicy();
  const runHarvest = (answer: string, suffix: string) => {
    const batch = `b-${suffix}`, g = { id, kind: 'land-repair', title: id, version: 'test', world: 'land', priority: 'P0', done: '', route: 'goal', why: '', ownPrRefused: refusal, status: 'placed', batch, host: 'spot', attempts: 0, at, triedHosts: [] };
    const b = { id: batch, at, host: 'spot', state: 'placed', goals: [id], account: null, gateway: true, executionPath: 'subagent', gatewayRepair: { pr, branch: 'fleet/example', head: headNow } };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: g }, batches: { [batch]: b }, pregates: {} }));
    const ports = { hosts: () => ['spot'], readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', summary: 'nothing to ship', reply: answer }] }),
      repairWhy: () => refusal, proofRepairCell: () => cell, writeProofOnlyLine: (_pr: number, expected: string, _cell: string, line: string) => { if (expected !== headNow) return false; body += `\n${line}\n`; return true; },
      prView: () => ({ state: 'OPEN', isDraft: false, head: headNow }), } as unknown as ConductorPorts;
    const deps = { dir, now: new Date(at), policy, ports, runId: batch };
    nodeHarvest(deps);
    return readLedger(deps).goals[id]!;
  };
  const proof = () => proofOnly([{ path: 'test/example.test.ts', removed: '' }], { kinds: [{ name: 'tests', paths: [/^test\//] }] as never, extra: /^test\//, exemptKinds: [], exemptIds: /^$/, body, names: ['CELL-1'], cells: [{ id: 'CELL-1', kind: 'code', owner: 'TC' }] });
  const ports: FlowPorts = {
    implemented: async () => pr, headOf: async () => headNow,
    gate: async name => name === 'review' && proof() ? { ok: false, code: 'proof-only', why: refusal } : { ok: true, evidence: 'pass' },
    repair: async () => { repairs++; const g = runHarvest(quote(scene), `scene-${n}`); assert.equal(g.status, 'done'); return null; },
    repairResolved: async () => !proof(), proofOnlyOwner: () => 'TC', seats: async () => {},
    landed: async () => ({ ok: true, landed: true, evidence: 'landed' }), confirm: async () => ({ ok: true, evidence: 'main' }),
    rows: () => rows, record: row => rows.push(row), now: () => clock, sleep: async ms => { clock += ms; },
  };
  const walked = await runGoalFlow(ports, true);
  assert.equal(walked.green, true); assert.equal(repairs, 1); assert.match(body, /Changes: tests only —/); assert.equal(proof(), null);
  body = ''; cell = { title: 'Repair the product', doneCriterion: product };
  const brief = proofRepairBrief(refusal, ['test/example.test.ts'], () => cell);
  assert.ok(brief.includes(product) && brief.includes('Write no scene about this refusal'));
  const denied = runHarvest(quote(scene), `product-${n}`); assert.notEqual(denied.status, 'done'); assert.match(denied.summary ?? '', /quoted sentence is not in the cell text/); assert.ok(proof());
  cell = null; const unread = runHarvest(quote(scene), `unread-${n}`); assert.match(unread.summary ?? '', /cell text could not be read/); assert.ok(proof());
  cell = { title: 'The scene of EXAMPLE', doneCriterion: scene }; const absent = runHarvest(quote('invented sentence'), `absent-${n}`); assert.match(absent.summary ?? '', /quoted sentence is not in the cell text/); assert.ok(proof());
  cell = { title: 'Repair the product', doneCriterion: product }; rows.length = 0; repairs = 0;
  const stopped = await runGoalFlow({ ...ports, repair: async () => { repairs++; headNow = 'b'.repeat(40); return null; } }, true);
  assert.equal(stopped.green, false); assert.equal(repairs, 1);
  const ownerRows = rows.filter(r => r.node === 'decide' && r.outcome === 'person'); assert.equal(ownerRows.length, 1); assert.match(ownerRows[0]!.why!, /CELL-1, owner TC/);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x)).filter(x => x.kind === 'proof-only-answer');
  assert.equal(events.length, 4); ctx.recorder.event('proof-only.seed', { seed: n, events, owner: ownerRows[0] });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'PROOF-ONLY-ENDS-IN-ONE-REPAIR', title: 'HQ judges the answer and the walk stops repeated refusals', async run(ctx) {
  try { for (const n of [1, 2]) await seed(ctx.universeRoot, n, ctx); return { ok: true }; }
  catch (e) { return { ok: false, diff: String(e) }; }
} }];
