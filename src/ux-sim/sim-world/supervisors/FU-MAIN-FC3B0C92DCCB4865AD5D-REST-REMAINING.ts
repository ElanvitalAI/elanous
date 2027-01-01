import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeFacts, nodeGuard, nodeLaunch, nodePrepare, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const ID = 'FU-MAIN-FC3B0C92DCCB4865AD5D-REST-REMAINING';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'A ledger-busy machine waits and continues on the next preparation run',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const world = spotWorld(ctx.universeRoot);
    const lock = join(world.root, 'spot-workers/fleet.lock');
    let freeAfterMs: number | null = null;
    let smoked = 0;
    try {
      world.setPressure(true);
      const base = world.deps();
      const plain = base.spotAsync!.bind(base);
      const deps: SpotDeps = {
        ...base,
        policy: { ...base.policy, onboard: { ...base.policy.onboard, ledgerWaitMin: 0.03 } },
        spotAsync: async (step, host, offer) => {
          const result = await plain(step, host, offer);
          if (step === 'smoke' && ++smoked) {
            writeFileSync(lock, '');
            if (freeAfterMs !== null) setTimeout(() => rmSync(lock, { force: true }), freeAfterMs);
          }
          return result;
        },
      };
      const machine = () => world.fleet().workers[0]!;

      await nodeFacts(deps);
      nodeGuard(deps);
      await nodeLaunch(deps);
      rmSync(join(world.root, 'spot-workers/prepare-wanted.json'), { force: true });

      const host = machine().host;
      const first = await nodePrepare(deps, 10);
      const waiting = {
        outcome: first.outcome,
        state: machine().state,
        failureAt: machine().failureAt,
        terminated: world.calls.filter(call => call.startsWith('terminate:')).length,
        wanted: world.events().some(event => event.kind === 'onboard-later' && event.host === machine().host),
      };

      rmSync(lock, { force: true });
      freeAfterMs = 300;
      const second = await nodePrepare(deps, 10);
      const continued = {
        outcome: second.outcome,
        state: machine().state,
        smoked,
        workers: world.fleet().workers.length,
        sameHost: machine().host === host,
        terminated: world.calls.filter(call => call.startsWith('terminate:')).length,
      };
      const expectedWaiting = { outcome: 'fail', state: 'onboarding', failureAt: undefined, terminated: 0, wanted: true };
      const expectedContinued = { outcome: 'ok', state: 'ready', smoked: 2, workers: 1, sameHost: true, terminated: 0 };
      const observed = { waiting, continued };
      const ok = JSON.stringify(waiting) === JSON.stringify(expectedWaiting)
        && JSON.stringify(continued) === JSON.stringify(expectedContinued);
      ctx.recorder.event('spot.ledger-busy-next-run', { observed, expected: { waiting: expectedWaiting, continued: expectedContinued } });
      return ok ? { ok: true } : simWorldFailure(JSON.stringify(observed), JSON.stringify({ waiting: expectedWaiting, continued: expectedContinued }));
    } finally {
      rmSync(lock, { force: true });
      world.restoreEnv();
    }
  },
}];
