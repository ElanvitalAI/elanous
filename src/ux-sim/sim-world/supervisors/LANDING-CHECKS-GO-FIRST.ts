// LANDING-CHECKS-GO-FIRST · one lane of twenty places; the real desk store, the real pass and the shipped policy.
// S: a landing of the system is measured again after it (landed-red). On 12-24 16:29 those held 10 of the 20 places, first come first served.
// Q: does a PR that waits to land get its check while many of them stand before it? A: they take a third, and all they need when nobody else waits.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'LANDING-CHECKS-GO-FIRST', T0 = Date.parse('2026-12-24T07:00:00Z');
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Checks of what has landed take a third of the places while a PR waits to land', async run(ctx) {
  try {
    const kinds = loadJobKinds();
    const pass = (name: string, landed: number, waiting: number) => {
      let now = T0; const store = fileDeskStore(join(ctx.universeRoot, name), () => now); let pr = 0;
      const ask = (by: string) => { now += 1000; pr++; submit(store, kinds, { by, kind: 'cheap-check', params: { pr: String(pr), head: String(pr).padStart(40, 'a'), main: 'b'.repeat(40), protocol: 'preland-importers-v1' } }, now); };
      for (let i = 0; i < landed; i++) ask('landed-red');
      for (let i = 0; i < waiting; i++) ask('land-train');
      now += 1000;
      const r = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'sim-hq', alive: () => true, kill() {}, loadPerCore: () => 0, launch: () => process.pid,
        room: (lane) => (lane === 'cheap-check' ? ['sim-a', 'sim-b', 'sim-c', 'sim-d', 'sim-e'].map(host => ({ host, free: 4 })) : []), registryHosts: () => new Set(['sim-a', 'sim-b', 'sim-c', 'sim-d', 'sim-e']) });
      const by = (who: string) => r.launched.filter(j => store.read(j.key)!.by === who).length;
      return { landed: by('landed-red'), waiting: by('land-train') };
    };
    const got = { both: pass('both', 12, 20), few: pass('few', 12, 3), alone: pass('alone', 24, 0) };
    ctx.recorder.event('desk.landing-checks', got);
    // few: the places that are left over go to them
    assert.deepEqual(got, { both: { landed: 7, waiting: 13 }, few: { landed: 12, waiting: 3 }, alone: { landed: 20, waiting: 0 } });
    return { ok: true };
  } catch (e) { return simWorldFailure(String(e)); }
} }];
