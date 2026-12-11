import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runLandTrain, type CheckVerdict, type TrainPorts } from '../../../land-graph/train/body.js';
import { classifyCheck } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

const pack = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/land/train-classify-red-same-sig-culprit.yaml'), 'utf8')) as {
  scenarios: { id: string }[];
  fixture: { testTimeoutMs: number; seeds: number[]; pr: number; changedLines: number; carFile: string; failingFile: string; signature: string; retrySignature: string; hosts: string[] };
};
const fixture = pack.fixture;
export const scenarioId = pack.scenarios[0]!.id;
export const { seeds, testTimeoutMs } = fixture;

async function ride(root: string, mainVerdict: CheckVerdict, changedSignature: boolean, sameHost: boolean) {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const main = 'b'.repeat(40);
  const car: Car = { pr: fixture.pr, head: 'a'.repeat(40), files: [fixture.carFile], changedLines: fixture.changedLines, priorRefusals: 0, receipt: 'sim' };
  const events: Record<string, unknown>[] = [];
  const redHosts: string[] = [];
  const ports: TrainPorts = {
    main: async () => main,
    build: async (_base, cars) => ({ commit: 'c'.repeat(40), merged: [...cars], conflicts: [] }),
    check: async (commit, base, cars) => {
      if (commit !== main || base !== main || cars.length) throw new Error('expected plain-main probe');
      return { verdict: mainVerdict, detail: 'plain main', signature: 'different main signature' };
    },
    shards: {
      pool: async () => fixture.hosts.map((host) => ({ host, spot: false })),
      run: async (kind, host) => {
        if (kind !== 'ratchet') return { verdict: 'green', detail: 'passed' };
        const failure = changedSignature && redHosts.length ? fixture.retrySignature : fixture.signature;
        const measuredHost = sameHost ? fixture.hosts[0]! : host.host;
        redHosts.push(measuredHost);
        const passed = { rc: 0, out: '' };
        const result = classifyCheck({
          ratchet: { rc: 1, out: `${failure} [${redHosts.length}.5ms]\n${fixture.failingFile}` },
          tsc: passed, isolation: passed,
        });
        return { ...result, measuredHost };
      },
    },
    land: async () => { throw new Error('red car must not land'); },
    now: () => 0,
    ledger: (event) => events.push(event),
  };
  const result = await runLandTrain([car], ports, policy, { root });
  return {
    culprits: result.culprits.map(({ pr }) => pr),
    holds: result.sentBack.filter(({ park }) => park?.backoff).map(({ pr }) => pr),
    mainProbes: events.filter(({ event }) => event === 'train.main-probe').map(({ verdict }) => verdict),
    rechecks: events.filter(({ event }) => event === 'train.recheck').length,
    redHosts,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scenarioId,
  title: 'Repeated solo red on green main goes to author repair',
  async run(ctx) {
    const cases = [
      { main: 'green', changed: false, culprit: true, sameHost: false },
      { main: 'green', changed: true, culprit: false, sameHost: false },
      { main: 'green', changed: false, culprit: false, sameHost: true },
      { main: 'unmeasured', changed: false, culprit: false, sameHost: false },
    ] as const;
    for (const scene of cases) {
      const observed = await ride(ctx.universeRoot, scene.main, scene.changed, scene.sameHost);
      ctx.recorder.event('train.recheck-observed', { ...scene, ...observed });
      const expected = {
        culprits: scene.culprit ? [fixture.pr] : [],
        holds: scene.culprit ? [] : [fixture.pr],
        mainProbes: [scene.main],
        rechecks: 1,
        redHosts: scene.sameHost ? fixture.hosts.map(() => fixture.hosts[0]!) : fixture.hosts,
      };
      if (JSON.stringify(observed) !== JSON.stringify(expected)) {
        return { ok: false, reason: 'unexpected solo-red disposition', diff: JSON.stringify({ observed, expected }) };
      }
    }
    return { ok: true };
  },
}];
