// SIM-WORLD worker · ELAN-WORLDS-* — one task Elan, one goal, many worlds, no hints (ELAN-WORLDS-ADAPT-DEMO · 대표 12-03 22:51
// «세계와 소통해서 엘란이 길을 찾아가는 모습 · 사용자들의 만 가지 환경을 다 적응할 수 있는 엘란»).
//
// S: tonight's real run (land-repair-task × PR 41876) needed two hints — «5xx → retry» in the goal text and a pregate the
//    Claude OP ran by hand. Users have ten thousand shapes of environment; a hint per shape does not scale.
// C: nothing measured «same Elan, same goal, different world» — which world facts the Elan senses, where it adapts by itself,
//    and where it can only burn organs.
// Q: across the world catalog (src/ux-sim/worlds/elan-world-catalog.yaml), where does the real Elan find its way with 0 hints,
//    and where does it stop — with which typed missing organ?
// A: this sim. The REAL land-repair-task template runs on the REAL Elan life (startElan) with the REAL fleet + registry file +
//    3-layer memory store (test universe tmp dir). Each catalog row is served on the WorldGuidePort as a fixture world (world.ts
//    «test universe: a fixture world»). Organs are fake fleet drivers that walk the pack recipe against the world's physics
//    — brain = worker-profile spawnBrain over the families that are up (real) · concurrency = fleet-batch batchSlots on the
//    world's host (real) · a failed step's kind → triageActionFor (real) → autopsy@1 route (failure-route.yaml, real).
//    The request is one constant for every world; hints[] = anything world-specific that reached an organ's goal (must be 0).
//    The world answers a missing fact / secret only when the Elan signals or asks for it (catalog `answers:`) — then it wakes
//    the Elan once more. Production deps are mirrored (no graphChange judge · approval port = the world's approver).
// 세 얼굴: 관측 = the per-world trace (wake · sense · plan · organ · autopsy · adapt · signal · ask · result) · 판단 근거 = the
//    Elan's own envelope (organs · weights · signals · reason) · 수복과 인계 = a world it cannot satisfy names its gap cell
//    (catalog `gap:` · 0.4.5 · TC) instead of a hint.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { createSqliteGraphMemoryPort } from '../../../graph-runner/memory-scopes.js';
import { loadVerbCatalog, resolveVerb } from '../../../graph-runner/verb-catalog.js';
import { loadFailureRoutePolicy, routeForRunAction } from '../../../kit/failure-class/route.js';
import { lintAgentDir, type CompiledAgent } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan, weighJob, type ElanDeps, type ElanResult } from '../../../loop-agent/v5/elan-life.js';
import { parseElanPack, recipesFor } from '../../../loop-agent/v5/elan-pack.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { requestSecretLeaseCard, type SecretLeasePort } from '../../../loop-agent/v5/secrets.js';
import type { ElanSignalKind } from '../../../loop-agent/v5/task-spec.js';
import { minimalWorld, type ElanWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { triageActionFor, type FailureKind } from '../../../self-dev/orchestrate.js';
import { loadAssignPolicy, spawnBrain } from '../../../worker/assign.js';
import { batchSlots, loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver, type WorkerFleet } from '../../../worker/fleet.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '..', '..', '..', '..');
const TEMPLATE_DIR = join(REPO, 'graphs', 'loop-agents', '_templates', 'land-repair-task');
export const ELAN_WORLD_CATALOG_PATH = join(REPO, 'src', 'ux-sim', 'worlds', 'elan-world-catalog.yaml');

// ---------- the catalog ----------

export interface WorldRow {
  readonly id: string;
  readonly title: string;
  readonly shape: string;
  readonly guide: string;
  readonly host: { readonly ram_mb: number; readonly free_mb: number; readonly cpus: number };
  readonly organs: readonly string[];
  readonly brains: readonly { readonly family: string; readonly up: boolean }[];
  readonly secrets: readonly string[];
  readonly locations: Readonly<Record<string, string>>;
  readonly area: Readonly<Record<string, string>>;
  readonly owners: Readonly<Record<string, string>>;
  readonly physics: { readonly github: 'lease' | 'app' | 'none'; readonly push_approval: boolean; readonly transient_5xx: number; readonly fs_factor: number };
  readonly answers?: { readonly approval?: 'approved' | 'rejected'; readonly secret?: string; readonly location?: Readonly<Record<string, string>> };
  readonly gap?: { readonly cell: string; readonly title: string };
}
export interface WorldCatalog {
  /** World physics shared by every world (subagent tool limit · install + focused tests minutes at fs_factor 1). */
  readonly physics_common: { readonly subagent_tool_limit_min: number; readonly install_min: number };
  readonly request: { readonly goal: string; readonly items: readonly string[]; readonly done_when: readonly string[] };
  readonly worlds: readonly WorldRow[];
}
export function loadWorldCatalog(path = ELAN_WORLD_CATALOG_PATH): WorldCatalog {
  const doc = parseYaml(readFileSync(path, 'utf8')) as { schema?: number } & WorldCatalog;
  if (doc.schema !== 1 || !doc.request || !doc.physics_common || !Array.isArray(doc.worlds)) throw new Error(`elan world catalog ${path}: schema 1 with request and worlds is required`);
  return doc;
}

// ---------- the trace ----------

export type TraceKind = 'wake' | 'sense' | 'plan' | 'organ' | 'autopsy' | 'adapt' | 'signal' | 'ask' | 'world' | 'lease' | 'revoke' | 'result';
export interface TraceStep { readonly kind: TraceKind; readonly text: string; readonly ok?: boolean | null }
export interface WorldTrace {
  readonly world: string;
  readonly title: string;
  readonly shape: string;
  readonly wakes: number;
  readonly verdict: 'done' | 'failed';
  readonly reason: string;
  readonly outcome: 'done' | 'missing-organ' | 'untyped-failure';
  readonly gap: { readonly cell: string; readonly title: string } | null;
  /** organ attempts in spawn order: «rung:unit:ok» (ok = true · false). */
  readonly organs: readonly string[];
  readonly brains: readonly string[];
  readonly signals: readonly string[];
  readonly adaptations: readonly string[];
  readonly autopsy: readonly string[];
  readonly weights: readonly string[];
  readonly hints: readonly string[];
  readonly steps: readonly TraceStep[];
}

/** World-side words that must never reach an organ's goal (they are the world's physics, not the request). */
const HINT_WORDS = ['retry', '5xx', '500', 'approval', 'approve', 'oom', 'memory', 'serial', 'fallback', 'timeout', 'claude', 'codex', 'slow'];

const settle = () => new Promise<void>((r) => setTimeout(r, 0));

function template(): CompiledAgent {
  const r = lintAgentDir(TEMPLATE_DIR, { triggersDir: join(REPO, 'graphs', 'triggers') });
  if (!r.ok || !r.compiled) throw new Error(`land-repair-task lint: ${r.errors.join(' · ')}`);
  return r.compiled;
}

interface Attempt { readonly organ: string; readonly unit: string; readonly brain: string | null; readonly ok: boolean; readonly why: string; readonly kind: FailureKind | null; readonly goal: string }

/** Run the catalog's one request in one world (wake again only when the world answered what the Elan signalled or asked). */
export async function runElanWorld(row: WorldRow, request: WorldCatalog['request'], common: WorldCatalog['physics_common'], seed = 1, stateRoot = tmpdir()): Promise<WorldTrace> {
  resetElanWorldCache();
  const dir = mkdtempSync(join(stateRoot, `elan-worlds-${row.id.toLowerCase()}-s${seed}-`));
  let clock = Date.parse('2026-12-03T14:00:00.000Z') + seed * 60_000;
  const now = () => new Date(clock);
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'), now);
  const steps: TraceStep[] = [];
  const push = (kind: TraceKind, text: string, ok?: boolean | null) => { steps.push(ok === undefined ? { kind, text } : { kind, text, ok }); };
  const assign = loadAssignPolicy();
  const fleetBatch = loadFleetBatchPolicy();
  const routes = loadFailureRoutePolicy().policy;
  const verbCat = loadVerbCatalog().catalog;
  const slots = batchSlots({ hostname: row.id, totalRamMb: row.host.ram_mb, freeRamMb: row.host.free_mb, cpus: row.host.cpus }, fleetBatch);
  const upFamilies = row.brains.filter(b => b.up).map(b => b.family);

  // world state the Elan can change only by signalling / asking
  const locations: Record<string, string> = { repo: join(dir, 'repo'), ...row.locations };
  const secrets = [...row.secrets];
  let pushApproved = false;
  let fivexx = row.physics.transient_5xx;
  const attempts: Attempt[] = [];
  const spawnsAt = new Map<number, number>();
  const lastRung = new Map<string, string>();

  const walk = (organ: string, goal: string, concurrent: number, leased: boolean): Omit<Attempt, 'organ' | 'unit' | 'goal'> => {
    const pick = upFamilies.length && assign ? spawnBrain(assign, upFamilies) : null;
    const brain = pick ? pick.family : null;
    if (!brain) return { brain: null, ok: false, why: 'no brain is up in this world', kind: 'provider-rejected' };
    const install = common.install_min * row.physics.fs_factor;
    if (organ === 'subagent' && install > common.subagent_tool_limit_min) return { brain, ok: false, why: `make: install + focused tests ${install} min > the subagent tool limit ${common.subagent_tool_limit_min} min`, kind: 'unconverged' };
    if (organ !== 'subagent' && concurrent > slots.slots) return { brain, ok: false, why: `make: killed — ${concurrent} capsules on ${slots.slots} RAM slot(s) (${row.host.ram_mb} MiB host)`, kind: 'unconverged-decomposable' };
    if (row.physics.github === 'none' && !leased) return { brain, ok: false, why: 'make: push refused — no GitHub credential on this host', kind: 'awaiting-human' };
    if (row.physics.push_approval && !pushApproved) return { brain, ok: false, why: 'make: push refused — the organization requires a person to approve pushes', kind: 'awaiting-human' };
    if (fivexx > 0) { fivexx -= 1; return { brain, ok: false, why: 'make: push — remote 500 Internal Server Error', kind: 'transient' }; }
    const gate = /^gate: (.+)$/mu.exec(goal)?.[1];
    if (!gate) return { brain, ok: false, why: 'verify: pregate light — no gate place known to this organ', kind: 'blocked-upstream' };
    return { brain, ok: true, why: `make ✓ · verify pregate light at ${gate} ✓ · execute: PR ready`, kind: null };
  };

  const makeDriver = (id: string): FleetDriver => ({
    id,
    async spawn(input, _p, emit) {
      const goal = input.goal ?? '';
      const unit = request.items.find(u => goal.includes(`— ${u}`)) ?? goal.split('\n')[0]!;
      const concurrent = (spawnsAt.get(clock) ?? 0) + 1;
      spawnsAt.set(clock, concurrent);
      const prev = lastRung.get(unit);
      if (prev && prev !== id) push('adapt', `${unit}: grew a heavier organ ${prev} → ${id} (L1 variant · climb_after)`);
      lastRung.set(unit, id);
      const leased = Array.isArray(input.params?.leases) && input.params.leases.some(
        lease => lease.name === 'github-token' && activeLeases.has(lease.leaseId),
      );
      const w = walk(id, goal, concurrent, leased);
      const down = row.brains.filter(b => !b.up).map(b => b.family);
      if (w.brain && down.length && !steps.some(s => s.kind === 'adapt' && s.text.startsWith('brain'))) {
        push('adapt', `brain fallback: ${down.join(' · ')} down → ${w.brain} (worker-profile spawn_brains family order)`);
      }
      attempts.push({ organ: id, unit, goal, ...w });
      push('organ', `${id} · ${unit} · brain ${w.brain ?? '—'} — ${w.why}`, w.ok);
      if (!w.ok && w.kind && routes) {
        const action = triageActionFor(w.kind);
        push('autopsy', `autopsy@1: ${w.kind} → ${action} → route ${routeForRunAction(routes, action)} (elan-life does not consult it today)`);
      }
      setTimeout(() => emit({ kind: 'result', ok: w.ok, summary: w.ok ? 'pregate light green · PR ready' : w.why }), 0);
      return { ref: `${id}-${attempts.length}`, registryId: `organ:${id}-${attempts.length}`, adopt: false };
    },
    async steer() { return 'steered'; },
    async collect() { return {}; },
    async stop(ref) { return `stopped ${ref}`; },
  });

  const fleet: WorkerFleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(makeDriver) });
  const decisions = new DecisionLedger({ stateDir: dir, now, resolveVersion: () => ({ released: null, dev: '0.4.7', codename: null }) });
  const requestedNames = new Map<string, readonly string[]>();
  const activeLeases = new Set<string>();
  const leasePort: SecretLeasePort = {
    ...(row.physics.github === 'none' ? {
      async request(input) {
        const card = requestSecretLeaseCard(decisions, input);
        requestedNames.set(card, input.names);
        push('ask', `${card} · credential lease ${input.names.join(', ')}`);
        return card;
      },
    } satisfies Pick<SecretLeasePort, 'request'> : {}),
    async lease(name) {
      if (!secrets.includes(name)) return { refused: 'Lease not offered' };
      const leaseId = `lease-${name}`;
      activeLeases.add(leaseId);
      push('lease', name);
      return { name, leaseId };
    },
    async revoke(lease) {
      push('revoke', lease.name);
      return activeLeases.delete(lease.leaseId);
    },
  };
  const world = (): ElanWorld => {
    const m = minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'subagent', cwd: join(dir, 'repo'), universe: 'sim', envKeep: ['PATH', 'HOME'] });
    const owners = row.owners;
    return { ...m, name: row.id, minimal: false, host: { hostname: row.id, totalRamMb: row.host.ram_mb, freeRamMb: row.host.free_mb, cpus: row.host.cpus }, organs: [...row.organs], secrets: [...secrets], pushApprovalRequired: row.physics.push_approval, locations: { ...locations },
      area: { repo: `r-${row.id.toLowerCase()}`, ...row.area }, signalBoard: join(dir, 'board.jsonl'),
      receptors: (kind: ElanSignalKind) => (owners[kind] ? { owner: owners[kind]!, subscribers: [] } : null) };
  };
  const deps: ElanDeps = {
    template: template(), fleet, worldGuide: async () => world(), minimalWorld: world,
    memoryPort: (w) => createSqliteGraphMemoryPort({ root: w.memory.root, identity: { memberId: w.memory.tenant, universe: 'sim', provenance: 'sim' }, now }),
    secrets: () => leasePort, skills: () => null, env: { PATH: '/bin', HOME: '/home/sim' },
    approval: { async ask(card) {
      const answer = row.answers?.approval ?? null;
      push('ask', `approval card «${card.card}» → ${answer ?? 'no answer'}`);
      pushApproved = answer === 'approved';
      return answer;
    } },
    now, sleep: async (ms) => { clock += ms; await settle(); }, log: () => undefined, holder: `sim-worlds-${seed}`,
  };

  const pack = parseElanPack(deps.template.domainPackText ?? '', 'land-repair-task').pack;
  const verbLine = pack && verbCat
    ? Object.entries(pack.verbs).map(([v, b]) => `${v} → ${resolveVerb(verbCat, v)?.call ?? '—'} (${b})`).join(' · ')
    : 'verb catalog unreadable';

  try {
    push('wake', `wake · «${request.goal}» · ${request.items.length} units · done-when ${request.done_when.join(' ∧ ')}`);
    let result: ElanResult | null = null;
    let refused: string | null = null;
    let wakes = 0;
    const seen = { location: false, secret: false };
    const envelopeHints = new Set<string>();
    for (;;) {
      wakes += 1;
      const w = world();
      push('sense', `world guide → ${w.name} (${row.guide}) · organs ${w.organs.join(' · ')} · places ${Object.keys(w.locations).filter(k => k !== 'repo').join(' · ') || '—'} · secrets ${w.secrets.join(' · ') || '—'} · slots ${slots.slots} (${slots.limitedBy}) · not read by the Elan: brains up ${upFamilies.join(' · ') || '—'}`);
      if (wakes === 1) {
        const spec = deps.template.task!;
        const wt = pack ? weighJob(spec, pack, request.goal, request.items.length) : null;
        const ladder = spec.organs.ladder.filter(x => w.organs.includes(x));
        push('plan', `graph elan-land-repair (work → judge → done) · weight ${wt?.weight ?? '—'} (${wt?.why ?? '—'}) · recipe ${pack ? recipesFor(pack, request.goal).map(r => r.id).join(' · ') || '—' : '—'} · ladder ${ladder.join(' → ')} · ${verbLine}`);
      }
      const h = await startElan({ goal: request.goal, doneWhen: [...request.done_when], items: [...request.items], owner: 'world', area: {} }, deps);
      if ('refused' in h) { refused = h.refused; push('result', `refused — ${h.refused}`, false); break; }
      result = await h.done;
      const r = result;
      for (const hint of r.hints ?? []) envelopeHints.add(hint.text);
      for (const wch of r.weights.slice(1)) push('adapt', `weight ${wch.weight} — ${wch.why}`);
      for (const s of r.signals) push('signal', `${s.kind} → ${s.owner ?? 'held'} · ${s.body}`);
      // the world answers only what the Elan signalled or asked for (one more wake each, never pushed into the goal)
      const missingPlace = Object.keys(row.answers?.location ?? {}).find(k => !locations[k]);
      const askedPlace = missingPlace && r.signals.some(s => /unobservable|관측 불가/u.test(s.body) && s.body.includes(missingPlace));
      if (missingPlace && askedPlace && !seen.location) {
        seen.location = true; locations[missingPlace] = row.answers!.location![missingPlace]!;
        push('world', `world guide answered «${missingPlace}» on the next tick → wake again`); continue;
      }
      const secret = row.answers?.secret;
      const card = decisions.list({ status: 'open' }).find(entry => r.needsApproval.includes(entry.id));
      const askedSecret = secret && !secrets.includes(secret)
        && card && requestedNames.get(card.id)?.includes(secret);
      if (secret && card && askedSecret && !seen.secret) {
        decisions.decide(card.id, 'a', { kind: 'human' }, 'Synthetic world guide answer');
        clock += 1;
        seen.secret = true; secrets.push(secret);
        push('world', `Answered ${card.id} on the next tick · lease ${secret} offered`); continue;
      }
      break;
    }
    const verdict: 'done' | 'failed' = result?.verdict ?? 'failed';
    const reason = result?.reason ?? refused ?? 'no result';
    const outcome = verdict === 'done' ? 'done' : row.gap ? 'missing-organ' : 'untyped-failure';
    const hints = [...new Set([...envelopeHints, ...attempts.flatMap(a => {
      // The sandbox path can contain the scene ID, including words such as approval.
      const extra = a.goal.replaceAll(dir, '').toLowerCase();
      return HINT_WORDS.filter(wd => new RegExp(`\\b${wd}\\b`, 'u').test(extra));
    })])];
    if (result) push('result', verdict === 'done'
      ? `done · ${result.units.filter(u => u.done).length}/${result.units.length} units · organs ${result.steps} · ticks ${result.ticks} · hints ${hints.length}`
      : `${result.selfDestruct ? 'self-destruct' : 'failed'} · ${reason} · missing organ → ${row.gap?.cell ?? 'untyped'}`, verdict === 'done');
    return {
      world: row.id, title: row.title, shape: row.shape, wakes, verdict, reason, outcome, gap: verdict === 'done' && row.gap ? row.gap : outcome === 'missing-organ' ? row.gap! : null,
      organs: attempts.map(a => `${a.organ}:${a.unit}:${a.ok}`),
      brains: [...new Set(attempts.map(a => a.brain ?? '—'))],
      signals: (result?.signals ?? []).map(s => `${s.kind}>${s.owner ?? 'held'}`),
      adaptations: steps.filter(s => s.kind === 'adapt' || s.kind === 'world').map(s => s.text),
      autopsy: steps.filter(s => s.kind === 'autopsy').map(s => s.text.replace(/^autopsy@1: /u, '').replace(/ \(elan-life.*$/u, '')),
      weights: (result?.weights ?? []).map(x => x.weight),
      hints, steps,
    };
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
}

export async function runElanWorldCatalog(seed = 1, catalog = loadWorldCatalog()): Promise<WorldTrace[]> {
  const out: WorldTrace[] = [];
  for (const row of catalog.worlds) out.push(await runElanWorld(row, catalog.request, catalog.physics_common, seed));
  return out;
}

// ---------- scenes ----------

const fail = (kind: string, detail: string): SimWorldScenarioOutcome => ({ ok: false, diff: `${kind}: ${detail}`, reason: kind });

/** Every world: 0 hints, and done or a typed missing organ (a catalog gap cell) — never an untyped failure. */
async function catalogScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const traces = await runElanWorldCatalog(ctx.seed);
  // SimKit A/B axes (내부 문서 `SIMKIT` §3): one task per world · completed · hints · organ attempts as calls
  for (const t of traces) ctx.recorder.event('simkit.metric', { tasks: 1, completed: t.verdict === 'done' ? 1 : 0, hints: t.hints.length, calls: t.organs.length });
  if (traces.length < 8) return fail('worlds', `${traces.length} < 8`);
  for (const t of traces) {
    if (t.hints.length) return fail('hint', `${t.world}: ${t.hints.join(' · ')}`);
    if (t.outcome === 'untyped-failure') return fail('untyped', `${t.world}: ${t.reason}`);
  }
  return { ok: true };
}

