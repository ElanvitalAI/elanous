// SIM-WORLD fleet · GUARDIAN-SPOT-WORKERS (0.4.5 P0 · 대표 12-04 05:46 «언제든지 종료될 수 있는 VM 싸게 · 느슨한 연합이 리질리언스를 키우게»).
// Walks the REAL graphs (graphs/triggers/guardian-spot-workers.yaml · guardian-spot-watch.yaml) node by node with the product node
// bodies (src/res-graphs/spot-workers.ts) and the REAL onboarding door (onboardHost) over a fake cloud (the spot actuator seam) and a
// fake machine (the res actuator seam). Live by default — no shadow stage (대표 12-04 01:30): the edges are hardened here instead.
// Expected values are literals from the scene and the policy file's numbers (OPS-RULES 11) · no ssh · no cloud CLI · no LLM.
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadSpotPolicy, runSpotNode, type SpotDeps, type SpotFleet } from '../../../res-graphs/spot-workers.js';

/** Scenes that judge the older lines one by one, in pools of one or two over minutes: the slow way out (fleet.leave) has its own scene,
 *  A-WAITING-GOAL-HOLDS-ONLY-THE-SPOTS-IT-NEEDS. */
export const atOnce = (policy: SpotDeps['policy']): SpotDeps['policy'] => ({ ...policy, fleet: { ...policy.fleet, leave: undefined } });

/** the scenes' month (3,000,000원 ≈ $2,143) — their pace arithmetic and the BUDGET-CAP fixture are written against it; the shipped
 *  value moves by 대표 (12-19 → 4,200,000원) without changing what these scenes prove */
const SCENE_MONTHLY_KRW = 3000000;
import { sanitizeSourceTree } from '../../../kit/remote-hand/cloud-vm-ready.js';
import type { JevAsk } from '../../../res-graphs/vm-autoscale.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
type Graph = { entry_node: string; terminal_nodes: string[]; nodes: { node_id: string; recipe?: string; max_visits: number }[]; edges: { from: string; map: Record<string, string> }[] };
const graphOf = (name: string): Graph => readGraphFile(join(REPO, 'graphs/triggers', `${name}.yaml`)) as Graph;
const T0 = Date.parse('2026-12-15T01:00:00Z');
const write = (p: string, v: unknown) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); };
const jevFollowsRule: JevAsk = async (state) => ({ ok: true, probabilities: { [(state as { rule: { choice: string } }).rule.choice]: 0.9, keep: 0.1 }, threshold: 0.7, model: 'sim' });

interface Opts {
  /** An empty book makes every provider unknown. For scenes about a larger wave: how many first tries may run at once. */
  firstTries?: number;
  worldLedgerPath?: string;
  /** offer id → cloud answer at launch (default ok) */
  stock?: Record<string, 'ok' | 'nostock' | 'error'>;
  /** aws spot price per offer id (default 0.20) */
  prices?: Record<string, number>;
  scores?: Record<string, number>;
  now?: Date;
  askOp?: SpotDeps['askOp'];
  deskRows?: SpotDeps['deskRows'];
  offerIds?: readonly string[];
  pressure?: boolean;
  conductorDir?: string;
  launchHosts?: SpotDeps['launchHosts'];
  gateMinutes?: number;
  runRateUsd?: () => number;
  quotaAvailable?: () => number;
  /** the cloud's whole quota answer for an offer (default: one pool with quotaAvailable) */
  quotaOf?: (offer: Record<string, unknown>) => unknown;
  /** the quota step itself, for a scene that runs the real one · undefined = answer as above */
  quotaStep?: (offer: Record<string, unknown>) => { status: number | null; stdout: string; stderr: string } | undefined;
  spotFirst?: SpotDeps['policy']['spot']['first'];
  /** more price-table rows (gcp spot has no live quote) */
  rates?: string;
  quotaRejectHost?: () => string | undefined;
  launchBarrier?: () => Promise<void>;
  stageSlots?: SpotDeps['stageSlots'];
  relayRoom?: SpotDeps['relayRoom'];
  brainHosts?: SpotDeps['brainHosts'];
  placedBatches?: SpotDeps['placedBatches'];
  deskRunning?: SpotDeps['deskRunning'];
  onDemandStartAllowed?: boolean;
  monthSpendUsd?: number;
  monthlyKrw?: number;
  smokeFails?: boolean;
  sourceFails?: boolean;
  onSource?: (host: string, health: string | undefined) => void;
  terminateRefused?: boolean;
  /** SPOT-IMPLEMENT-ROLE seams: the static-key lease door ⊕ a fleet batch output on the host (absent = no port) */
  lease?: SpotDeps['lease'];
  keyRefusal?: SpotDeps['keyRefusal'];
  /** SPOT-RELAY-KIT seam: the brain relay as a spot sees it (absent = no relay readiness check) */
  relay?: SpotDeps['relay'];
  readBatch?: SpotDeps['readBatch'];
  /** The shipped fleet.leave is in force. The other scenes here judge another rule in a small pool over minutes, and leave it out. */
  leavesSlowly?: true;
  /** the policy offers the scene keeps (default: r8g.2xlarge ⊕ gcp) */
  offerType?: string;
}

