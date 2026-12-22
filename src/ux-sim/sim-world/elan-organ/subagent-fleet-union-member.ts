import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from '../../../kit/elan-organ/brain.js';
import { driveLiveOrgan, type CaptainPlacement } from '../../../kit/elan-organ/live.js';
import { captainFleetOpen } from '../../../kit/elan-organ/live-wiring.js';
import { unionMemberStart } from '../../../kit/elan-organ/union-members.js';
import { parseOrganSpec, withVerbCalls } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { loopVoicePolicy } from '../../../loop-agent/role-llm.js';
import { fileLeaseStore, foldLeases, releaseLease, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { goalCell, loadAssignPolicy } from '../../../worker/assign.js';
import type { BodyFact, BodyKind } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-SUBAGENT-FLEET-UNION-MEMBER-PROOF', 'L1 Mixed union includes two subagent receipts', 'happy'],
  ['SUBAGENT-UNION-MEMBER-FAILURE', 'L2 Failed subagent is re-hired as another body', 'failure'],
  ['SUBAGENT-UNION-MEMBER-PROMOTION', 'L2 Over-level member emits promotion before isolated execution', 'promotion'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, title, mode]) => ({
  id, title,
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, 'elan-organ-cross-host.facts.yaml'), 'utf8'));
    let clock = Date.parse(world.startedAt);
    const base = parseOrganSpec(readFileSync(join(import.meta.dir,
      '../../../../graphs/loop-agents/_organs/land-repair/organ.yaml'), 'utf8')).spec!;
    const units = ['part-a', 'part-b', 'part-c', 'part-d'].map(id => ({ id, goal: `Verify ${id}` }));
    const spec = withVerbCalls({ ...base, members: base.members.map(m => m.kind === 'task' ? { ...m, max: units.length } : m) }, shippedVerbCatalog().catalog);
    const store = fileLeaseStore(join(ctx.universeRoot, 'leases.jsonl'));
    const rows: Record<string, unknown>[] = [];
    const launches: { unit: string; kind: BodyKind }[] = [];
    const outputs = new Map<string, string>();
    const kinds: BodyKind[] = ['in-process', 'child-harness', 'hand-tab'];
    const bodies: BodyFact[] = kinds.map((kind, i) => ({ id: `fixture-${kind}`, kind,
      host: world.hosts[i % world.hosts.length], universe: 'test', online: true,
      ramTotalMb: 64000, ramFreeMb: 60000, cpus: 16, load1: 0 }));
    const start = unionMemberStart({
      world: { bodies: () => bodies, account: () => ({ concurrency: null, factor: 1 }), now: () => clock,
        store: (key, value) => { outputs.set(key, value); return key; } },
      admit(req) {
        const unit = req.units[0]!.id;
        const isolated = mode === 'promotion' && unit === 'part-a';
        return { universe: 'test', payer: null,
          shape: unit === 'part-d' ? 'interactive' : 'light',
          bodies: unit === 'part-d' ? ['hand-tab'] : unit === 'part-c' || isolated
            ? ['child-harness'] : ['in-process', 'child-harness'] };
      },
      async open(req, body) {
        const unit = req.units[0]!.id;
        launches.push({ unit, kind: body.kind });
        return { elan: `fixture-member-${launches.length}`, done: Promise.resolve({
          verdict: mode === 'failure' && unit === 'part-a' && body.kind === 'in-process' ? 'failed' : 'done',
          reason: 'Synthetic member outcome', artifacts: [],
        }) };
      },
      record: row => { rows.push(row); ctx.recorder.event(String(row.kind), row); },
    });
    let state: OrganState | null = null;
    let board = emptyBoard();
    const result = await driveLiveOrgan({ spec, units, maxTicks: 16, tickEveryMs: 1 }, {
      start, now: () => new Date(clock), sleep: async () => { await new Promise(r => setTimeout(r, 0)); }, emit: () => {},
      door: { open: captainFleetOpen({ policy: loadAssignPolicy()!, store, now: () => clock,
        silenceMin: writerLeaseSilenceMin() }, spec.id, slot => slot, world.hosts[0]),
        release(_, slot) { const cell = goalCell(slot); releaseLease(store, { version: cell.version, cell: cell.id, seat: spec.id, nowMs: clock }); } },
      brainOf: need => elanBrain({ agent: need.template! }, loopVoicePolicy(), liveRouteLookup(), loadBrainFamilies()),
      autopsy: async () => 'recover',
      async tick(facts, now, deps) {
        const next = await organTick(spec, state, facts, board, now, deps);
        state = next.state; board = next.board; clock += 60_000; return next;
      },
    });
    const receipts = rows.filter(r => r.kind === 'union.member.receipt');
    assert.equal(receipts.filter(r => r.ok).length, 4, JSON.stringify({ launches, receipts, moves: result.moves }));
    assert.equal(outputs.size, receipts.length);
    assert.ok([...foldLeases(store.read()).values()].every(row => row.endedAt));
    const saved = result.events.filter(e => e.type === 'memory.saved');
    assert.equal(saved.length, 1);
    const placements = saved[0]!.placements as CaptainPlacement[];
    assert.ok(placements.some(r => r.body.startsWith('child-harness:')));
    assert.ok(placements.some(r => r.body.startsWith('hand-tab:')));
    if (mode === 'happy') {
      assert.equal(placements.filter(r => r.body.startsWith('subagent:')).length, 2);
      assert.equal(receipts.filter(r => r.body === 'in-process' && r.ok).length, 2);
    } else if (mode === 'failure') {
      assert.deepEqual(launches.filter(r => r.unit === 'part-a').map(r => r.kind), ['in-process', 'child-harness']);
      assert.equal(receipts.filter(r => !r.ok).length, 1);
      assert.ok(rows.some(r => r.kind === 'union.member.promotion' && r.reason === 'member-failed'));
    } else {
      assert.deepEqual(launches.filter(r => r.unit === 'part-a').map(r => r.kind), ['child-harness']);
      assert.ok(rows.some(r => r.kind === 'union.member.promotion' && r.reason === 'isolation-admission'));
    }
    return { ok: true };
  },
}));