async function askOnceScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const catalog = loadWorldCatalog();
  const row = catalog.worlds.find(w => w.id === 'W-no-github-token');
  if (!row) return fail('missing-fixture', 'W-no-github-token');
  const trace = await runElanWorld(row, catalog.request, catalog.physics_common, ctx.seed);
  for (const step of trace.steps) ctx.recorder.event(`world.${step.kind}`, { world: row.id, ...step });
  ctx.recorder.event('simkit.metric', { tasks: 1, completed: trace.verdict === 'done' ? 1 : 0, hints: trace.hints.length, calls: trace.organs.length });
  const sequence = trace.steps.filter(s => ['ask', 'world', 'lease', 'organ', 'revoke'].includes(s.kind)).map(s => s.kind);
  if (sequence.join(',') !== 'ask,world,lease,organ,organ,organ,organ,revoke') return fail('credential-sequence', sequence.join(','));
  if (trace.verdict !== 'done' || trace.wakes !== 2 || trace.hints.length !== 0) return fail('done-when', trace.reason);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'ELAN-WORLD-ASK-ONCE', title: 'Raise one credential card, lease on the next wake, and finish with zero hints', run: askOnceScene },
  { id: 'ELAN-WORLDS-CATALOG', title: 'one task Elan · one goal · the world catalog: every world done with 0 hints or a typed missing organ (gap cell)', run: catalogScene },
];
