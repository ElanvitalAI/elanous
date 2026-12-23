// NO-FLEET-WIDE-HOLD — 12-23 11:16 two rules landed that stop every goal of every host: only the first three goals of a wave may start until
// one of them commits (nothing ever released them), and none may start while over half of the last ten outcomes failed (no launch, so no new
// outcome). A lost spot's goals were held by the first rule too: one of two came back (supervisors/GOAL-SPOT-MISSION-PAD-PROOF).
// Fake outside = the fleet's hosts and launches (fleet-place-in-two-minutes). Real code = nodeRefill → nodePlace.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { goal, world } from './fleet-place-in-two-minutes.js';

const ids = ['G-1', 'G-2', 'G-3', 'G-4', 'G-5'], hosts = ['h1', 'h2', 'h3', 'h4', 'h5'];
const outcomes = (failed: number, n = 10) => Array.from({ length: n }, (_, i) => ({ id: `OLD-${i}`, ok: i >= failed, shape: 'terminal aborted', at: '2026-12-22T06:00:00.000Z' }));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-FLEET-WIDE-HOLD',
  title: 'failing goals are named to the owner and never stop the launches of the others',
  async run(ctx) {
    const fail = (why: string, x?: unknown) => simWorldFailure(x === undefined ? why : `${why} · ${JSON.stringify(x).slice(0, 500)}`);
    const fleet = (name: string, extra: object) => {
      const w = world(ctx.universeRoot, name, { goals: ids.map(id => goal(id, 'verified')), batches: [], hosts }), file = join(w.dir, 'ledger.json'), mails: string[] = [];
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')) as object, ...extra }));
      const pass = (min: number) => {
        const d = w.d(`tick${min}`, min);
        Object.assign(d.ports, { mail: (_key: string, _from: string, _to: string, body: string) => { mails.push(body); return true; } });
        return nodeRefill(d);
      };
      return { ...w, pass, launched: () => w.seen.launched.map(x => x.split(':')[1]!).sort().join(), named: () => mails.filter(m => m.includes('terminal aborted')) };
    };
    const all = ids.join();

    // C1 · five goals and five free hosts: all five start, though none of the first three has committed
    const first = fleet('c1', {}), r1 = await first.pass(1);
    if (first.launched() !== all) return fail('the first goals of a wave hold the others', { r1, launched: first.seen.launched });
    // C2 · the last ten goals all failed: all five still start, and the owner hears the cause once
    const bad = fleet('c2', { recentOutcomes: outcomes(10) }), r2 = await bad.pass(1);
    if (bad.launched() !== all) return fail('earlier failures stop the launches', { r2, launched: bad.seen.launched });
    await bad.pass(2);
    if (bad.named().length !== 1 || !bad.named()[0]!.includes('10/10')) return fail('the owner does not hear the repeated failure once', bad.named());
    // C3 · a ledger that the old rules left on hold goes on
    const old = fleet('c3', { waveCanary: { canaries: ['OLD-1', 'OLD-2', 'OLD-3'], released: false }, breaker: { open: true, topShape: 'terminal aborted' }, recentOutcomes: outcomes(10) }), r3 = await old.pass(1);
    if (old.launched() !== all) return fail('a hold written by the old rules still stands', { r3, launched: old.seen.launched });
    // E1 · half of the outcomes failed is not over half: nobody is told
    const half = fleet('e1', { recentOutcomes: outcomes(5) });
    await half.pass(1);
    if (half.launched() !== all || half.named().length) return fail('an ordinary share of failures raised the notice', half.named());
    ctx.recorder.event('no-fleet-wide-hold:launched', { first: first.seen.launched, bad: bad.seen.launched, told: bad.named() });
    return { ok: true };
  },
}];
