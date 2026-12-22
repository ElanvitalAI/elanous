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

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-FLEET-UNION-MEMBER',
  title: 'Captain completes a mixed union with two subagents, retry and promotion',
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, '../elan-organ/elan-organ-cross-host.facts.yaml'), 'utf8'));
    let clock = Date.parse(world.startedAt);
    const base = parseOrganSpec(readFileSync(join(import.meta.dir,
      '../../../../graphs/loop-agents/_organs/land-repair/organ.yaml'), 'utf8')).spec!;
    const units = ['part-a', 'part-b', 'retry', 'isolated', 'interactive'].map(id => ({ id, goal: `Verify ${id}` }));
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
        const isolated = unit === 'isolated';
        return { universe: 'test', payer: null,
          isolationLevel: isolated ? 'L3' : 'L1',
          shape: unit === 'interactive' ? 'interactive' : 'light',
          bodies: unit === 'interactive' ? ['hand-tab'] : isolated
            ? ['child-harness'] : ['in-process', 'child-harness'] };
      },
      async open(req, body) {
        const unit = req.units[0]!.id;
        launches.push({ unit, kind: body.kind });
        return { elan: `fixture-member-${launches.length}`, done: Promise.resolve({
          verdict: unit === 'retry' && body.kind === 'in-process' ? 'failed' : 'done',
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
    assert.equal(result.dissolved, true);
    assert.equal(result.delivered, true);
    assert.ok([...foldLeases(store.read()).values()].every(row => row.endedAt));
    const saved = result.events.filter(e => e.type === 'memory.saved');
    assert.equal(saved.length, 1);
    const placements = saved[0]!.placements as CaptainPlacement[];
    const receipts = rows.filter(r => r.kind === 'union.member.receipt');
    assert.equal(receipts.length, 6);
    assert.equal(outputs.size, 6);
    const outcomes = placements.map(({ units, slot, body }) => {
      const receipt = receipts.find(r => r.slot === slot);
      assert.ok(receipt && typeof receipt.ref === 'string' && outputs.has(receipt.ref));
      const promotion = rows.find(r => r.kind === 'union.member.promotion' && r.taskId === receipt.taskId);
      return [units.join(','), body.split(':')[0], receipt.body, receipt.ok, promotion?.reason];
    });
    assert.deepEqual(outcomes.sort((a, b) => String(a[0]).localeCompare(String(b[0]))), [
      ['interactive', 'hand-tab', 'hand-tab', true, 'isolation-admission'],
      ['isolated', 'child-harness', 'child-harness', true, 'isolation-admission'],
      ['part-a', 'subagent', 'in-process', true, undefined],
      ['part-b', 'subagent', 'in-process', true, undefined],
      ['retry', 'subagent', 'in-process', false, undefined],
      ['retry', 'child-harness', 'child-harness', true, 'member-failed'],
    ]);
    ctx.recorder.event('union.completed', { outcomes });
    return { ok: true };
  },
}];
