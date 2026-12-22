import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { driveLiveOrgan } from '../../../kit/elan-organ/live.js';
import { memberAutopsy } from '../../../kit/elan-organ/live-wiring.js';
import { parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { appendOrganEvent, readOrganEvents, readOrganState, runOrganTick } from '../../../kit/elan-organ/store.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic terminal events enter the production captain resume door. The classifier,
// graph runner, tick, and event ledger are real. No process is spawned, so setsid,
// double-fork, sync-busy, reaper, Windows and inherited-fd are not applicable.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-FANOUT-PARTIAL-AUTOPSY-PROOF',
  title: 'A resumed fanout with one failed sibling records one autopsy row',
  async run(ctx) {
    const spec = parseOrganSpec(readFileSync(join(import.meta.dir,
      '../../../../graphs/loop-agents/_organs/dev-mission/organ.yaml'), 'utf8')).spec!;
    const units = [{ id: 'one', goal: 'First part' }, { id: 'two', goal: 'Second part' }];
    for (const partial of [false, true]) {
      const root = join(ctx.universeRoot, `resume-${partial}`);
      let now = new Date('2026-12-21T00:00:00Z');
      const formed = await runOrganTick(spec, root, {
        pending: units.map(u => ({ id: u.id, since: now.toISOString() })),
        members: { convener: 'up', doctor: 'up' }, hands: null,
      }, now, { assign: async need => `elan:synthetic-${need.lease}` });
      const slots = formed.state.slots.filter(s => s.status === 'running');
      assert.equal(slots.length, 2);
      const failedSlot = slots[ctx.seed % slots.length]!;
      const released: string[] = [];
      let calls = 0;
      const result = await driveLiveOrgan({ spec, units, maxTicks: 3, tickEveryMs: 1 }, {
        door: { open: async () => { throw new Error('Unexpected assignment'); }, release: (_, slot) => { released.push(slot); } },
        start: async () => { throw new Error('Unexpected member start'); },
        brainOf: () => { throw new Error('Unexpected brain selection'); },
        recoverState: () => readOrganState(root, spec.id),
        recoverSlots: () => slots.map(s => ({ slot: s.id, units: s.units,
          status: partial && s.id === failedSlot.id ? 'failed' as const : 'done' as const,
          reason: partial && s.id === failedSlot.id ? 'pod-vanished' : 'verified' })),
        autopsy: async reason => { calls++; return memberAutopsy(root, reason); },
        tick: (facts, clock, deps) => runOrganTick(spec, root, facts, clock, deps),
        emit: line => appendOrganEvent(root, line),
        now: () => now,
        sleep: async () => { now = new Date(now.getTime() + 1); },
      });
      const rows = readOrganEvents(root, spec.id, formed.state.generation).filter(e => e.kind === 'autopsy@1');
      assert.equal(calls, partial ? 1 : 0);
      assert.equal(rows.length, partial ? 1 : 0);
      assert.deepEqual(released.sort(), slots.map(s => s.id).sort());
      if (partial) {
        assert.equal(rows[0]!.slot, failedSlot.id);
        assert.equal(rows[0]!.reason, 'pod-vanished');
        assert.equal(rows[0]!.route, 'recover');
        assert.equal(result.events.filter(e => e.kind === 'autopsy@1').length, 1);
        const state = readOrganState(root, spec.id)!;
        assert.equal(state.units[failedSlot.units[0]!]!.retry?.failures, 1);
        assert.equal(state.units[slots.find(s => s.id !== failedSlot.id)!.units[0]!]!.done, true);
      }
      ctx.recorder.event('fanout.autopsy', { partial, rows: rows.length });
    }
    return { ok: true };
  },
}];
