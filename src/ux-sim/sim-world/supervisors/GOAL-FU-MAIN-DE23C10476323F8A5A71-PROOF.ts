// Independent synthetic inputs at the Elan fleet and life entry points affected by #52813.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createSqliteGraphMemoryPort } from '../../../graph-runner/memory-scopes.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan, type ElanDeps, type ElanRequest } from '../../../loop-agent/v5/elan-life.js';
import { loadElanPack, parseElanPack, rollbackElanPack } from '../../../loop-agent/v5/elan-pack.js';
import { minimalWorld, type ElanWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver, type WorkerFleet } from '../../../worker/fleet.js';
import { createElanFleetDriver } from '../../../worker/fleet-elan.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const templateDir = join(repo, 'graphs/loop-agents/_templates/land-repair-task');
const host = { hostname: 'synthetic', totalRamMb: 65536, freeRamMb: 52000, cpus: 16, load1: 0 };
const pause = () => new Promise<void>(r => setTimeout(r, 1));

function setup(ctx: SimWorldScenarioContext, mode: 'hold' | 'ok' | 'grow') {
  resetElanWorldCache();
  const root = join(ctx.universeRoot, mode);
  mkdirSync(root, { recursive: true });
  let clock = Date.parse('2026-12-02T23:00:00Z') + ctx.seed * 60000;
  const now = () => new Date(clock);
  const store = new WorkerRegistryStore(join(root, 'registry.sqlite'), now);
  const spawned: string[] = [];
  const holds = new Map<string, () => void>();
  const drivers: FleetDriver[] = ['subagent', 'hand', 'child-harness', 'ta'].map(id => ({
    id,
    async spawn(_input, _policy, emit) {
      const ref = `${id}-${spawned.push(id)}`;
      if (mode === 'hold') holds.set(ref, () => emit({ kind: 'result', ok: false, summary: 'stopped' }));
      else {
        const ok = mode === 'ok' || id !== 'subagent';
        setTimeout(() => emit({ kind: 'result', ok, summary: ok ? 'pregate green · ready' : 'pregate red' }), 0);
      }
      return { ref, registryId: `organ:${ref}`, adopt: false };
    },
    async steer() { return 'steered'; }, async collect() { return {}; },
    async stop(ref) { holds.get(ref)?.(); holds.delete(ref); return `stopped ${ref}`; },
  }));
  const world = (fed: boolean): ElanWorld => {
    const m = minimalWorld({ stateRoot: join(root, fed ? 'fed' : 'pc'), localOrgan: 'subagent', cwd: join(root, 'repo'), universe: 'sim', envKeep: ['PATH'] });
    if (!fed) return { ...m, host };
    return { ...m, name: 'federation', minimal: false, host, organs: ['subagent', 'hand', 'child-harness', 'ta'], secrets: ['github-token'], skillsAvailable: [], locations: { repo: join(root, 'repo'), train: 'train:land', gate: 'gate:pregate' }, signalBoard: join(root, 'fed', 'board.jsonl'), receptors: kind => kind === 'need.resource' ? { owner: 'RESOURCE-OWNER', subscribers: [] } : kind === 'state.health' ? { owner: 'HEALTH-OWNER', subscribers: [] } : kind === 'result.pr-ready' ? { owner: 'TRAIN-OWNER', subscribers: ['JUDGE-OWNER'] } : null };
  };
  const lint = lintAgentDir(templateDir, { triggersDir: join(repo, 'graphs/triggers') });
  if (!lint.ok || !lint.compiled) throw new Error(`template lint: ${lint.errors.join(' · ')}`);
  let deps!: ElanDeps;
  let fleet!: WorkerFleet;
  const elan = createElanFleetDriver(input => startElan({ goal: input.goal ?? '', doneWhen: ['probe:pr-ready'], owner: input.owner, area: { repo: `six-${ctx.seed}` } }, deps));
  fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [...drivers, elan] });
  const makeDeps = (fed = true): ElanDeps => {
    deps = { template: lint.compiled!, fleet, worldGuide: fed ? async () => world(true) : null, minimalWorld: () => world(false), memoryPort: w => createSqliteGraphMemoryPort({ root: w.memory.root, identity: { memberId: w.memory.tenant, universe: 'sim', provenance: 'sim' }, now }), secrets: () => ({ async lease(name) { return { name, leaseId: `lease-${name}` }; }, async revoke() { return true; } }), skills: () => null, env: { PATH: '/bin', HOME: '/home/sim' }, now, sleep: async ms => { clock += ms; await pause(); }, log: () => undefined, holder: `sim-${ctx.seed}` };
    return deps;
  };
  makeDeps();
  const request = (area: ElanRequest['area'], goal = `PR ${4200 + ctx.seed} was refused by the train — bring it back to a ready state with a fresh receipt`): ElanRequest => ({ goal, doneWhen: ['probe:pr-ready'], owner: 'TRAIN', area });
  const run = async (req: ElanRequest, fed = true) => {
    const h = await startElan(req, makeDeps(fed));
    if ('refused' in h) throw new Error(`start refused: ${h.refused}`);
    return h.done;
  };
  return { root, fleet, spawned, request, run, store };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-DE23C10476323F8A5A71-PROOF',
  title: 'Elan fleet, minimal world and pack rollback regression',
  async run(ctx) {
    const errors: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('elan-proof', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) errors.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    };
    const a = setup(ctx, 'hold');
    try {
      const sp = await a.fleet.spawn({ target: 'elan', owner: 'TRAIN', goal: 'fix README typo', params: { template: 'land-repair-task' } });
      if (!sp.ok) throw new Error(`fleet spawn: ${JSON.stringify(sp)}`);
      for (let i = 0; i < 400 && a.spawned.length === 0; i++) await pause();
      let mid = await a.fleet.collect(sp.workerId);
      for (let i = 0; i < 400 && !('refused' in mid) && !(mid.tail ?? '').includes('organs 1'); i++) { await pause(); mid = await a.fleet.collect(sp.workerId); }
      check('fleet-running', 'refused' in mid ? mid : { final: mid.final, normal: mid.tail?.startsWith('elan-land-repair-task-1 run · normal') }, { final: false, normal: true });
      const stopped = await a.fleet.stop(sp.workerId, 'parent moved on');
      check('fleet-stop', stopped.ok, true);
    } finally { a.store.close(); }
    const b = setup(ctx, 'ok');
    try {
      const goal = `PR ${4200 + ctx.seed} refused: stale-base — repair to ready`;
      const fed = await b.run(b.request({ repo: `repo-${ctx.seed}` }, goal));
      resetElanWorldCache();
      const pc = await b.run(b.request({}, goal), false);
      check('world-verdicts', [fed.verdict, pc.verdict, pc.reason], ['done', 'failed', 'unobservable: world locations train · gate']);
      check('world-organs', [fed.organs.map(o => `${o.organ}:${o.ok}`).join(','), pc.organs.map(o => `${o.organ}:${o.ok}`).join(',')], ['hand:true', '']);
      const sig = (r: typeof pc) => r.signals.map(s => `${s.kind}>${s.owner}:${s.to}:${s.held}`).join(',');
      check('world-signals', [sig(fed), sig(pc)], ['result.pr-ready>TRAIN-OWNER:board:false', 'need.resource>null:log:true,need.resource>null:log:true,need.resource>null:log:true']);
    } finally { b.store.close(); }
    const c = setup(ctx, 'grow');
    try {
      const one = await c.run(c.request({ repo: 'area-a' }));
      const two = await c.run(c.request({ repo: 'area-b' }));
      check('pack-versions', [one.packVersion, two.packVersion], [1, 2]);
      const packRoot = join(c.root, 'fed', 'elans', 'packs');
      const base = parseElanPack(readFileSync(join(templateDir, 'pack.yaml'), 'utf8'), 'land-repair-task').pack!;
      const version = rollbackElanPack(packRoot, 'land-repair-task', 1, new Date('2026-12-02T23:30:00Z'));
      const back = loadElanPack(base, packRoot, 'land-repair-task');
      check('pack-rollback', [version, back.version, back.lessons.length, back.recipes.map(r => r.id).join(',')], [3, 3, 0, 'stale-receipt,stale-base,ratchet,merge-race,pregate-red,review-must-fix']);
    } finally { c.store.close(); }
    return errors.length ? simWorldFailure(errors.join('\n')) : { ok: true };
  },
}];
