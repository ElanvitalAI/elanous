// 12-24 04:37: the first x86 machine of a cloud was refused at the login step for a file that held one line, `prefix=…`. Every later machine of that
// image would have been refused too, for hours, and nobody was asked why. Every case goes through the real nodePrepare; only guest and cloud are pretended.
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { emptyFleet, failureHolds, nodePrepare, prepId, saveFleet, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LOGIN = 'this machine carries a login: .npmrc';
/** What each new machine says, in order: `null` = nothing is wrong with it. */
type Says = readonly { at: 'store' | 'think' | 'commit'; why: string | null; image?: number; taken?: boolean; /** a machine that failed earlier and was never ended */ left?: boolean }[];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-STUCK-ASKS-A-REPAIR',
  title: 'Two machines of one kind that stop at the same step make one repair goal, and a machine that passes it ends the question',
  async run(ctx) {
    const wrong: string[] = [];
    const day = async (name: string, says: Says) => {
      const w = spotWorld(join(ctx.universeRoot, name), { lease: async () => ({ ok: true, detail: '' }) }), base = w.deps();
      const offers = base.policy.offers.filter(o => o.market === 'spot'), images = [...new Map(offers.map(o => [o.imageFamily, o])).values()], fleet = emptyFleet();
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', w.root), seen: { goals: string[]; open: number; held: boolean; heldAfterRepair: boolean }[] = [];
      let minute = 0;
      try {
        for (const [i, say] of says.entries()) {
          const now = new Date(+base.now + (minute += 10) * 60_000), offer = images[say.image ?? 0]!, host = `new-${i}`, at = now.toISOString();
          const answer = (step: string) => async () => { if (say.at !== step || say.why === null) return null; if (say.taken) w.cloud[host] = { state: 'terminated', reason: 'Server.SpotInstanceTermination' }; return say.why; };
          const d: SpotDeps = { ...base, now, readyClock: () => now, failureRoot: w.root, policy: { ...base.policy, onboard: { ...base.policy.onboard, againS: 0 } },
            tryWork: { think: answer('think'), commit: answer('commit'), store: answer('store') } };
          w.cloud[host] = { state: 'running' };
          fleet.workers = [...(i ? w.fleet().workers : []), { ...offer, offerId: offer.id, host, instanceId: `i-${host}`, publicIp: null, tailnetIp: '100.64.0.9', hourlyUsd: offer.maxHourlyUsd, prepId: prepId(), state: 'onboarding', launchedAt: at, stateAt: at }];
          if (say.left) { w.cloud['left-over'] = { state: 'running' }; fleet.workers.push({ ...fleet.workers.at(-1)!, host: 'left-over', instanceId: 'i-left-over', state: 'failed', why: `onboard auth exit 1: ${LOGIN}`, failureAt: at }); }
          saveFleet(d, fleet);
          await nodePrepare(d, 5);
          // Past the short wait after any failure: only the long stop is left.
          const later = new Date(+now + (d.policy.scaleUp.failureBackoffMin + 1) * 60_000), after = w.fleet(), kind = `${offer.provider}/${offer.imageFamily}`, holds = (prep: string) => [...failureHolds(after, d.policy, later, prep).keys()].includes(kind);
          seen.push({ goals: Object.keys(readLedger({ dir }).goals).filter(g => g.startsWith('SPOT-STUCK-')), open: failures(w.root).filter(f => f.closed === undefined && f.ref?.startsWith('spot-prepare:')).length, held: holds(prepId()), heldAfterRepair: holds('repaired') });
        }
        const goals = Object.values(readLedger({ dir }).goals).filter(g => g.id.startsWith('SPOT-STUCK-'));
        ctx.recorder.event('spot.stuck', { name, seen, goals: goals.map(g => ({ id: g.id, status: g.status })), said: w.events().filter(e => String(e.kind).startsWith('prepare-repair')) });
        return { seen, goals, ended: w.calls.filter(c => c.startsWith('terminate:')) };
      } finally { w.restoreEnv(); }
    };
    const want = (name: string, got: unknown, ok: boolean) => { if (!ok) wrong.push(`${name}: ${JSON.stringify(got)}`); };

    // One is an accident. The second makes one goal, with both machines' own words. The third adds none.
    const same = await day('same', [{ at: 'store', why: LOGIN }, { at: 'store', why: LOGIN }, { at: 'store', why: LOGIN }, { at: 'store', why: null }]);
    want('asked once', same, same.seen.map(s => `${s.goals.length}${s.open}`).slice(0, 3).join() === '00,11,11');
    want('the goal says what happened', same.goals, same.goals.length === 1 && /new-0[\s\S]*new-1/u.test(same.goals[0]!.goal ?? '') && same.goals[0]!.goal!.includes('.npmrc'));
    // Left alone while nothing changed, and tried again at once when a build carries another preparation.
    want('tried again after the repair', same.seen[1], same.seen[1]!.held && !same.seen[1]!.heldAfterRepair);
    want('a machine that passes ends it', same.seen[3], same.seen[3]!.open === 0 && same.goals[0]!.status === 'done');

    // Edge: two images each stop once. Neither is a kind that is stuck.
    const two = await day('two', [{ at: 'store', why: LOGIN, image: 0 }, { at: 'store', why: LOGIN, image: 1 }]);
    want('one each', two, two.seen[1]!.open === 0);
    // Edge: another cause at the same step.
    const other = await day('other', [{ at: 'store', why: LOGIN }, { at: 'store', why: 'No space left on device' }]);
    want('two causes', other, other.seen[1]!.open === 0);
    // Edge: the cloud took both. No repair would keep them.
    const taken = await day('taken', [{ at: 'store', why: 'Connection closed by remote host.', taken: true }, { at: 'store', why: 'Connection closed by remote host.', taken: true }]);
    want('taken by the cloud', taken, taken.seen[1]!.open === 0);
    // A machine that failed earlier is ended without being weighed against anything.
    const left = await day('left', [{ at: 'store', why: null, left: true }]);
    want('the one left over is ended', left.ended, left.ended.length === 1 && left.ended[0]!.includes('left-over'));
    return wrong.length ? simWorldFailure(`judged wrongly: ${wrong.join(' | ')}`, wrong.join('\n')) : { ok: true };
  },
}];
