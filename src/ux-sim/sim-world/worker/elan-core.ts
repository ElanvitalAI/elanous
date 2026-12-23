// SIM-WORLD worker · V5-CORE-* — Elan core (LOOP-AGENT-V5-TASK-MODE · 대표 12-02 22:1x~23:2x). The real land-repair template
// (graphs/loop-agents/_templates/land-repair-task · lint-compiled) runs the real Elan life (src/loop-agent/v5/elan-life.ts) on a
// real fleet + registry file + 3-layer memory store (test universe tmp dir). Organs are fake fleet drivers with scripted outcomes
// (the organ generators themselves are covered by W-FLEET-*). Expectations are literals — never read back from the template.
//   V5-CORE-LIFE        refusal without done-when · area lock · full life (subagent fails → hand grown → done) · cleanse receipt ·
//                       secret leased and revoked, value 0 anywhere · dormant-warm row · organ rows parented to the Elan
//   V5-CORE-WARM-LESSON second goal in the same area wakes the same Elan (generation 2) · recalled lesson starts it on hand →
//                       1 organ instead of 2 · another area recalls nothing (contamination 0) · pool-full at max_active
//   V5-CORE-SELF-DESTRUCT every organ fails → self-destruct at max_failures · one state.health incident · retired · organs 0
//   V5-CORE-FLEET-SIX   the Elan on the fleet face: spawn · observe · send · steer · collect · stop (stop = self-destruct)
//   V5-CORE-WORLDS      the same template in a federation world (guide answers · board · receptor owner · secrets) and a
//                       single-PC world (no guide → minimal · missing places held · no false completion)
//   V5-CORE-WEIGHT      «README 한 줄» → feather with 0 device calls · «착지 수리 5건» → heavy (parallel 3) stepping down to normal
//   V5-CORE-GROW        one Elan grows feather → normal → heavy (subagent · hand · child-harness fail, ta ok) · same memory graph ·
//                       organs left working 0
//   V5-CORE-SKILL       a pack workflow with a skill node: world with the skill → skill ran, done · world without → install
//                       proposal, needs approval, 0 organs
//   V5-CORE-PACK        a lesson verified in 2 areas → Elan pack v2 · rollback → v3 with 0 grown lessons
//   V5-CORE-STEER       a note from another surface (a second driver with no handle — another process · `eln elan steer`) goes
//                       through the ledger inbox and reaches the live organ and the next organ's goal (ELAN-V5 S12.c)
//   V5-CORE-ARG         대표 12-03 S7.c: a failed run → the supervise tick adds an in-vocabulary node (L2) with a receipt (what · why ·
//                       signal · before/after hash) → the first run on it fails → auto rollback · applied again → helped → kept ·
//                       one-command rollback → v1 hash · an out-of-vocabulary node → proposal, graph unchanged
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createSqliteGraphMemoryPort } from '../../../graph-runner/memory-scopes.js';
import { lintAgentDir, type CompiledAgent } from '../../../loop-agent/v3/agent-yaml.js';
import { createElanLedger } from '../../../loop-agent/v5/elan-ledger.js';
import { resetElanWorldCache, startElan, type ElanDeps, type ElanRequest, type ElanResult, type SkillPort } from '../../../loop-agent/v5/elan-life.js';
import { currentElanGraph, graphHash, rollbackElanGraph } from '../../../loop-agent/v5/elan-graph.js';
import { DEFAULT_ELAN_WORKFLOW, loadElanPack, parseElanPack, rollbackElanPack } from '../../../loop-agent/v5/elan-pack.js';
import type { SecretLeasePort } from '../../../loop-agent/v5/secrets.js';
import { minimalWorld, type ElanWorld, type WorldGuidePort } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver, type WorkerFleet } from '../../../worker/fleet.js';
import { createElanFleetDriver } from '../../../worker/fleet-elan.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '..', '..', '..', '..');
const TEMPLATE_DIR = join(REPO, 'graphs', 'loop-agents', '_templates', 'land-repair-task');
const fail = (kind: string, detail: string): SimWorldScenarioOutcome => ({ ok: false, diff: `${kind}: ${detail}`, reason: kind });
const settle = (ms = 1) => new Promise<void>((r) => setTimeout(r, ms));

function template(): CompiledAgent {
  const r = lintAgentDir(TEMPLATE_DIR, { triggersDir: join(REPO, 'graphs', 'triggers') });
  if (!r.ok || !r.compiled) throw new Error(`land-repair-task lint: ${r.errors.join(' · ')}`);
  return r.compiled;
}

type Behaviour = 'ok' | 'fail' | 'hold';
/** Fake organs: each driver id answers by a script (organ id → behaviour) · ok summary carries «ready» (the pack judge). */
function fakeOrgans(script: (organ: string, goal: string) => Behaviour) {
  const spawned: { organ: string; goal: string; parent: string | undefined; repo: unknown }[] = [];
  const holds = new Map<string, () => void>();
  const steered: string[] = [];
  const make = (id: string): FleetDriver => ({
    id,
    async spawn(input, _p, emit) {
      const n = spawned.push({ organ: id, goal: input.goal ?? '', parent: input.parent, repo: (input.params as { repo?: unknown } | undefined)?.repo });
      const ref = `${id}-${n}`;
      const b = script(id, input.goal ?? '');
      if (b === 'hold') holds.set(ref, () => emit({ kind: 'result', ok: false, summary: 'stopped' }));
      else setTimeout(() => emit({ kind: 'result', ok: b === 'ok', summary: b === 'ok' ? `pregate green · ready` : 'pregate red' }), 0);
      return { ref, registryId: `organ:${ref}`, adopt: false };
    },
    async steer(_ref, input) { steered.push(input); return 'steered'; },
    async collect() { return {}; },
    async stop(ref) { holds.get(ref)?.(); holds.delete(ref); return `stopped ${ref}`; },
  });
  return { drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(make), spawned, steered };
}