export function spotWorld(universe: string, o: Opts = {}) {
  const o0 = o;
  const root = join(universe, 'seat', 'RES', 'graph-state'); const seat = join(universe, 'seat');
  let now = o.now ?? new Date(T0); let n = 0;
  const calls: string[] = []; const meter: Record<string, unknown>[] = []; const incidents: string[] = [];
  const cloud: Record<string, { state: string; reason?: string }> = {};
  const notices: Record<string, string> = {};
  const load: Record<string, number> = {};
  const registry: Record<string, Record<string, unknown>> = {};
  const health: Record<string, string> = {};
  const setPressure = (on: boolean) => write(join(root, 'vm-autoscale/candidates.json'), { ts: now.toISOString(), candidates: o.onDemandStartAllowed ? [{ action: 'start', allowed: true }] : [],
    pressure: { on, sustained: on, why: on ? 'land wait/slot 5 · host-room' : 'no signal' } });
  if (o.monthSpendUsd) write(join(root, 'vm-roster/samples.jsonl'), `${JSON.stringify({ ts: now.toISOString(), hourlyUsd: o.monthSpendUsd * 6 })}\n`);
  const deps = (): SpotDeps => ({
    hqRepo: () => join(universe, 'source'), gateMirror: () => '~/mirror',
    async spotAsync(step, host, offer) {
      if (step === 'launch') await o.launchBarrier?.();
      return this.spot(step, host, offer);
    },
    // these scenes judge the demand/pressure path: floor 0 (the standing floor and the pace live in spot-workers.test.ts)
    now, root, seatState: seat, worldLedgerPath: o.worldLedgerPath, policy: ((p) => ({ ...p, ...(o0.firstTries ? { scaleUp: { ...p.scaleUp, providerStop: { ...p.scaleUp.providerStop, firstTries: o0.firstTries } } } : {}), ...(o0.spotFirst ? { spot: { ...p.spot, first: o0.spotFirst } } : {}), offers: p.offers.filter(o => o0.offerIds ? o0.offerIds.includes(o.id) : o.type === (o0.offerType ?? 'r8g.2xlarge') || o.provider === 'gcp'), fleet: { ...p.fleet, minWorkers: 0, ...(o0.leavesSlowly ? {} : { leave: undefined }) }, budget: { ...p.budget, monthlyKrw: o.monthlyKrw ?? SCENE_MONTHLY_KRW }, phases: { ...p.phases, hq_on_cloud: { ...p.phases.hq_on_cloud, minWorkers: 0 } } }))(loadSpotPolicy()),
    runRateUsd: o.runRateUsd ?? (() => 0),
    stageSlots: o.stageSlots, relayRoom: o.relayRoom, brainHosts: o.brainHosts, placedBatches: o.placedBatches, deskRunning: o.deskRunning,
    askOp: o.askOp, deskRows: o.deskRows,
    conductorDir: o.conductorDir, launchHosts: o.launchHosts,
    gateMinutes: () => o.gateMinutes ?? null,
    // 출처: AWS on-demand r8g.2xlarge Seoul = r8g.4xlarge 1.13696 / 2 (OP/cloud-rates.tsv row) — a literal here
    ratesTsv: () => 'vm\tr8g.2xlarge\tap-northeast-2\tlinux\t0.56848\n' + (o.rates ?? ''),
    rosterSampleMin: () => 10,
    leases: () => [],
    ...(o.lease ? { lease: o.lease } : {}),
    ...(o.keyRefusal ? { keyRefusal: o.keyRefusal } : {}),
    ...(o.relay ? { relay: o.relay } : {}),
    ...(o.readBatch ? { readBatch: o.readBatch } : {}),
    jev: jevFollowsRule,
    incident: { raise: (i) => { incidents.push(i.detail); return 'raised'; } },
    meter: (row) => { meter.push(row); },
    facts: { register: (h, row) => { registry[h] = row; }, retire: (h) => { delete registry[h]; } },
    onboardSafety: {
      registryHealth: (host, value) => { health[host] = value; calls.push(`health-${value}:${host}`); },
      sourceTree: (host) => {
        o.onSource?.(host, health[host]);
        let count = 0;
        return sanitizeSourceTree(host, 'linux', undefined, () => {
          count++; calls.push(`source-tree-${count}:${host}`);
          const ok = count === 3 || (count === 2 && !o.sourceFails);
          return { status: ok ? 0 : 1, stdout: count === 1 ? 'tree missing' : ok ? (count === 2 ? 'source-tree-prepared' : 'source-tree-fresh') : 'install failed', stderr: '' };
        }, 'a'.repeat(40));
      },
    },
    newHost: (offer) => `spot-${offer.provider}-sim-${++n}`,
    spot: (step, host, offer) => {
      const id = String((offer as { id?: string } | null)?.id ?? '-');
      calls.push(`${step}:${host}${step === 'launch' || step === 'price' ? `:${id}` : ''}`);
      const ok = (v: unknown) => ({ status: 0, stdout: `${JSON.stringify(v)}\n`, stderr: '' });
      switch (step) {
        case 'source': return ok({ main: 'a'.repeat(40) });
        case 'quota': return (offer && o.quotaStep?.(offer)) || ok(o.quotaOf && offer ? o.quotaOf(offer) : { pool: 'sim', available: o.quotaAvailable?.() ?? 1000, units: 8 });
        case 'score': return ok({ score: o.scores?.[id] ?? null });
        case 'price': return ok({ usd: o.prices?.[id] ?? (offer?.provider === 'aws' ? 0.2 : null) });
        case 'launch': {
          if (host === o.quotaRejectHost?.()) return { status: 6, stdout: '', stderr: 'MaxSpotInstanceCountExceeded' };
          const a = o.stock?.[id] ?? 'ok';
          if (a === 'nostock') return { status: 4, stdout: '', stderr: 'no stock: InsufficientInstanceCapacity' };
          if (a === 'error') return { status: 1, stdout: '', stderr: 'launch failed: UnauthorizedOperation' };
          cloud[host] = { state: 'running' }; return ok({ instanceId: `i-${host}`, publicIp: '203.0.113.9', zone: 'z', type: 't', market: 'spot' });
        }
        case 'join': return ok({ tailnetIp: '100.64.0.9' });
        case 'version': return ok({ eln: '0.4.5-dev.0 261204_0600 7f9a255a9d0000000000000000000000000000ff' });
        case 'auth': return ok({ repo: 'ok' });
        case 'smoke': return o.smokeFails ? { status: 1, stdout: '', stderr: 'task failed on host: SPOT_TASK rc=1' } : ok({ task: 'SPOT_TASK sha=0123456789abcdef0123456789abcdef01234567 secs=2 rc=0', tests: (offer as { tests?: string[] }).tests });
        case 'notice': return notices[host] ? ok(JSON.parse(notices[host])) : ok({ notice: null });
        case 'cloud': return ok({ state: cloud[host]?.state ?? 'gone', reason: cloud[host]?.reason ?? '' });
        case 'terminate': if (o.terminateRefused) return { status: 3, stdout: '', stderr: 'refused: owner mark missing' }; if (cloud[host]) cloud[host].state = 'terminated'; return ok({ terminated: host });
        default: return { status: 2, stdout: '', stderr: `unknown ${step}` };
      }
    },
    res: (step, host) => {
      calls.push(`res-${step}:${host}`);
      if (step === 'detect') return { status: 0, stdout: '{"os":"linux-ubuntu","cpus":8,"ramGiB":64,"ramBytes":68719476736,"container":"docker","wsl":false}\n', stderr: '' };
      if (step === 'signal') return { status: 0, stdout: `${load[host] ?? 0} ${load[host] ?? 0} ${load[host] ?? 0} 1/200 1\n8\nhand-work 0\n`, stderr: '' };
      return { status: 0, stdout: `${step} ok\n`, stderr: '' };
    },
  });
  /** Walks one graph from its entry with the product node bodies; returns the node path. */
  async function walk(name: 'guardian-spot-workers' | 'guardian-spot-prepare' | 'guardian-spot-watch' | 'warm-pool-keeper', d = deps()): Promise<string[]> {
    const g = graphOf(name); const path: string[] = []; const visits: Record<string, number> = {};
    let node = g.entry_node;
    while (!g.terminal_nodes.includes(node)) {
      const def = g.nodes.find(x => x.node_id === node)!;
      visits[node] = (visits[node] ?? 0) + 1;
      if (visits[node] > def.max_visits) throw new Error(`${name}: ${node} over max_visits`);
      path.push(node);
      const out = await runSpotNode(def.recipe!.replace(/^(?:cmd:res|handler:)-?spot-/, ''), d, path);
      const next = g.edges.find(e => e.from === node)?.map[out.outcome];
      if (!next) throw new Error(`${name}: ${node} outcome ${out.outcome} has no edge`);
      node = next;
    }
    path.push(node);
    // What this round launched is prepared by its own graph, which the handover file starts.
    if (name === 'guardian-spot-workers' && path.includes('launch') && existsSync(join(root, 'spot-workers/prepare-wanted.json'))) path.push(...await walk('guardian-spot-prepare', d));
    return path;
  }
  const prevPr = process.env.ELANOUS_RES_SMOKE_PR;
  return {
    root, calls, meter, incidents, registry, health, cloud, notices, load, walk, setPressure, deps,
    tick(min: number) { now = new Date(now.getTime() + min * 60_000); },
    get now() { return now; },
    fleet: (): SpotFleet => JSON.parse(readFileSync(join(root, 'spot-workers/fleet.json'), 'utf8')) as SpotFleet,
    burstHosts: (): string[] => existsSync(join(root, 'burst-hosts.json')) ? (JSON.parse(readFileSync(join(root, 'burst-hosts.json'), 'utf8')) as { host: string }[]).map(r => r.host) : [],
    ready: (h: string): string | null => existsSync(join(root, 'ready.json')) ? (JSON.parse(readFileSync(join(root, 'ready.json'), 'utf8')) as Record<string, { state: string }>)[h]?.state ?? null : null,
    events: (): Array<Record<string, unknown>> => readFileSync(join(root, 'spot-workers/events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>),
    restoreEnv() { if (prevPr === undefined) delete process.env.ELANOUS_RES_SMOKE_PR; else process.env.ELANOUS_RES_SMOKE_PR = prevPr; },
  };
}

const eq = (what: string, got: unknown, want: unknown): string | null => JSON.stringify(got) === JSON.stringify(want) ? null : `${what}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`;
const verdict = (...diffs: Array<string | null>): SimWorldScenarioOutcome => { const d = diffs.filter(Boolean); return d.length ? { ok: false, diff: d.join(' | ') } : { ok: true }; };
async function scene(universe: string, o: Opts, fn: (w: ReturnType<typeof spotWorld>) => Promise<SimWorldScenarioOutcome>): Promise<SimWorldScenarioOutcome> {
  const w = spotWorld(universe, o);
  try { return await fn(w); } finally { w.restoreEnv(); }
}

export async function demandScene(universe: string, opts: Opts, verify: (w: ReturnType<typeof spotWorld>, before: number) => Promise<SimWorldScenarioOutcome>) {
  let want = 1;
  return scene(universe, { ...opts, gateMinutes: 9, stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 2 + want * 10 } } } }) }, async (w) => {
    // Seed five with ticks accepted by both the old and new graph. Nine-minute gates turn every ten queued items into one worker.
    for (let i = 0; i < 5; i++) {
      w.tick(25); w.setPressure(true);
      want = i + 1;
      await w.walk('guardian-spot-workers');
      for (const worker of w.fleet().workers) w.load[worker.host] = 8;
    }
    want = 12;
    w.tick(1); w.setPressure(true);
    return verify(w, w.fleet().workers.length);
  });
}

