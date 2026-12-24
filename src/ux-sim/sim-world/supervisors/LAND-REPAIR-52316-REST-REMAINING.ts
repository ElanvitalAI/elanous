import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { councilHome, liveIo, runCouncilNode } from '../../../kit/pipeline-council/node.js';
import { councilReadings, world } from './CORE4-COUNCIL-WHOLE-BOARD-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const step = (id: string, startedAt: string, endedAt: string, output?: string) => ({ nodeId: id, startedAt, endedAt, ...(output ? { output } : {}) });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-52316-REST-REMAINING', title: 'The council names a busy fleet launcher and asks its owner',
  async run({ universeRoot, recorder }) {
    const now = Date.now(), at = (m: number) => new Date(now - m * 60_000).toISOString();
    for (const goals of [0, 20]) {
      const root = join(universeRoot, `goals-${goals}`), dir = join(root, 'graph-runs/fleet-conductor');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'round.json'), JSON.stringify({ status: 'done', startedAt: at(26), nodes: [
        step('read', at(26), at(14)),
        step('place', at(14), at(2), JSON.stringify({ goals, left: 281 })),
      ] }));
      mkdirSync(join(root, 'stage-capacity'), { recursive: true });
      const hands = { id: 'hands', label: 'hands', owner: 'DSP', lever: 'dsp-reassign', red: true, below: true, value: 8, target: 22, queue: 2000, queueNeed: 5, queueAgeMin: 30, starved: false, why: '8 of 22', action: 'dsp-reassign' };
      writeFileSync(join(root, 'stage-capacity/latest.json'), JSON.stringify({ at: at(0), verdict: { front: 'hands' }, organs: [], requests: [], rates: {}, aux: {}, stages: [hands] }));
      writeFileSync(join(root, 'readings.json'), JSON.stringify(councilReadings()));
      writeFileSync(join(root, 'board.json'), JSON.stringify([world(1), world(1)]));
      let cause = '', orders = 0;
      const io = { ...liveIo, now: () => now, post: () => {}, capacity: () => [], acts: (r: string, n: number, acting?: boolean) => ({
        ...liveIo.acts!(r, n, acting), said: () => [], setBack: async () => new Map<string, string>(),
        order: () => { orders++; }, cell: (_s: unknown, _t: unknown, why?: string) => { cause = why ?? ''; return { id: 'REPAIR-1', taken: false }; }, taken: () => false,
      }) };
      const result = await runGraph(resolve(import.meta.dir, '../../../../graphs/triggers/pipeline-council.yaml'), {
        input: { vars: { stateRoot: root, readingsFile: join(root, 'readings.json'), boardInputsFile: join(root, 'board.json') } },
        deps: { root, runBash: async (_cmd, opts) => {
          const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
          return { exitCode: 0, stdout: JSON.stringify(await runCouncilNode(context, io)), stderr: '' };
        } }, pinChildUniverse: true, quiet: true,
      });
      if (result.status !== 'done') return simWorldFailure(`council graph ended ${result.status}`);
      const minute = JSON.parse(readFileSync(join(councilHome(root), 'minutes.jsonl'), 'utf8').trim());
      const act = minute.acts[0];
      recorder.event('council.launcher', { goals, act, cause, orders });
      if (goals === 0) {
        const expected = 'the launcher put out 0 goals in 30 min with 281 waiting and was busy 24 of them: read 12 min, place 12 min';
        if (cause !== expected || orders !== 0 || act?.owner !== 'FLEET-LEAD' || act?.kind !== 'cell' || !JSON.stringify(minute).includes(expected)) return simWorldFailure('the minutes did not carry the fleet cause and owner');
      } else if (cause !== '' || orders !== 1 || act?.owner !== 'DSP' || act?.kind !== 'door') return simWorldFailure('a productive launcher did not retain the stage lever');
    }
    return { ok: true };
  },
}];
