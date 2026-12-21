import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { brainFor, loadBrainDoorPolicy } from '../../../kit/brain-door/index.js';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from '../../../kit/elan-organ/brain.js';
import { driveLiveOrgan, type CaptainPlacement } from '../../../kit/elan-organ/live.js';
import { captainChooser, captainFleetOpen, memberAutopsy } from '../../../kit/elan-organ/live-wiring.js';
import { parseOrganSpec, withVerbCalls } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { loopVoicePolicy } from '../../../loop-agent/role-llm.js';
import { fileLeaseStore, foldLeases, releaseLease, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { goalCell, loadAssignPolicy } from '../../../worker/assign.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-CAPTAIN-FANOUT-SMART-ROUTER',
  title: 'The captain records fleet leases and smart routing decisions for one union goal',
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, 'elan-organ-cross-host.facts.yaml'), 'utf8'));
    const hosts: string[] = world.hosts;
    const failed = ctx.seed % hosts.length;
    const base = parseOrganSpec(readFileSync(join(import.meta.dir,
      '../../../../graphs/loop-agents/_organs/land-repair/organ.yaml'), 'utf8')).spec!;
    assert.equal(base.level, 'live');
    const units = Array.from({ length: 5 }, (_, i) => ({ id: `part-${i}`, goal: `Union goal / part ${i}` }));
    const spec = withVerbCalls({ ...base, members: base.members.map(m => m.kind === 'task' ? { ...m, max: units.length } : m) },
      shippedVerbCatalog().catalog);
    const policy = loadAssignPolicy()!;
    const voice = loopVoicePolicy();
    const routes = liveRouteLookup();
    const families = loadBrainFamilies();
    const doorPolicy = loadBrainDoorPolicy();
    const owner = spec.id;
    for (const fault of [false, true]) {
      let clock = Date.parse(world.startedAt);
      let state: OrganState | null = null;
      let board = emptyBoard();
      let starts = 0;
      const store = fileLeaseStore(join(ctx.universeRoot, `leases-${fault}.jsonl`));
      const parts = { policy, store, now: () => clock, silenceMin: writerLeaseSilenceMin() };
      const survivor = hosts[1 - failed]!;
      const host = () => starts >= units.length ? survivor : hosts[(starts + failed) % hosts.length]!;
      const result = await driveLiveOrgan({ spec, units, maxTicks: 8, tickEveryMs: 1 }, {
        now: () => new Date(clock), sleep: async () => {}, emit: () => {},
        door: {
          open: captainFleetOpen(parts, owner, slot => slot, survivor),
          release(_, slot) {
            const cell = goalCell(slot);
            releaseLease(store, { version: cell.version, cell: cell.id, seat: owner, nowMs: clock });
          },
        },
        brainOf(need) {
          const choose = captainChooser({
            policy: () => doorPolicy,
            ask: ({ role, candidates = [] }) => brainFor({ role, candidates, host: host(), nowMs: clock }, {
              book: new Map(), caps: {}, usage: [], pace: {}, defaultCapPct: 100,
              routeDown: id => id === candidates[0]?.id ? 'unavailable' : null,
            }, doorPolicy.policy!),
          }, host());
          return elanBrain({ agent: need.template! }, voice, routes, families, new Set(), choose);
        },
        async start(req) {
          const placed = host();
          const elan = `member-${++starts}`;
          const preempted = fault && req.units[0]?.id === 'part-0';
          return { elan, host: placed, done: preempted ? Promise.reject(new Error('pod-vanished'))
            : Promise.resolve({ verdict: 'done' as const, reason: 'verified', artifacts: [] }) };
        },
        autopsy: reason => memberAutopsy(ctx.universeRoot, reason),
        async tick(facts, now, deps) {
          const lost = fault && starts > 0;
          const next = await organTick(spec, state, { ...facts, placement: { convener: hosts[failed]!, doctor: survivor },
            hosts: { [hosts[failed]!]: lost ? 'down' : 'up', [survivor]: 'up' } }, board, now, deps);
          state = next.state;
          board = next.board;
          clock += 60_000;
          return next;
        },
      });
      const leases = [...foldLeases(store.read()).values()];
      assert.ok(leases.every(l => l.endedAt));
      if (fault) {
        assert.deepEqual(result.moves.filter(m => m.kind === 'elect').map(m => m.by),
          ['convener:convener', 'repairer:slot-2', 'doctor:doctor']);
        assert.equal(result.events.filter(e => e.kind === 'autopsy@1' && e.route === 'recover').length, 2);
        assert.ok(result.moves.some(m => m.kind === 'unit.blocked' && m.units?.includes('part-0')));
        assert.equal(starts, 6);
        assert.equal(leases.at(-1)?.assignment?.host, survivor);
        assert.notEqual(leases[0]?.assignment?.worker, leases.at(-1)?.assignment?.worker);
        continue;
      }
      const receipts = result.events.filter(e => e.type === 'memory.saved');
      assert.equal(receipts.length, 1);
      const rows = receipts[0]!.placements as CaptainPlacement[];
      assert.equal(rows.length, 5);
      assert.equal(new Set(rows.map(r => r.host)).size, 2);
      assert.deepEqual(rows.flatMap(r => r.units).sort(), units.map(u => u.id));
      assert.equal(leases.length, 5);
      for (const row of rows) {
        const lease = leases.find(l => l.cell === goalCell(row.slot).id)!;
        assert.equal(lease.assignment?.worker, row.body);
        assert.equal(lease.assignment?.host, row.host);
        assert.equal(lease.assignment?.brain, result.elans.find(e => e.lease === row.slot)!.brain.model);
        assert.ok(row.reason.includes('skipped') && row.reason.includes(row.route) && row.reason.includes(row.host!));
      }
      ctx.recorder.event('captain.receipt', { rows });
    }
    return { ok: true };
  },
}];
