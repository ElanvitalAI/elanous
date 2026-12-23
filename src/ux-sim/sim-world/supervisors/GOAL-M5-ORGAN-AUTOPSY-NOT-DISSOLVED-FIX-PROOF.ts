import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { organMaxTicks, writeLastRun } from '../../../kit/elan-organ/form-source.js';
import { driveLiveOrgan } from '../../../kit/elan-organ/live.js';
import { autopsyOrganRun } from '../../../kit/elan-organ/organ-run-nodes.js';
import { parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { readOrganMemory, runOrganTick } from '../../../kit/elan-organ/store.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-M5-ORGAN-AUTOPSY-NOT-DISSOLVED-FIX-PROOF', 'Rapid serial completions reach the last unit'],
  ['GOAL-M5-ORGAN-AUTOPSY-NOT-DISSOLVED-FIX-PROOF-BUSY', 'Capacity loss after rapid completions preserves unfinished work at wall expiry'],
  ['GOAL-M5-ORGAN-AUTOPSY-NOT-DISSOLVED-FIX-PROOF-OWNER', 'Repeated owner deferral cannot mask wall expiry'],
  ['GOAL-M5-ORGAN-AUTOPSY-NOT-DISSOLVED-FIX-PROOF-IDLE', 'Owner deferral past the idle mark waits for the wall budget'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, title]) => ({
  id, title,
  async run(ctx) {
    const root = ctx.universeRoot;
    const source = resolve(import.meta.dir, '../../../../graphs/loop-agents/_organs/dev-mission/organ.yaml');
    const shipped = parseOrganSpec(readFileSync(source, 'utf8')).spec!;
    const idle = id.endsWith('-IDLE');
    const defer = idle || id.endsWith('-OWNER');
    const busy = id.endsWith('-BUSY');
    const count = defer ? 1 : 12;
    const spec = { ...shipped,
      members: shipped.members.map(m => m.kind === 'task' ? { ...m, max: 1 } : m),
      budget: { ...shipped.budget, wallMin: idle ? 2 : 1, elanRunsMax: count },
      dissolve: { ...shipped.dissolve, idleMin: idle ? 1 : 2 },
    };
    const units = Array.from({ length: count }, (_, i) => ({ id: String(i), goal: 'Finish part ' + i }));
    const tickEveryMs = 15_000;
    let clock = Date.UTC(2026, 11, 22);
    let asks = 0;
    let starts = 0;
    const result = await driveLiveOrgan({ spec, units, tickEveryMs, maxTicks: organMaxTicks(spec, tickEveryMs, null) }, {
      door: {
        async open(_need, _brain, start) {
          if (defer) return { refused: 'No body' };
          if (busy && starts === count - 1) return { refused: 'Capacity exhausted', busy: true };
          const handle = await start();
          return 'refused' in handle ? handle : { body: 'elan:' + handle.elan, handle };
        },
        release() {},
      },
      async start(req) {
        starts++;
        return { elan: req.lease, done: Promise.resolve({ verdict: 'done' as const, reason: 'Complete', artifacts: [] }) };
      },
      brainOf: () => ({ declared: null, grade: null, route: 'sim', family: 'sim', channel: 'native', model: 'sim', skipped: [] }),
      tick: (facts, now, ports) => runOrganTick(spec, root, facts, now, ports),
      async decide(input) {
        asks++;
        return { site: input.site, choice: 'ask-owner', path: 'jev', confidence: 1, why: 'Await owner', fenced: [] };
      },
      emit() {}, now: () => new Date(clock), async sleep(ms) { clock += ms; },
    });
    writeLastRun(root, spec.id, { outcome: result.delivered ? 'ok' : 'fail', dissolved: result.dissolved, elans: result.elans });
    const cls = result.delivered ? null : autopsyOrganRun(root, spec.id, new Date(clock)).cls;
    ctx.recorder.event('organ.autopsy', { cls, starts, asks, ticks: result.ticks, reason: result.note?.reason });
    assert.notEqual(cls, 'not-dissolved');
    assert.equal(result.dissolved, true);
    assert.equal(starts, defer ? 0 : busy ? count - 1 : count);
    if (defer) assert.ok(asks > 1);
    const notes = readOrganMemory(root, spec.id);
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.reason, idle ? 'wall budget 2m' : busy || defer ? 'wall budget 1m' : 'goal met — every unit done');
    assert.deepEqual(notes[0]!.unitsLeft, busy || defer ? [String(count - 1)] : []);
    return { ok: true };
  },
}));
