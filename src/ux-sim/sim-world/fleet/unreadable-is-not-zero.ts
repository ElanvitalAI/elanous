// UNREADABLE-IS-NOT-ZERO — 12-22 06:20 to 08:00 the reader of the stage cap threw on every tick, the cap became 0 and the fleet launched
// nothing at all. Fake outside = the fleet's hosts and launches and a stage cap that cannot be read.
// Real code = nodeRefill → nodePlace.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FleetStageCap } from '../../../kit/stage-slots/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { goal, world } from './fleet-place-in-two-minutes.js';

const ids = ['G-1', 'G-2', 'G-3', 'G-4', 'G-5'], hosts = ['h1', 'h2', 'h3', 'h4', 'h5'];
const broken: FleetStageCap = { cap: 0, limit: 'unreadable', why: 'at.getTime is not a function' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNREADABLE-IS-NOT-ZERO',
  title: 'a stage cap that cannot be read stops no launch',
  async run(ctx) {
    const fail = (why: string, x?: unknown) => simWorldFailure(x === undefined ? why : `${why} · ${JSON.stringify(x).slice(0, 500)}`);
    // every pass finds one new goal, or the refill sees no change and does not look
    const fleet = (name: string) => {
      const w = world(ctx.universeRoot, name, { goals: ids.map(id => goal(id, 'verified')), batches: [], hosts });
      const pass = async (cap: FleetStageCap | (() => FleetStageCap), min: number) => { const before = w.seen.launched.length, file = join(w.dir, 'ledger.json'), l = JSON.parse(readFileSync(file, 'utf8')) as { goals: object }; writeFileSync(file, JSON.stringify({ ...l, goals: { ...l.goals, [`N-${min}`]: goal(`N-${min}`, 'verified') } })); Object.assign(w.d('x').ports, { implementationCap: typeof cap === 'function' ? cap : () => cap }); await w.refill(min); return w.seen.launched.length - before; };
      return { ...w, pass };
    };

    // C1 · the cap cannot be read and was never read: every free host gets its goal, and the reason is written
    const first = fleet('c1'), n1 = await first.pass(broken, 1);
    if (n1 !== 5) return fail('a cap that cannot be read stopped the launches', { n1, events: first.events('stage-cap-held') });
    if (first.events('stage-cap-unread')[0]?.why !== broken.why) return fail('the reason of the failed read is not written', first.events('stage-cap-unread'));

    // C2 · a ceiling of 2 was read before: it still holds for the hour, then the room of the hosts decides
    const kept = fleet('c2'), read: FleetStageCap = { cap: 1, limit: 'host-room', why: '', ceiling: 2 };
    const steps = [await kept.pass(read, 1), await kept.pass(broken, 10), await kept.pass(broken, 20), await kept.pass(broken, 70)];
    if (steps.join() !== '1,1,0,3') return fail('the ceiling read last does not hold for the hour, or holds longer', steps);

    // C4 · the reader itself throws: the same as an answer that says «unreadable»
    const thrown = fleet('c4'), n4 = await thrown.pass(() => { throw new Error('no such file'); }, 1);
    if (n4 !== 5 || !String(thrown.events('stage-cap-unread')[0]?.why).includes('no such file')) return fail('a reader that throws stopped the launches', { n4, told: thrown.events('stage-cap-unread') });
    // C5 · the ceiling is read but cannot be kept (its file is a folder here): the pass goes on with what it read
    const full5 = fleet('c5'); mkdirSync(join(full5.dir, 'stage-ceiling.json'));
    const n5 = await full5.pass({ ...read, cap: 2 }, 1);
    if (n5 !== 2 || !full5.events('stage-cap-not-kept').length) return fail('a ceiling that cannot be kept stopped the launches', n5);

    // E1 · a cap of 0 that was read is still a cap: nothing leaves
    const full = fleet('e1'), n0 = await full.pass({ cap: 0, limit: 'host-room', why: 'no room', ceiling: 40 }, 1);
    if (n0) return fail('a measured cap of 0 was passed over', n0);

    ctx.recorder.event('unreadable-is-not-zero:launched', { first: first.seen.launched, kept: kept.seen.launched });
    return { ok: true };
  },
}];