interface Rig {
  readonly dir: string;
  readonly store: WorkerRegistryStore;
  readonly fleet: WorkerFleet;
  readonly organs: ReturnType<typeof fakeOrgans>;
  readonly secretLog: string[];
  deps(over?: Partial<ElanDeps>): ElanDeps;
  world(name: 'federation' | 'pc'): ElanWorld;
  close(): void;
}

const SECRET_VALUE = 'sim-secret-value-7f3a'; // the value a fake vault holds — must appear nowhere in what the Elan writes

function rig(ctx: SimWorldScenarioContext, script: (organ: string, goal: string) => Behaviour, extraDrivers: (fleet: () => WorkerFleet, deps: () => ElanDeps) => FleetDriver[] = () => []): Rig {
  resetElanWorldCache();
  const dir = mkdtempSync(join(tmpdir(), `elan-core-s${ctx.seed}-`));
  let clock = Date.parse('2026-12-02T23:00:00.000Z') + ctx.seed * 60_000;
  const now = () => new Date(clock);
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'), now);
  const organs = fakeOrgans(script);
  const secretLog: string[] = [];
  const secrets: SecretLeasePort = {
    async lease(name) { secretLog.push(`lease ${name}`); return { name, leaseId: `lease-${secretLog.length}` }; },
    async revoke(l) { secretLog.push(`revoke ${l.leaseId}`); return true; },
  };
  const base = (name: 'federation' | 'pc'): ElanWorld => {
    const m = minimalWorld({ stateRoot: join(dir, name), localOrgan: 'subagent', cwd: join(dir, 'repo'), universe: 'sim', envKeep: ['PATH'] });
    if (name === 'pc') return m;
    return { ...m, name: 'federation', minimal: false, host: { hostname: 'sim-federation', totalRamMb: 65536, freeRamMb: 52000, cpus: 16, load1: 0 }, organs: ['subagent', 'hand', 'child-harness', 'ta'], secrets: ['github-token'], skillsAvailable: [],
      locations: { repo: join(dir, 'repo'), train: 'train:land', gate: 'gate:pregate' }, signalBoard: join(dir, 'federation', 'board.jsonl'),
      receptors: (kind) => (kind === 'need.resource' ? { owner: 'RESOURCE-OWNER', subscribers: [] } : kind === 'state.health' ? { owner: 'HEALTH-OWNER', subscribers: [] } : kind === 'result.pr-ready' ? { owner: 'TRAIN-OWNER', subscribers: ['JUDGE-OWNER'] } : null) };
  };
  let deps!: ElanDeps;
  let fleet!: WorkerFleet;
  const policy = loadWorkerFleetPolicy();
  fleet = createWorkerFleet({ store, policy, drivers: [...organs.drivers, ...extraDrivers(() => fleet, () => deps)] });
  const make = (over: Partial<ElanDeps> = {}): ElanDeps => {
    deps = {
      template: template(), fleet, worldGuide: async () => base('federation'), minimalWorld: () => base('pc'),
      memoryPort: (w) => createSqliteGraphMemoryPort({ root: w.memory.root, identity: { memberId: w.memory.tenant, universe: 'sim', provenance: 'sim' }, now }),
      secrets: () => secrets, skills: () => null, env: { PATH: '/bin', HOME: '/home/sim', SIM_TOKEN: SECRET_VALUE }, now,
      sleep: async (ms) => { clock += ms; await settle(); }, log: () => undefined, holder: `sim-${ctx.seed}`, ...over,
    };
    return deps;
  };
  make();
  return { dir, store, fleet, organs, secretLog, deps: make, world: base, close: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const REQ = (seed: number, over: Partial<ElanRequest> = {}): ElanRequest => ({
  goal: `PR ${4200 + seed} was refused by the train — bring it back to a ready state with a fresh receipt`, doneWhen: ['probe:pr-ready'], owner: 'TRAIN', area: { repo: `repo-${seed}` }, ...over,
});
async function run(req: ElanRequest, deps: ElanDeps): Promise<ElanResult | string> {
  const h = await startElan(req, deps);
  if ('refused' in h) return h.refused;
  return h.done;
}
const organsOf = (r: ElanResult) => r.organs.map(o => `${o.organ}:${o.ok}`).join(',');

// ---------- scenes ----------

async function life(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  let first = true;
  const R = rig(ctx, (organ) => (organ === 'subagent' ? 'fail' : organ === 'hand' && first ? 'ok' : 'hold'));
  try {
    const noDone = await startElan({ goal: 'repair', owner: 'TRAIN', area: { repo: 'x' } }, R.deps({ template: { ...template(), task: { ...template().task!, doneWhen: [] } } }));
    if (!('refused' in noDone) || !noDone.refused.startsWith('done_when is required')) return fail('t1-refused', JSON.stringify(noDone));
    const h = await startElan(REQ(ctx.seed), R.deps());
    if ('refused' in h) return fail('start', h.refused);
    const second = await startElan(REQ(ctx.seed, { goal: 'another repair on the same area please' }), R.deps());
    if (!('refused' in second) || !second.refused.startsWith(`locked: ${h.id} is active on this area`)) return fail('t2-lock', JSON.stringify(second));
    const r = await h.done; first = false;
    if (r.verdict !== 'done' || r.reason !== 'done-when passed') return fail('verdict', `${r.verdict} ${r.reason}`);
    if (h.id !== 'elan-land-repair-task-1' || r.generation !== 1 || r.warm) return fail('id', `${h.id} g${r.generation} warm ${r.warm}`);
    if (organsOf(r) !== 'subagent:false,hand:true' || r.steps !== 2) return fail('organs', `${organsOf(r)} steps ${r.steps}`);
    if (r.weight !== 'normal' || r.weights.map(w => w.weight).join('>') !== 'normal') return fail('weight', JSON.stringify(r.weights));
    if (r.cleanse.residue.length !== 0 || r.cleanse.leases !== 1 || r.cleanse.revoked !== 1 || r.cleanse.values !== 0) return fail('cleanse', JSON.stringify(r.cleanse));
    if (R.secretLog.join(',') !== 'lease github-token,revoke lease-1') return fail('secrets', R.secretLog.join(','));
    const ledgerText = readdirSync(join(R.dir, 'federation', 'elans', 'ledger')).filter(f => f.endsWith('.json')).map(f => readFileSync(join(R.dir, 'federation', 'elans', 'ledger', f), 'utf8')).join('');
    const board = readFileSync(join(R.dir, 'federation', 'board.jsonl'), 'utf8');
    for (const [where, text] of [['envelope', JSON.stringify(r)], ['ledger', ledgerText], ['board', board], ['organ goals', JSON.stringify(R.organs.spawned)]] as const) {
      if (text.includes(SECRET_VALUE)) return fail('secret-value', `found in ${where}`);
    }
    const row = createElanLedger(join(R.dir, 'federation', 'elans', 'ledger'), () => new Date()).get(h.id);
    if (row?.state !== 'dormant' || !row.warmUntil || row.steps !== 2) return fail('ledger', JSON.stringify(row));
    const parents = [...new Set(R.organs.spawned.map(s => s.parent))].join(',');
    if (parents !== `elan:${h.id}`) return fail('organ-parent', parents);
    if (!R.organs.spawned[0]!.goal.includes('train: train:land')) return fail('world-place', R.organs.spawned[0]!.goal);
    // ELAN-ORGAN-REPO-PARAM: the child-harness driver refuses a spawn without params.repo — every organ carries the world's repo
    if (R.organs.spawned.some(s => s.repo !== join(R.dir, 'repo'))) return fail('organ-repo', JSON.stringify(R.organs.spawned.map(s => s.repo)));
    ctx.recorder.event('elan-core:life', { seed: ctx.seed, organs: organsOf(r) });
    return { ok: true };
  } finally { R.close(); }
}

async function warmLesson(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const R = rig(ctx, (organ) => (organ === 'subagent' ? 'fail' : organ === 'hand' ? 'ok' : 'hold'));
  try {
    const r1 = await run(REQ(ctx.seed), R.deps());
    if (typeof r1 === 'string') return fail('r1', r1);
    const r2 = await run(REQ(ctx.seed, { goal: `PR ${5200 + ctx.seed} was refused by the train — bring it back to a ready state with a fresh receipt` }), R.deps());
    if (typeof r2 === 'string') return fail('r2', r2);
    if (r2.id !== r1.id || r2.generation !== 2 || !r2.warm) return fail('warm', `${r2.id} g${r2.generation} warm ${r2.warm}`);
    if (!r2.lessonApplied || !r2.recalled.includes('template:lesson.rung')) return fail('recall', JSON.stringify(r2.recalled));
    if (r1.steps !== 2 || r2.steps !== 1 || organsOf(r2) !== 'hand:true') return fail('steps', `${r1.steps} → ${r2.steps} ${organsOf(r2)}`);
    const other = await run(REQ(ctx.seed, { area: { repo: `other-${ctx.seed}` } }), R.deps());
    if (typeof other === 'string') return fail('other', other);
    if (other.id === r1.id || other.recalled.length !== 0 || other.lessonApplied || other.steps !== 2) return fail('contamination', `${other.id} recalled ${other.recalled.join(',')} steps ${other.steps}`);
    // pool: max_active 3 — three held areas, the fourth is refused
    const H = rig({ ...ctx, seed: ctx.seed + 100 } as SimWorldScenarioContext, () => 'hold');
    try {
      const hs = [];
      for (const a of ['p1', 'p2', 'p3']) { const h = await startElan(REQ(ctx.seed, { area: { repo: a } }), H.deps()); if ('refused' in h) return fail('pool-start', h.refused); hs.push(h); }
      const fourth = await startElan(REQ(ctx.seed, { area: { repo: 'p4' } }), H.deps());
      if (!('refused' in fourth) || fourth.refused !== 'pool-full: 3 active ≥ max_active 3') return fail('pool-full', JSON.stringify(fourth));
      for (const h of hs) h.stop('sim end');
      for (const h of hs) { const r = await h.done; if (!r.selfDestruct || r.reason !== 'stopped: sim end') return fail('pool-stop', r.reason); }
    } finally { H.close(); }
    ctx.recorder.event('elan-core:warm', { seed: ctx.seed, steps: [r1.steps, r2.steps] });
    return { ok: true };
  } finally { R.close(); }
}

async function selfDestruct(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const R = rig(ctx, () => 'fail');
  try {
    const r = await run(REQ(ctx.seed), R.deps());
    if (typeof r === 'string') return fail('start', r);
    if (!r.selfDestruct || r.verdict !== 'failed' || r.reason !== 'repeated failure 4 ≥ max_failures 4') return fail('destruct', `${r.selfDestruct} ${r.reason}`);
    if (organsOf(r) !== 'subagent:false,hand:false,child-harness:false,ta:false') return fail('organs', organsOf(r));
    const health = r.signals.filter(s => s.kind === 'state.health');
    if (health.length !== 1 || health[0]!.owner !== 'HEALTH-OWNER' || health[0]!.body !== 'self-destruct: repeated failure 4 ≥ max_failures 4') return fail('incident', JSON.stringify(health));
    const row = createElanLedger(join(R.dir, 'federation', 'elans', 'ledger'), () => new Date()).get(r.id);
    if (row?.state !== 'retired') return fail('retired', JSON.stringify(row));
    const working = R.fleet.list().filter(w => w.state === 'working');
    if (working.length !== 0) return fail('organs-left', JSON.stringify(working));
    return { ok: true };
  } finally { R.close(); }
}

async function fleetSix(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const R = rig(ctx, () => 'hold',
    (_fleet, deps) => [createElanFleetDriver((input) => startElan({ goal: input.goal ?? '', doneWhen: ['probe:pr-ready'], owner: input.owner, area: { repo: `six-${ctx.seed}` } }, deps()))]);
  try {
    const sp = await R.fleet.spawn({ target: 'elan', owner: 'TRAIN', goal: 'fix README typo', params: { template: 'land-repair-task' } });
    if (!sp.ok || sp.driver !== 'elan' || sp.workerId !== 'elan:elan-land-repair-task-1') return fail('spawn', JSON.stringify(sp));
    const ob = R.fleet.observe(sp.workerId);
    if (!('state' in ob) || ob.state !== 'working') return fail('observe', JSON.stringify(ob));
    for (let i = 0; i < 400 && R.organs.spawned.length === 0; i += 1) await settle();
    if (R.organs.spawned.length !== 1 || R.organs.spawned[0]!.organ !== 'subagent') return fail('organ', JSON.stringify(R.organs.spawned));
    const grown = async () => { const c = await R.fleet.collect(sp.workerId); return !('refused' in c) && (c.tail ?? '').includes('organs 1'); };
    for (let i = 0; i < 400 && !(await grown()); i += 1) await settle();
    const se = await R.fleet.send(sp.workerId, { id: 'm1', from: 'TRAIN', to: sp.workerId, kind: 'request', priority: 'normal', body: 'keep the diff small' });
    const st = await R.fleet.steer(sp.workerId, 'only the README');
    if (!se.ok || !st.ok) return fail('send-steer', JSON.stringify([se, st]));
    if (R.organs.steered.join('|') !== 'keep the diff small|only the README') return fail('steered', R.organs.steered.join('|'));
    const mid = await R.fleet.collect(sp.workerId);
    if ('refused' in mid || mid.final || !mid.tail?.startsWith('elan-land-repair-task-1 run · normal')) return fail('collect-mid', JSON.stringify(mid));
    const stop = await R.fleet.stop(sp.workerId, 'parent moved on');
    if (!stop.ok || stop.detail !== 'Elan elan-land-repair-task-1 self-destructed: parent moved on') return fail('stop', JSON.stringify(stop));
    const end = await R.fleet.collect(sp.workerId);
    if ('refused' in end || !end.final || end.result?.ok !== false || !end.result.summary.includes('stopped: parent moved on')) return fail('collect-end', JSON.stringify(end));
    const rows = R.store.listWorkers().map(w => `${w.id.split(':')[0]}:${w.kind}:${w.actualState}:${w.parent ?? '-'}`).sort();
    if (JSON.stringify(rows) !== JSON.stringify(['elan:elan:failed:-', 'organ:inline-agent:failed:elan:elan-land-repair-task-1'])) return fail('rows', JSON.stringify(rows));
    return { ok: true };
  } finally { R.close(); }
}

async function worlds(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const R = rig(ctx, (organ) => (organ === 'subagent' || organ === 'hand' ? 'ok' : 'hold'));
  try {
    const goal = `PR ${4200 + ctx.seed} refused: stale-base — repair to ready`;
    const fed = await run(REQ(ctx.seed, { goal }), R.deps());
    const guide: WorldGuidePort | null = null;
    resetElanWorldCache();
    const pc = await run(REQ(ctx.seed, { goal, area: {} }), R.deps({ worldGuide: guide }));
    if (typeof fed === 'string' || typeof pc === 'string') return fail('start', `${fed} / ${pc}`);
    if (fed.world.name !== 'federation' || fed.world.minimal || fed.world.reason !== 'world guide answered (federation)') return fail('fed-world', JSON.stringify(fed.world));
    if (pc.world.name !== 'minimal' || !pc.world.minimal || pc.world.reason !== 'no world guide bound — minimal world') return fail('pc-world', JSON.stringify(pc.world));
    if (fed.verdict !== 'done' || pc.verdict !== 'failed' || pc.reason !== 'unobservable: world locations train · gate') return fail('verdicts', `${fed.reason} / ${pc.reason}`);
    if (organsOf(fed) !== 'hand:true' || organsOf(pc) !== '') return fail('organs', `${organsOf(fed)} / ${organsOf(pc)}`);
    if (fed.recipes.join(',') !== 'stale-base' || pc.recipes.join(',') !== 'stale-base') return fail('recipes', `${fed.recipes} / ${pc.recipes}`);
    const fedSig = fed.signals.map(s => `${s.kind}>${s.owner}:${s.to}:${s.held}`).join(',');
    if (fedSig !== 'result.pr-ready>TRAIN-OWNER:board:false') return fail('fed-signals', fedSig);
    const pcSig = pc.signals.map(s => `${s.kind}>${s.owner}:${s.to}:${s.held}`).join(',');
    if (pcSig !== 'need.resource>null:log:true,need.resource>null:log:true,need.resource>null:log:true') return fail('pc-signals', pcSig);
    if (fed.cleanse.leases !== 1 || pc.cleanse.leases !== 0) return fail('leases', `${fed.cleanse.leases} / ${pc.cleanse.leases}`);
    return { ok: true };
  } finally { R.close(); }
}

async function weight(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const R = rig(ctx, (organ) => (organ === 'subagent' || organ === 'hand' ? 'ok' : 'hold'));
  try {
    const warmup = await run(REQ(ctx.seed, { area: { repo: 'warmup' } }), R.deps());
    if (typeof warmup === 'string') return fail('warmup', warmup);
    const feather = await run(REQ(ctx.seed, { goal: 'fix README typo', area: { repo: `readme-${ctx.seed}` } }), R.deps());
    if (typeof feather === 'string') return fail('feather', feather);
    if (feather.weight !== 'feather' || feather.verdict !== 'done' || organsOf(feather) !== 'subagent:true') return fail('feather-run', `${feather.weight} ${feather.reason} ${organsOf(feather)}`);
    const d = feather.devices;
    if (`${d.world},${d.secrets},${d.memoryWrite},${d.promote},${d.packGrowth},${d.signals},${d.skills}` !== '0,0,0,0,0,0,0') return fail('feather-devices', JSON.stringify(d));
    const items = ['4301', '4302', '4303', '4304', '4305'];
    const heavy = await run(REQ(ctx.seed, { goal: 'repair refused PRs to ready', items, area: { repo: `five-${ctx.seed}` } }), R.deps());
    if (typeof heavy === 'string') return fail('heavy', heavy);
    if (heavy.verdict !== 'done' || heavy.units.filter(u => u.done).length !== 5) return fail('heavy-run', heavy.reason);
    if (heavy.weights.map(w => `${w.weight}:${w.why}`).join(' > ') !== 'heavy:5 units ≥ heavy_items_min 4 > normal:2 units left < heavy_items_min') return fail('heavy-weights', JSON.stringify(heavy.weights));
    const firstTick = R.organs.spawned.filter(s => s.goal.startsWith('repair refused PRs to ready — 430')).slice(0, 3).map(s => s.goal.split('\n')[0]).join(' | ');
    if (firstTick !== 'repair refused PRs to ready — 4301 | repair refused PRs to ready — 4302 | repair refused PRs to ready — 4303') return fail('heavy-parallel', firstTick);
    return { ok: true };
  } finally { R.close(); }
}

async function grow(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const R = rig(ctx, (organ) => (organ === 'ta' ? 'ok' : 'fail'));
  try {
    const r = await run(REQ(ctx.seed, { goal: 'fix README typo' }), R.deps());
    if (typeof r === 'string') return fail('start', r);
    if (r.verdict !== 'done' || organsOf(r) !== 'subagent:false,hand:false,child-harness:false,ta:true') return fail('organs', `${r.reason} ${organsOf(r)}`);
    if (r.weights.map(w => w.weight).join('>') !== 'feather>normal>heavy') return fail('weights', JSON.stringify(r.weights));
    const working = R.fleet.list().filter(w => w.state === 'working');
    if (working.length !== 0) return fail('organs-left', JSON.stringify(working));
    // the same Elan wakes again in this area: its memory carries the heavy organ (ta) → it starts heavy, 1 organ
    const again = await run(REQ(ctx.seed, { goal: 'fix README typo again' }), R.deps());
    if (typeof again === 'string') return fail('again', again);
    if (again.id !== r.id || organsOf(again) !== 'ta:true' || again.weights[again.weights.length - 1]!.weight !== 'heavy') return fail('again-run', `${again.id} ${organsOf(again)} ${JSON.stringify(again.weights)}`);
    return { ok: true };
  } finally { R.close(); }
}

const SKILL_WORKFLOW = [
  'graph_id: elan-summarize-then-work', 'version: 1', 'entry_node: summarize', 'terminal_nodes: [done, failed]', 'nodes:',
  "  - { node_id: summarize, kind: capability, recipe: 'handler:elan-skill', max_visits: 1, input: { skill: doc-summary } }",
  "  - { node_id: work, kind: agent, recipe: 'handler:elan-work', max_visits: 1 }",
  "  - { node_id: judge, kind: judge, recipe: 'handler:elan-done-when', max_visits: 1 }",
  "  - { node_id: done, kind: gate, recipe: 'handler:elan-end', max_visits: 1 }",
  "  - { node_id: failed, kind: gate, recipe: 'handler:elan-end', max_visits: 1 }",
  'edges:', '  - { from: summarize, on: outcome, map: { ok: work, fail: failed } }', '  - { from: work, on: outcome, map: { ok: judge, fail: failed } }',
  '  - { from: judge, on: outcome, map: { ok: done, fail: failed } }',
].join('\n');

async function skill(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const R = rig(ctx, (organ) => (organ === 'hand' ? 'ok' : organ === 'subagent' ? 'fail' : 'hold'));
  try {
    const ran: string[] = [];
    const skills: SkillPort = { async run(name, input) { ran.push(`${name}@${input.elan}`); return { ok: true, output: 'the refusal is a must-fix on the auth path' }; } };
    const withSkill = await run(REQ(ctx.seed), R.deps({ workflowText: SKILL_WORKFLOW, skills: () => skills,
      worldGuide: async () => ({ ...R.world('federation'), skillsAvailable: ['doc-summary'] }) }));
    if (typeof withSkill === 'string') return fail('with', withSkill);
    if (withSkill.verdict !== 'done' || withSkill.skillsRun.join(',') !== 'doc-summary:ok' || ran.join(',') !== `doc-summary@${withSkill.id}`) return fail('with-run', `${withSkill.reason} ${withSkill.skillsRun}`);
    if (!R.organs.spawned[0]!.goal.includes('note: doc-summary: the refusal is a must-fix on the auth path')) return fail('skill-note', R.organs.spawned[0]!.goal);
    resetElanWorldCache();
    const before = R.organs.spawned.length;
    const without = await run(REQ(ctx.seed, { area: { repo: `noskill-${ctx.seed}` } }), R.deps({ workflowText: SKILL_WORKFLOW, skills: () => skills }));
    if (typeof without === 'string') return fail('without', without);
    if (without.verdict !== 'failed' || without.needsApproval.join(',') !== 'install skill doc-summary' || without.reason !== 'needs approval: install skill doc-summary') return fail('without-run', `${without.reason} ${without.needsApproval}`);
    if (R.organs.spawned.length !== before || without.steps !== 0) return fail('without-organs', `${R.organs.spawned.length - before}`);
    const prop = without.signals.filter(s => s.kind === 'proposal').map(s => s.body).join(' | ');
    if (prop !== 'install skill doc-summary (world federation does not offer it) — approval card') return fail('proposal', prop);
    return { ok: true };
  } finally { R.close(); }
}

async function packGrowth(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const R = rig(ctx, (organ) => (organ === 'subagent' ? 'fail' : organ === 'hand' ? 'ok' : 'hold'));
  try {
    const a = await run(REQ(ctx.seed, { area: { repo: 'area-a' } }), R.deps());
    const b = await run(REQ(ctx.seed, { area: { repo: 'area-b' } }), R.deps());
    if (typeof a === 'string' || typeof b === 'string') return fail('runs', `${a} / ${b}`);
    if (a.packVersion !== 1 || b.packVersion !== 2) return fail('versions', `${a.packVersion} → ${b.packVersion}`);
    const packRoot = join(R.dir, 'federation', 'elans', 'packs');
    const base = parseElanPack(readFileSync(join(TEMPLATE_DIR, 'pack.yaml'), 'utf8'), 'land-repair-task').pack!;
    const grown = loadElanPack(base, packRoot, 'land-repair-task');
    if (grown.version !== 2 || grown.lessons.map(l => `${l.key}=${l.text}@${l.areas.length}`).join(',') !== 'lesson.rung=rung=hand@2') return fail('grown', JSON.stringify(grown.lessons));
    const v = rollbackElanPack(packRoot, 'land-repair-task', 1, new Date('2026-12-02T23:30:00.000Z'));
    const back = loadElanPack(base, packRoot, 'land-repair-task');
    if (v !== 3 || back.version !== 3 || back.lessons.length !== 0 || back.recipes.map(r => r.id).join(',') !== 'stale-receipt,stale-base,ratchet,merge-race,pregate-red,review-must-fix') return fail('rollback', `${v} ${back.version} ${back.lessons.length} ${back.recipes.map(r => r.id).join(',')}`);
    return { ok: true };
  } finally { R.close(); }
}

async function steerAnySurface(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const R = rig(ctx, () => 'hold');
  try {
    const h = await startElan(REQ(ctx.seed), R.deps());
    if ('refused' in h) return fail('start', h.refused);
    for (let i = 0; i < 400 && R.organs.spawned.length === 0; i += 1) await settle();
    // another surface: a driver in «another process» (no handle for this Elan) reaching it by the ledger door only
    const ledger = createElanLedger(join(R.dir, 'federation', 'elans', 'ledger'), () => new Date());
    const other = createElanFleetDriver(async () => ({ refused: 'not here' }), ledger);
    const sent = await other.send!(h.id, { id: `m-${ctx.seed}`, from: 'TELEGRAM', to: h.id, kind: 'request', priority: 'normal', body: `seed ${ctx.seed}: use the merge-race recipe` });
    if (sent !== `queued for ${h.id} (its next tick)`) return fail('queued', String(sent));
    const unknown = await other.steer!('elan-land-repair-task-99', 'x').then(() => 'ok', (e: Error) => e.message);
    if (unknown !== 'Elan elan-land-repair-task-99 is not active') return fail('unknown', unknown);
    for (let i = 0; i < 400 && !R.organs.steered.length; i += 1) await R.deps().sleep(1000);
    if (R.organs.steered.join('|') !== `seed ${ctx.seed}: use the merge-race recipe`) return fail('steered', R.organs.steered.join('|'));
    if (ledger.get(h.id)?.inbox?.length !== 0) return fail('inbox-drained', JSON.stringify(ledger.get(h.id)?.inbox));
    h.stop('sim end');
    const r = await h.done;
    if (r.reason !== 'stopped: sim end') return fail('stop', r.reason);
    return { ok: true };
  } finally { R.close(); }
}

const VERIFY_NODE = { id: 'verify', kind: 'agent', recipe: 'handler:elan-work' } as const;
async function argGrowth(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  let mode: 'fail' | 'ok' = 'fail';
  const R = rig(ctx, () => mode);
  try {
    const packRoot = join(R.dir, 'federation', 'elans', 'packs');
    const WF = template().workflowText ?? '';
    const v1 = graphHash(WF || DEFAULT_ELAN_WORKFLOW);
    let proposeNode: { id: string; kind: string; recipe: string } = VERIFY_NODE;
    const deps = () => R.deps({ graphChange: (view) => ({ after: 'work', node: proposeNode, why: `seed ${ctx.seed}: a verify pass after work`, signal: view.reason }) });
    // run 1 fails → the supervise tick grows the graph (L2 · in the vocabulary: handler:elan-work is already used)
    const r1 = await run(REQ(ctx.seed), deps());
    if (typeof r1 === 'string') return fail('r1', r1);
    const c1 = r1.graph.changes[0];
    if (r1.verdict !== 'failed' || r1.graph.version !== 1 || !c1?.applied || !c1.receipt) return fail('apply', JSON.stringify(r1.graph));
    if (c1.receipt.what !== 'add-node verify (handler:elan-work) after work' || c1.receipt.why !== `seed ${ctx.seed}: a verify pass after work`
      || c1.receipt.signal !== r1.reason || c1.receipt.beforeHash !== v1 || c1.receipt.afterHash === v1) return fail('receipt', JSON.stringify(c1.receipt));
    const g2 = currentElanGraph(packRoot, 'land-repair-task', WF);
    if (g2.version !== 2 || !g2.onTrial || !g2.text.includes('node_id: verify')) return fail('v2', `${g2.version} ${g2.onTrial}`);
    // run 2 = the first run on v2 fails → auto rollback (effect bad) to v1's text
    const r2 = await run(REQ(ctx.seed), deps());
    if (typeof r2 === 'string') return fail('r2', r2);
    const c2 = r2.graph.changes[0];
    if (r2.graph.version !== 2 || c2?.receipt?.what !== 'rollback to v1' || c2.receipt.signal !== 'effect bad: the first run on the new version failed' || c2.receipt.afterHash !== v1)
      return fail('auto-rollback', JSON.stringify(r2.graph));
    if (!r2.signals.some(s => s.kind === 'state.health' && s.body === 'graph v2 rolled back to v1 (effect bad)')) return fail('rollback-signal', JSON.stringify(r2.signals));
    const g3 = currentElanGraph(packRoot, 'land-repair-task', WF);
    if (g3.version !== 3 || g3.hash !== v1 || g3.onTrial) return fail('v3', `${g3.version} ${g3.hash}`);
    // run 3 fails again → applied again (v4) · run 4 passes on it → helped, kept (no rollback)
    const r3 = await run(REQ(ctx.seed), deps());
    if (typeof r3 === 'string' || !r3.graph.changes[0]?.applied) return fail('r3', typeof r3 === 'string' ? r3 : JSON.stringify(r3.graph));
    mode = 'ok';
    const r4 = await run(REQ(ctx.seed), deps());
    if (typeof r4 === 'string' || r4.verdict !== 'done' || r4.graph.version !== 4 || r4.graph.changes.length !== 0) return fail('r4', typeof r4 === 'string' ? r4 : `${r4.verdict} ${JSON.stringify(r4.graph)}`);
    const g4 = currentElanGraph(packRoot, 'land-repair-task', WF);
    if (g4.version !== 4 || g4.onTrial) return fail('helped', `${g4.version} ${g4.onTrial}`);
    // one command back (eln elan rollback land-repair-task) → v5 = v1's graph
    const back = rollbackElanGraph(packRoot, 'land-repair-task', WF, 'person', 'sim', false, new Date('2026-12-03T00:30:00.000Z'));
    if (!back || back.version !== 5 || back.to !== 3 || back.receipt.afterHash !== v1 || currentElanGraph(packRoot, 'land-repair-task', WF).hash !== v1) return fail('one-command', JSON.stringify(back));
    // out of the vocabulary (a recipe the graph does not use) → L3 replan → a proposal · the graph does not change
    mode = 'fail'; proposeNode = { id: 'wipe', kind: 'agent', recipe: 'handler:elan-skill' };
    const r5 = await run(REQ(ctx.seed), deps());
    if (typeof r5 === 'string') return fail('r5', r5);
    const c5 = r5.graph.changes[0];
    if (!c5 || c5.applied || c5.why !== 'cap L2 은 replan(L3) 를 허용하지 않는다') return fail('out-of-vocab', JSON.stringify(r5.graph));
    if (!r5.signals.some(s => s.kind === 'proposal' && s.body.startsWith('graph change for land-repair-task: add-node wipe (handler:elan-skill)'))) return fail('proposal', JSON.stringify(r5.signals));
    if (currentElanGraph(packRoot, 'land-repair-task', WF).version !== 5) return fail('unchanged', 'graph moved');
    return { ok: true };
  } finally { R.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'V5-CORE-LIFE', title: 'Elan life: done-when required · one active per area · subagent fails → hand grown → done · cleanse receipt residue 0 · lease leased+revoked, value 0 anywhere · dormant-warm · organs parented to the Elan', run: life },
  { id: 'V5-CORE-WARM-LESSON', title: 'warm reuse: same area wakes the same Elan (g2) · recalled lesson → 1 organ instead of 2 · other area recalls nothing · pool-full at max_active 3', run: warmLesson },
  { id: 'V5-CORE-SELF-DESTRUCT', title: 'every organ fails → self-destruct at max_failures 4 · one state.health incident to its owner · retired · organs working 0', run: selfDestruct },
  { id: 'V5-CORE-FLEET-SIX', title: 'the Elan on the fleet face: spawn · observe · send · steer · collect · stop (self-destruct) · registry: the Elan row ⊕ its organ row', run: fleetSix },
  { id: 'V5-CORE-WORLDS', title: 'same template, two worlds: federation (guide · board · receptor owner · secret) and single PC (minimal · log · held) — both done', run: worlds },
  { id: 'V5-CORE-WEIGHT', title: 'weight: «fix README typo» → feather with 0 device calls · 5 PRs → heavy, 3 in parallel, steps down to normal', run: weight },
  { id: 'V5-CORE-GROW', title: 'one Elan grows feather → normal → heavy (subagent · hand · child-harness fail, ta ok) · organs working 0 · next wake starts heavy from memory', run: grow },
  { id: 'V5-CORE-SKILL', title: 'pack workflow with a skill node: skill in the world → ran, done · skill missing → install proposal, needs approval, 0 organs', run: skill },
  { id: 'V5-CORE-PACK', title: 'Elan pack growth: lesson verified in 2 areas → v2 · rollback to 1 → v3 with 0 grown lessons', run: packGrowth },
  { id: 'V5-CORE-STEER', title: 'a note from another surface (another process · eln elan steer) → ledger inbox → the live organ at the next tick · unknown Elan refused', run: steerAnySurface },
  { id: 'V5-CORE-ARG', title: 'L2 in-vocabulary add-node by the Elan itself: receipt (what · why · signal · hashes) · auto rollback on a bad first run · kept when it helps · one-command rollback · out of vocabulary = proposal', run: argGrowth },
];

// Two distinct siblings report the same failure. Observe the remaining sibling's
// actual dispatch and the next generation's memory-backed choice.
export async function repeatedUnionFailure(ctx: SimWorldScenarioContext, host: NonNullable<ElanWorld['host']>): Promise<SimWorldScenarioOutcome> {
  const R = rig(ctx, organ => organ === 'subagent' ? 'fail' : 'ok');
  try {
    const deps = R.deps({ worldGuide: async () => ({ ...R.world('federation'), host }) });
    const items = ['part-a', 'part-b', 'part-c'];
    const first = await run(REQ(ctx.seed, { items }), deps);
    if (typeof first === 'string') return fail('start', first);
    const failed = first.organs.filter(o => !o.ok);
    const spared = first.organs.filter(o => o.unit === items[2]);
    ctx.recorder.event('union.siblings', { organs: first.organs });
    if (first.verdict !== 'done' || failed.length !== 2 || new Set(failed.map(o => o.unit)).size !== 2 ||
        failed.some(o => o.organ !== 'subagent') || spared.length !== 1 || spared[0]?.organ !== 'hand' || !spared[0].ok)
      return fail('sibling lesson', JSON.stringify(first.organs));
    const next = await run(REQ(ctx.seed, { items: ['part-d'] }), deps);
    if (typeof next === 'string') return fail('resume', next);
    ctx.recorder.event('union.recall', { recalled: next.recalled, organs: next.organs });
    if (next.id !== first.id || !next.lessonApplied || !next.recalled.includes('template:lesson.rung') ||
        organsOf(next) !== 'hand:true') return fail('warm lesson', JSON.stringify(next.organs));
    return { ok: true };
  } finally { R.close(); }
}
