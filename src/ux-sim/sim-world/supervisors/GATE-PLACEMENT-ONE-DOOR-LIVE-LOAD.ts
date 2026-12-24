import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { ensurePrLandHeavyRemote } from '../../../cli/pr-land-heavy-remote.js';
import { livePaths, loadLandTrainPolicyFile, runShard } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { GATE_REMOTE_DEFAULTS } from '../../../self-implement/gate-remote.js';
import { simWorldFailure } from '../types.js';
import { join } from 'node:path';
import { decideReviewPlacement } from '../../../agent-substrate/review-placement.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-PLACEMENT-ONE-DOOR-LIVE-LOAD',
  title: 'Live guardian load chooses idle host through gate and review doors',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'gate-scene-'));
    const ledger = join(root, 'world.jsonl');
    const env = { RESOURCE_FACTS_LEDGER: ledger, RESOURCE_FACTS_POLICY: join(root, 'absent'), ELANOUS_STATE_DIR: root,
      ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const saved = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
    const now = Date.now();
    const names = ['hot', 'idle', 'warm'];
    try {
      Object.assign(process.env, env);
      names.forEach((host, i) => recordWorldEvents([{ event: 'world-actor', at: new Date(now).toISOString(), by: 'loop:guardian',
        actor: { id: `host:${host}`, host, kind: 'host', mode: 'owner', registered: true, owner: 'RES',
          meta: { roles: ['gate', 'review'], health: 'healthy', registryHealth: 'ready', ncpu: 32,
            load1: [2, 0.1, 1.2][i]! * 32, memAvailGb: 123, factsAt: new Date(now).toISOString() } } }], ledger));
      resetResourceFactsCache();
      submit(liveDeskStore(root), loadJobKinds(), { kind: 'pregate-light', by: 'OP', params: { pr: '42', head: 'a'.repeat(40) } }, now);
      const desk = liveDispatch(root, now, { room: () => names.map((host, i) => ({ host, free: i ? 1 : 8 })), launch: () => 1 });
      const tried: string[] = [];
      const head = 'a'.repeat(40), main = 'b'.repeat(40);
      ensurePrLandHeavyRemote({ pr: 42, head, main, repo: root, evidenceDir: root }, {
        settings: { ...GATE_REMOTE_DEFAULTS, host: 'hot', slotWaitSeconds: 0 },
        runRemote: opts => { tried.push(opts.host); return { kind: 'busy' }; }, observe() {},
      });
      const orders: (string | undefined)[] = [];
      await runShard({ ...livePaths(), ledgerFile: join(root, 'train') }, parseLandTrainPolicy(loadLandTrainPolicyFile()),
        'tsc', { host: 'hot', spot: false }, head, main, [], undefined, undefined, {
          execute: async (_, __, opts) => { orders.push(opts.env?.LAND_TSC_HOSTS); return { rc: 0, out: '' }; },
        });
      const review = decideReviewPlacement({ localHost: 'caller', localCap: 0, hostsTriedMax: 3, env: { NODE_ENV: 'test' },
        hosts: names.map(host => ({ host, cap: 3, load1: 0, ncpu: 32 })) });
      const events = readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const chosen = desk.launched.map(job => job.host);
      const placements = events.filter(e => e.ev === 'placement');
      ctx.recorder.event('placement', { chosen, tried, orders, review, placements });
      if (chosen.join(',') !== 'idle' || tried.join(',') !== 'idle' || orders.join(',') !== 'idle' || review.kind !== 'remote' || review.hosts.join(',') !== 'idle,warm,hot' || JSON.stringify(placements.map(e => [e.kind, e.chosen])) !== JSON.stringify(['pregate-light', 'heavy-remote', 'tsc', 'review-body'].map(k => [k, 'idle']))) {
        return simWorldFailure(JSON.stringify({ chosen, tried, orders, review, placements }));
      }
      return { ok: true };
    } finally {
      for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      resetResourceFactsCache();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
