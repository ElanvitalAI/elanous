import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { trainManagerPolicyNumber } from '../../../cli/land-graph-cli.js';
import { cancel, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { deskRoot, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { readLedger, tickLand, type LandDeps } from '../../../land-graph/land-graph.js';
import { hostUnavailable, REHOME_BY, REHOME_KIND, rehomeOne, strandedReceipts } from '../../../land-graph/receipt-rehome.js';
import type { SimWorldScenario } from '../types.js';

const pr = 41001;
const now = new Date('2026-12-14T05:20:00Z');

function world(root: string, seed: number) {
  const head = String(seed).padStart(40, 'a');
  const current = 'b'.repeat(40);
  const hosts = [
    { host: 'host-a', health: 'unhealthy' as const, note: null },
    { host: 'host-b', health: 'healthy' as const, note: null },
  ];
  const origin = hosts[0]!.host;
  const cap = trainManagerPolicyNumber('receipt_rehome_per_tick_max');
  if (cap === null) throw new Error('rehome policy unavailable');
  const store = fileDeskStore(deskRoot(root), () => now.getTime());
  const kinds = loadJobKinds();
  const rehome = rehomeDesk(store, kinds, cap, () => strandedReceipts({
    receipts: [{ host: origin, localRaw: false }],
    pregateHosts: hosts.filter(h => h.health === 'healthy').map(h => h.host),
    unavailable: h => hostUnavailable(h, hosts),
  }), () => now.getTime());
  mkdirSync(root, { recursive: true });
  const org = join(root, 'federation.yaml');
  writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
  function tick(currentHead: string) {
    const info = { number: pr, head, base: 'main', state: 'OPEN' as const, draft: false, title: 'simulated PR', author: 'OP', files: ['src/example.ts'] };
    const deps: LandDeps = {
      now: () => now, stateRoot: root, mode: 'live', slots: 0, org: { path: org },
      listPrs: async () => [info], prNow: async () => ({ ...info, head: currentHead }),
      receipt: () => ({ dir: join(root, 'receipt'), head, host: origin, focused: ['src/example.test.ts'], rawDir: join(root, 'raw') }),
      olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => { throw new Error('unexpected land'); }, post: () => {}, record: () => {}, rehome,
    };
    return tickLand(deps);
  }
  function cancelled(by: string, actor: string) {
    const { job } = submit(store, kinds, { kind: REHOME_KIND, by, params: { pr: String(pr), head } }, now.getTime());
    cancel(store, job.key, now.getTime(), undefined, { by: actor, why: 'simulated cancellation' });
    return job.key;
  }
  return { store, rehome, head, current, tick, cancelled };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-REHOME-RESURRECTS-CANCELLED',
    title: 'An external cancellation survives rehome and an obsolete head is refused',
    async run(ctx) {
      const staleWorld = world(join(ctx.universeRoot, 'stale'), ctx.seed);
      const stale = await staleWorld.tick(staleWorld.current);
      const staleWhy = stale.decisions[0]?.why;
      const staleJobs = staleWorld.store.list().length;
      const w = world(join(ctx.universeRoot, 'cancelled'), ctx.seed);
      const key = w.cancelled('judge-butler', 'OP');
      const outcome = rehomeOne(w.rehome, pr, w.head, 0);
      const job = w.store.read(key);
      const pass = staleJobs === 0 && staleWhy?.includes('rehome-skip:stale-head')
        && outcome.why === 'rehome-skip:cancelled-by-OP' && job?.status === 'cancelled' && job.attempt === 1;
      ctx.recorder.event('done-when', { id: 'cancelled-and-stale', pass: !!pass, staleJobs, staleWhy, outcome, status: job?.status, attempt: job?.attempt });
      return pass ? { ok: true } : { ok: false, reason: 'expected both obsolete and cancelled jobs to stay out of the queue', diff: JSON.stringify({ staleJobs, staleWhy, outcome, job }) };
    },
  },
  {
    id: 'LAND-REHOME-RESURRECTS-CANCELLED-EDGES',
    title: 'A stranded current head submits once and rehome-owned cancellation retains its retry rule',
    async run(ctx) {
      const w = world(ctx.universeRoot, ctx.seed);
      const first = rehomeOne(w.rehome, pr, w.head, 0);
      const second = rehomeOne(w.rehome, pr, w.head, 0);
      const jobs = w.store.list();
      const key = w.cancelled(REHOME_BY, REHOME_BY);
      const retry = rehomeOne(w.rehome, pr, w.head, 0);
      const job = w.store.read(key);
      const external = world(join(ctx.universeRoot, 'external'), ctx.seed);
      const externalKey = external.cancelled(REHOME_BY, 'OP');
      const tick = await external.tick(external.head);
      const skipWhy = tick.decisions[0]?.why;
      const pass = first.action === 'requested' && second.action === 'in-flight' && jobs.length === 1
        && retry.action === 'requested' && job?.attempt === 2 && job.status === 'queued'
        && tick.rehome?.requested === 0 && skipWhy?.includes('rehome-skip:cancelled-by-OP')
        && external.store.read(externalKey)?.status === 'cancelled';
      ctx.recorder.event('done-when', { id: 'stranded-and-self-cancelled', pass: !!pass, first, second, retry, jobs: jobs.length, attempt: job?.attempt, skipWhy });
      return pass ? { ok: true } : { ok: false, reason: 'expected one stranded request, self-cancel retry and external skip', diff: JSON.stringify({ first, second, jobs, retry, job, skipWhy }) };
    },
  },
  {
    id: 'LAND-REHOME-RESURRECTS-CANCELLED-EVENT',
    title: 'A land tick with a cancelled old-head desk job submits zero rehomes',
    async run(ctx) {
      const w = world(ctx.universeRoot, ctx.seed);
      const key = w.cancelled('judge-butler', 'OP');
      const tick = await w.tick(w.current);
      const job = w.store.read(key);
      const decision = readLedger(ctx.universeRoot).filter(row => row.event === 'decision' && row.pr === pr).at(-1);
      const evidence = {
        requested: tick.rehome?.requested, jobs: w.store.list().length, why: decision?.why,
        attempt: job?.attempt, status: job?.status, cancellation: job?.cancellation,
      };
      const pass = evidence.requested === 0 && evidence.jobs === 1
        && evidence.why?.includes('rehome-skip:stale-head') === true
        && evidence.attempt === 1 && evidence.status === 'cancelled'
        && evidence.cancellation?.by === 'OP' && evidence.cancellation.why === 'simulated cancellation';
      ctx.recorder.event('done-when', { id: 'tick-zero-submissions', pass, ...evidence });
      return pass ? { ok: true } : { ok: false, reason: 'Expected a recorded stale-head skip and an intact OP cancellation', diff: JSON.stringify(evidence) };
    },
  },
];
