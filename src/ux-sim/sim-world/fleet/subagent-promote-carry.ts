// SUBAGENT-PROMOTE-CARRY: a subagent that cannot deliver hands its goal to a child harness with its saved files and the refusal.
// The conductor's autopsy and placement are real; the host, the checkpoint store and the launch are synthetic.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeAutopsy, nodePlace, readLedger, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40), RED = "incomplete blocked · pre-push-tsc-red — push refused.\nsrc/part.ts(35,8): error TS2345: wrong argument · turns 3";
export function promoteCarryScene(root: string, kind: 'saved' | 'nothing-saved' | 'again') {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const p = loadFleetConductorPolicy(), at = '2026-12-22T00:00:00.000Z';
  const launched: { kind?: string; text: string; base?: string }[] = [], seeded: string[] = [];
  const ports = {
    hosts: () => ['synthetic-host'], batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
    accountPin: () => ({ account: null, why: 'synthetic' }),
    launch: (_host, _batch, goals, _env, body) => { launched.push(...goals.map(g => ({ kind: body, text: g.goal, base: g.base }))); return { ok: true, detail: 'synthetic' }; },
    fetchCheckpoints: () => ({ ok: true, refs: kind === 'nothing-saved' ? [] : [{ goal: 'part', head: HEAD, base: 'b'.repeat(40), reason: 'ended unfinished' }] }),
    seedResume: (_host, ck) => { seeded.push(ck.head); return { ok: true, ref: 'refs/synthetic' }; },
  } satisfies Partial<ConductorPorts>;
  const d: ConductorDeps = { dir, runId: 'promote', now: new Date('2026-12-22T01:00:00.000Z'), checkpoint: loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))),
    policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 } }, ports: ports as unknown as ConductorPorts };
  const goal: GoalRow = { id: 'part', title: 'part', done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '',
    status: 'autopsy', at, attempts: 0, triedHosts: [], host: 'synthetic-host', goal: 'Make the part.', isolationTags: ['verb:make'], isolationLevel: 'L2b', summary: RED };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { part: goal }, batches: {}, pregates: {} }));
  nodeAutopsy(d);
  if (kind === 'again') {
    // The child harness fails too: the subagent's refusal is no longer the thing to fix.
    const l = readLedger(d); Object.assign(l.goals.part!, { status: 'autopsy', summary: 'RED test assertion failed' });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l)); nodeAutopsy(d);
    const g = readLedger(d).goals.part!; return { ok: g.isolationLevel === 'L3' && !g.promotion && g.attempts === 1, row: g };
  }
  nodePlace(d);
  const row = readLedger(d).goals.part!, sent = launched[0];
  const told = !!sent && sent.kind === 'child-harness' && sent.text.includes('TS2345') && sent.text.endsWith('Make the part.') && row.attempts === 0;
  const work = kind === 'saved' ? seeded[0] === HEAD && !!sent?.text.includes(HEAD) && !!sent.base : !seeded.length && !sent?.base;
  return { ok: told && work && launched.length === 1, launched, seeded, row };
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['saved', 'nothing-saved', 'again'] as const).map(kind => ({
  id: { saved: 'SUBAGENT-PROMOTE-CARRY', 'nothing-saved': 'SUBAGENT-PROMOTE-CARRY-NO-WORK', again: 'SUBAGENT-PROMOTE-CARRY-ONCE' }[kind],
  title: `A promoted goal carries its work and the refusal: ${kind}`,
  async run(ctx) { const r = promoteCarryScene(join(ctx.universeRoot, kind), kind); ctx.recorder.event('promote-carry', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'promotion mismatch', diff: JSON.stringify(r) }; },
}));