export const spotWorkerScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-DEMAND-PROPORTIONAL',
    title: 'Five busy workers and demand for twelve → seven launches and seven verified admissions in one tick',
    run: ({ universeRoot }) => {
      let barrier: Promise<void> | undefined;
      let release: (() => void) | undefined;
      let flight = 0;
      return demandScene(universeRoot, { launchBarrier: async () => {
        if (!barrier) return;
        if (++flight === 7) release?.();
        await barrier;
      } }, async (w, before) => {
        barrier = new Promise<void>(resolve => { release = resolve; });
        const walk = w.walk('guardian-spot-workers');
        // One event-loop turn lets the fake cloud see all submissions before any completion.
        await new Promise(resolve => setTimeout(resolve, 0));
        const concurrent = flight;
        release?.();
        await walk;
        const added = w.fleet().workers.slice(before);
        return verdict(eq('starting fleet', before, 5), eq('parallel launch requests', concurrent, 7),
          eq('same-tick launches', added.length, 7),
          eq('same-tick verified admissions', added.filter(worker => worker.state === 'ready').length, 7));
      });
    },
  },
  {
    id: 'SPOT-DEMAND-BUDGET-ROOM',
    title: 'The live pace can pay for three additional workers → only three are launched',
    run: ({ universeRoot }) => {
      let onDemandRate = 0;
      return demandScene(universeRoot, { runRateUsd: () => onDemandRate }, async (w, before) => {
        // ~$2143 over ~396 remaining hours permits ~$5.41/h. Existing spend rate $4.70/h leaves room for three $0.20/h VMs.
        onDemandRate = 3.7;
        await w.walk('guardian-spot-workers');
        return verdict(eq('budget-bounded ready additions', w.fleet().workers.slice(before).map(x => x.state), ['ready', 'ready', 'ready']));
      });
    },
  },
  {
    id: 'SPOT-DEMAND-QUOTA-BACKOFF',
    title: 'Three slots in quota, one revoked during admission → two verified, no retries until failure backoff expires',
    run: ({ universeRoot }) => {
      let available = 1000;
      let reject: string | undefined;
      return demandScene(universeRoot, { quotaAvailable: () => available, quotaRejectHost: () => reject }, async (w, before) => {
        available = 24;
        reject = 'spot-aws-sim-7';
        await w.walk('guardian-spot-workers');
        const added = w.fleet().workers.slice(before);
        w.tick(1);
        w.setPressure(true);
        const launches = () => w.calls.filter(c => c.startsWith('launch:')).length;
        const afterFirst = launches();
        await w.walk('guardian-spot-workers');
        const duringBackoff = launches();
        const backoff = JSON.stringify(w.events()).includes('failed launch backoff');   // SPOT-PROVIDER-BACKOFF: that provider only, so the reason sits on its offers
        available = 1000;
        for (const row of added) w.load[row.host] = 8;
        w.tick(20);
        w.setPressure(true);
        await w.walk('guardian-spot-workers');
        return verdict(eq('quota-bounded calls', afterFirst - before, 3),
          eq('partial result', added.map(x => x.state), ['ready', 'failed', 'ready']),
          eq('no cloud remnant for quota rejection', w.cloud[reject], undefined),
          eq('calls in backoff', duringBackoff, afterFirst), eq('backoff recorded', backoff, true),
          eq('recovered to demand after backoff', w.fleet().workers.filter(x => x.state === 'ready').length, 12));
      });
    },
  },
  {
    id: 'SPOT-DEMAND-RUNAWAY',
    title: 'Twenty launches in the previous hour blocks scale-up and appears in guardian KPI',
    run: ({ universeRoot }) => demandScene(universeRoot, {}, async (w, before) => {
      const fleet = w.fleet();
      const at = w.now.toISOString();
      fleet.workers.push(...Array.from({ length: 20 }, (_, i) => ({ ...fleet.workers[0]!, host: `spot-runaway-${i}`,
        instanceId: `i-runaway-${i}`, state: 'retired' as const, launchedAt: at, stateAt: at, endedAt: at })));
      write(join(w.root, 'spot-workers/fleet.json'), fleet);
      await w.walk('guardian-spot-workers');
      const status = await runSpotNode('status', w.deps());
      const kpi = JSON.parse(readFileSync(join(w.root, 'spot-workers/status.json'), 'utf8')).scaleUp;
      const deny = w.events().find(e => e.kind === 'guard-deny' && String(e.deny).startsWith('runaway:'))?.deny;
      return verdict(eq('no extra cloud launch', w.calls.filter(c => c.startsWith('launch:')).length, before),
        eq('runaway status emitted', status.outcome, 'ok'),
        eq('KPI counter and limit', [kpi.recentLaunches, kpi.launchLimit], [23, 19]),
        eq('same reason on ledger and KPI', deny, 'runaway: launches last hour 23 > 19 (want + step_max)'),
        eq('KPI reason', kpi.reason, deny));
    }),
  },
  {
    id: 'SPOT-LAUNCH-ONBOARD-TAKES-WORK',
    title: 'Sustained backlog with the on-demand pool exhausted → one spot worker launched, joined, onboarded by one real task PASS, then in the pregate pool',
    run: ({ universeRoot }) => scene(universeRoot, {}, async (w) => {
      w.setPressure(true);
      const path = await w.walk('guardian-spot-workers');
      const f = w.fleet().workers[0];
      return verdict(
        eq('path', path, ['facts', 'guard', 'decide', 'launch', 'report', 'done', 'prepare', 'done']),
        eq('worker', [f?.host, f?.state, f?.offerId, f?.hourlyUsd], ['spot-aws-sim-1', 'ready', 'aws-spot-r8g-2xl-c', 0.2]),
        eq('door steps before admission', w.calls.filter(c => /^(res-|version|auth|smoke)/.test(c)), ['res-detect:spot-aws-sim-1', 'res-sanitize:spot-aws-sim-1', 'version:spot-aws-sim-1', 'auth:spot-aws-sim-1', 'smoke:spot-aws-sim-1']),
        eq('takes work (pregate pool ⊕ ready ⊕ world registry)', [w.burstHosts(), w.ready('spot-aws-sim-1'), w.registry['spot-aws-sim-1']?.roles], [['spot-aws-sim-1'], 'ready', ['gate', 'test']]),
        eq('meter', w.meter.map(m => [m.action, m.source, m.market, m.hourlyUsd]), [['start', 'guardian-spot', 'spot', 0.2]]),
      );
    }),
  },
  {
    id: 'SPOT-PREEMPT-DRAIN-CHECKPOINT',
    title: 'A preemption notice mid-task → the going-away world fact (pool contract) · out of the pregate pool at once · retired after goneBy',
    run: ({ universeRoot }) => scene(universeRoot, {}, async (w) => {
      w.setPressure(true);
      await w.walk('guardian-spot-workers');
      w.load['spot-aws-sim-1'] = 6; // mid-task: busy
      w.tick(10);
      w.notices['spot-aws-sim-1'] = JSON.stringify({ schema: 1, host: 'spot-aws-sim-1', provider: 'aws', reason: 'spot-preempt', source: 'aws-instance-action',
        noticeAt: w.now.toISOString(), goneBy: new Date(w.now.getTime() + 120_000).toISOString(), writer: 'guardian.spot-watch' });
      const watchPath = await w.walk('guardian-spot-watch');
      const factPath = join(w.root, 'going-away', 'spot-aws-sim-1.json');
      const fact = existsSync(factPath) ? JSON.parse(readFileSync(factPath, 'utf8')) as Record<string, unknown> : null;
      const drained = w.fleet().workers[0];
      const poolAfterNotice = w.burstHosts();
      w.tick(3); w.setPressure(false); w.cloud['spot-aws-sim-1'].state = 'terminated';
      const retirePath = await w.walk('guardian-spot-workers');
      return verdict(
        eq('watch path', watchPath, ['watch', 'verify', 'done']),
        eq('fact (UNIFIED-FLEET-POOL contract)', fact && [fact.schema, fact.host, fact.reason, fact.source, fact.provider, fact.writer, Date.parse(String(fact.goneBy)) - Date.parse(String(fact.noticeAt))],
          [1, 'spot-aws-sim-1', 'spot-preempt', 'aws-instance-action', 'aws', 'guardian.spot-watch', 120_000]),
        eq('draining at once', [drained.state, poolAfterNotice, w.ready('spot-aws-sim-1'), 'spot-aws-sim-1' in w.registry], ['draining', [], 'failed', false]),
        eq('retired after goneBy', [retirePath, w.fleet().workers[0].state], [['facts', 'guard', 'decide', 'retire', 'report', 'done'], 'retired']),
        eq('meter', w.meter.map(m => m.action), ['start', 'stop']),
      );
    }),
  },
  {
    id: 'SPOT-NO-STOCK-FALLBACK',
    title: 'Every spot offer out of stock (and gcp unpriced) → defer without buying fixed capacity',
    run: ({ universeRoot }) => scene(universeRoot, { stock: { 'aws-spot-r8g-2xl-c': 'nostock', 'aws-spot-r8g-2xl-a': 'nostock', 'aws-spot-r8g-2xl-b': 'nostock' } }, async (w) => {
      w.setPressure(true);
      const path = await w.walk('guardian-spot-workers');
      const live = w.fleet().workers.filter(x => x.state === 'ready');
      const skips = w.events().filter(e => e.kind === 'offer-skip').map(e => e.id);
      return verdict(
        eq('path', path, ['facts', 'guard', 'decide', 'launch', 'report', 'done']),
        eq('launch order', w.calls.filter(c => c.startsWith('launch:')).map(c => c.split(':')[2]), ['aws-spot-r8g-2xl-c', 'aws-spot-r8g-2xl-a', 'aws-spot-r8g-2xl-b']),
        eq('gcp skipped (no live price · no table rate)', skips, loadSpotPolicy().offers.filter(o => o.provider === 'gcp').map(o => o.id)),
        eq('no worker', live, []),
      );
    }),
  },
  {
    id: 'SPOT-PRICE-SPIKE-NEXT-ZONE',
    title: 'A spot price above the offer cap → that zone skipped, the next zone launched',
    run: ({ universeRoot }) => scene(universeRoot, { prices: { 'aws-spot-r8g-2xl-c': 0.41 } }, async (w) => {
      w.setPressure(true);
      await w.walk('guardian-spot-workers');
      const skip = w.events().find(e => e.kind === 'offer-skip' && e.id === 'aws-spot-r8g-2xl-c');
      return verdict(
        eq('skip why', skip?.why, 'price $0.41/h > cap $0.35'),
        eq('launched', w.fleet().workers.map(x => x.offerId), ['aws-spot-r8g-2xl-a']),
      );
    }),
  },
  {
    id: 'SPOT-BUDGET-CAP-NO-LAUNCH',
    title: 'The month VM spend at the 3,000,000원 line → no launch, the deny recorded',
    // Policy budget is 3,000,000 / 1400 = $2142.86. The fixture spends $2143 before proposing a launch.
    run: ({ universeRoot }) => scene(universeRoot, { monthSpendUsd: 2143 }, async (w) => {
      w.setPressure(true);
      const path = await w.walk('guardian-spot-workers');
      const deny = w.events().find(e => e.kind === 'guard-deny')?.deny;
      return verdict(
        eq('path', path, ['facts', 'guard', 'report', 'done']),
        eq('deny', typeof deny === 'string' && deny.startsWith('runaway: budget pace $2143 > $2143'), true),
        eq('no cloud launch', w.calls.filter(c => c.startsWith('launch')), []),
      );
    }),
  },
  {
    id: 'SPOT-ON-DEMAND-POOL-FIRST',
    // standing duty (대표 12-04 06:39 «스팟 기본»): policy launch_when.require_on_demand_pool_exhausted = false — the id is kept, the answer flipped
    title: 'Backlog while the on-demand start pool could still start a stopped VM → spot first (standing duty), not the on-demand VM',
    run: ({ universeRoot }) => scene(universeRoot, { onDemandStartAllowed: true }, async (w) => {
      w.setPressure(true);
      const path = await w.walk('guardian-spot-workers');
      return verdict(eq('path', path, ['facts', 'guard', 'decide', 'launch', 'report', 'done', 'prepare', 'done']),
        eq('spot launched', w.fleet().workers.map(x => [x.market, x.state]), [['spot', 'ready']]));
    }),
  },
  {
    id: 'SPOT-MASS-PREEMPTION',
    title: 'Two spot workers taken back by the cloud inside 30 min → both gone facts · spot held · no fixed purchase',
    run: ({ universeRoot }) => scene(universeRoot, {}, async (w) => {
      w.setPressure(true);
      await w.walk('guardian-spot-workers');
      w.load['spot-aws-sim-1'] = 6;   // the first worker is busy — an idle one would hold the second launch (no add while idle)
      w.tick(25); w.setPressure(true);
      await w.walk('guardian-spot-workers');
      const first = w.fleet().workers.filter(x => x.state === 'ready').map(x => x.host);
      w.tick(5);
      for (const h of first) w.cloud[h] = { state: 'terminated', reason: 'Server.SpotInstanceTermination' };
      await w.walk('guardian-spot-watch');
      const facts = first.map(h => existsSync(join(w.root, 'going-away', `${h}.json`)));
      const gone = w.fleet().workers.filter(x => x.state === 'gone').map(x => x.host);
      w.tick(1); w.setPressure(true);
      await w.walk('guardian-spot-workers');
      const firstAttempt = w.now.toISOString();
      w.tick(21); w.setPressure(true);
      await w.walk('guardian-spot-workers');
      const last = w.fleet().workers.at(-1)!;
      const held = (ts: string) => w.events().filter(e => e.ts === ts && e.kind === 'offer-skip' && String(e.why).startsWith('mass preemption')).map(e => e.id);
      // SPOT-PREEMPT-HOLD-PER-PROVIDER (12-17): the AWS reclaim wave holds the AWS region only — GCP offers are judged on their own
      const expectedHeld = ['aws-spot-r8g-2xl-c', 'aws-spot-r8g-2xl-a', 'aws-spot-r8g-2xl-b'];
      return verdict(
        eq('two ready before', first, ['spot-aws-sim-1', 'spot-aws-sim-2']),
        eq('facts written', facts, [true, true]),
        eq('gone', gone, ['spot-aws-sim-1', 'spot-aws-sim-2']),
        eq('spot held at first attempt', held(firstAttempt), expectedHeld),
        eq('spot held at retry', held(w.now.toISOString()), expectedHeld),
        eq('no new worker', [last.market, last.state], ['spot', 'gone']),
      );
    }),
  },
  {
    id: 'SPOT-ONBOARD-FAIL-NEVER-WORKS',
    title: 'The one real task fails at onboarding → the worker never enters the pool and is terminated in the same run',
    run: ({ universeRoot }) => scene(universeRoot, { smokeFails: true }, async (w) => {
      w.setPressure(true);
      const path = await w.walk('guardian-spot-workers');
      return verdict(
        eq('path', path, ['facts', 'guard', 'decide', 'launch', 'report', 'done', 'prepare', 'done']),
        eq('never in pool or registry', [w.burstHosts(), Object.keys(w.registry)], [[], []]),
        eq('terminated', [w.calls.includes('terminate:spot-aws-sim-1'), w.fleet().workers[0].state], [true, 'failed']),
      );
    }),
  },
  {
    id: 'SPOT-OWNERSHIP-REFUSED',
    title: 'The cloud refuses terminate (no owner mark) → nothing else touched · one GUARDIAN incident · the row stays for a person',
    run: ({ universeRoot }) => scene(universeRoot, { smokeFails: true, terminateRefused: true }, async (w) => {
      w.setPressure(true);
      await w.walk('guardian-spot-workers');
      return verdict(
        eq('incident', w.incidents.map(i => i.split(' — ')[0]), ['[GUARDIAN-SPOT] terminate failed: spot-aws-sim-1']),
        eq('row not closed', w.fleet().workers[0].endedAt ?? null, null),
      );
    }),
  },
];

export const simWorldScenarios = spotWorkerScenarios;
