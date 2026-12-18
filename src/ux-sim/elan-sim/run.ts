// ELAN-SIM-M0 (대표 12-12 07시대 «엘란을 하나 만들 때 엘란 시뮬레이션도») — 정본 내부 문서 `ELAN-SIM`.
// S: an Elan (loop agent) is a declaration (agent.yaml) ⊕ shared logic (a node kind) — and the 12-11 night showed three ways it
//    goes wrong that no test saw as the Elan: a brain that answers «no action» on a flow miss (BRD-RATE-VS-STOCK) · a definition
//    that lint REFUSES and stops silently (DSP 3h) · two Elans handing the same cells back and forth (SPLIT-1 · HAND-04).
// C: the BRD sim test already ticks BRD on a synthetic world (rights-turn-kind.sim.test.ts) · supervisorTick is the one real tick
//    door (lint → incident on refusal → tickAgent) · kit/incident is the real ledger.
// Q: how does one scene file drive any Elan through N ticks on the real door and say what it did against what it should do?
// A: a pure scene (elan-sim-scene@1) → copy the shipped agent package to a temp tree (+ overlay) → supervisorTick on it per tick
//    with ports that record every interaction → events → the expected-behaviour table ⊕ the federation detectors → one
//    elan-sim-receipt@1 (same input = same bytes). No new node kind, no new execution path: the binder only builds the kind's deps.
//
// 세 얼굴: 관측 = the receipt (per tick KPI · actions · refusals · brain calls) ⊕ alarms / 판단 근거 = the scene's expect table ⊕
//          graphs/policies/elan-sim.yaml (detector thresholds) / 수복과 인계 = exit 1 names the failed expect rows · exit 2 =
//          unsupported (kind · brain mode) or infra, never counted as a pass.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { loadLoopViewPolicy, loopViewPolicyPath, loopLiveness } from '../../loop-agent/v3/loop-view.js';
import { createCoordHomeostasisBody, COORD_HOMEOSTASIS_KIND } from '../../loop-agent/v3/coord-homeostasis-kind.js';
import { buildAgentDump, loadLoopDumpPolicy, loopDumpPolicyPath } from '../../loop-agent/v3/loop-dump.js';
import { homeostasisPolicyPath, loadHomeostasisPolicy, observeCycle } from '../../kit/coord-homeostasis/live.js';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { canonicalJson } from '../sim-world/recorder.js';
import { loadCard, kpiOk, type AgentCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import type { AgentBody, AgentPorts, TickReport, VoiceLlm } from '../../loop-agent/runtime.js';
import { lintSupervisor, supervisorDef, supervisorTick } from '../../loop-agent/v3/supervisor.js';
import { openLintRefusals } from '../../loop-agent/v3/agent-lint-gate.js';
import { genGoalYaml } from '../../loop-agent/v3/card-gen.js';
import { createRightsTurnBody, parseRightsTurnSpec, RIGHTS_TURN_KIND, type RightsTurnDeps, type RightsTurnSpec } from '../../loop-agent/v3/rights-turn-kind.js';
import { loadRights, type RightsPorts } from '../../kit/agent-rights/index.js';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../kit/incident/index.js';
import { detectAll, type Alarm, type AlarmKind, type OwnerTick, type TraceRow } from './detectors.js';
import { loadElanSimPolicy, REPO_ROOT, type ElanSimPolicy } from './policy.js';
import { parseElanSimScene, type ElanSimScene, type ExpectKind, type SceneCell, type SceneExpect, type SceneTick, type SceneMail } from './scene.js';
import { behaviorConfig, lintBehavior, matchBehavior } from './behavior.js';
import { bindRunDoctor } from './run-doctor-binder.js';
import { behaviorRowId, loadBehavior, type BehaviorExpect } from './run-doctor-behavior.js';
import type { WorkerWatchDeps } from '../../loop-agent/v3/worker-watch-kind.js';
import { worldRunner, WorldSpecError } from './worlds/index.js';
import { createBody as createDspBody, isReady, type Cell, type Hand, type Hint, type DspDeps } from '../../loop-agent/bodies/hand-steward.js';
import { runSupplyRefill } from '../../kit/supply-refill/live.js';
import { loadPipelineCheckPolicy } from '../../kit/pipeline-check/index.js';
import { loadPullPolicy } from '../../kit/work-pull/policy.js';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import type { TickNodeRunner } from '../../loop-agent/runtime.js';
import { liveStageTargets as liveTargets } from '../../kit/elan-organ/stage-jam-live.js';

export const ELAN_SIM_RECEIPT_SCHEMA = 'elan-sim-receipt@1';
const MIN_MS = 60_000;

export interface ElanSimEvent { readonly tick: number; readonly kind: ExpectKind | 'diagnosis'; readonly row?: string; readonly to?: string; readonly alarm?: AlarmKind; readonly detail: string }
export interface ElanSimTickRow {
  readonly tick: number; readonly at: string; readonly woke: boolean;
  readonly kpi: { readonly name: string; readonly value: number | null; readonly ok: boolean | null };
  readonly judgement: string;
  readonly actions: readonly { readonly row: string; readonly line: string }[];
  readonly refused: readonly string[];
  readonly events: readonly ElanSimEvent[];
  readonly resources: { readonly brainCalls: number; readonly costUsd: number };
}
export interface ElanSimExpectRow { readonly expect: Omit<BehaviorExpect, 'kind'> & { readonly kind: BehaviorExpect['kind'] | 'behavior' }; readonly pass: boolean; readonly why: string }
/** `known-defect` = the scene failed AND it carries `known_defect:` (a pinned, not-yet-fixed defect · does not block · names its cell). */
export type ElanSimVerdict = 'pass' | 'fail' | 'known-defect' | 'unsupported' | 'error';
export interface ElanSimReceipt {
  readonly schema: typeof ELAN_SIM_RECEIPT_SCHEMA;
  readonly scene: string; readonly title: string; readonly agent: string; readonly brain: string; readonly seed: number | null;
  readonly kind: string | null;
  readonly verdict: ElanSimVerdict;
  readonly reason: string | null;
  readonly lint: { readonly ok: boolean; readonly errors: readonly string[] } | null;
  readonly ticks: readonly ElanSimTickRow[];
  readonly expect: readonly ElanSimExpectRow[];
  readonly alarms: readonly Alarm[];
  readonly warnings: readonly string[];
  /** the scene's known_defect mark (cell · owner · note) — null on an ordinary scene */
  readonly knownDefect: { readonly cell: string; readonly owner: string | null; readonly note: string | null } | null;
  readonly totals: { readonly ticks: number; readonly brainCalls: number; readonly costUsd: number; readonly expectPass: number; readonly expectFail: number };
  readonly digest: string;
}

export interface ElanSimRunOptions {
  readonly policy?: ElanSimPolicy;
  /** run only the first N ticks of the scene */
  readonly ticks?: number;
  /** the repo whose graphs/ the agent package is copied from (default: this checkout) */
  readonly repoRoot?: string;
  /** A/B merge patch applied to the temporary agent.yaml after the scene overlay. */
  readonly agentPatch?: Record<string, unknown>;
  /** Parent directory for all temporary scene state. */
  readonly universeRoot?: string;
}

// ── the binder: kind → the deps of that kind's body on the scene world. ──────────────
interface World {
  measures: Record<string, number | null>;
  boards: { current: string; next: string | null; ready: Record<string, SceneCell[]> } | null;
  tabs: Record<string, boolean>;
  context: Record<string, string>;
  situation: string;
  brain: string[] | null;
  brainCalls: number;
  /** TC-ELAN-ACTS-ON-MAIL: the Elan's unread mail (scene mail arrives per tick · an ack removes it) */
  inbox: SceneMail[];
}
interface Recorder { tick: number; events: ElanSimEvent[]; trace: TraceRow[] }

interface Binder {
  readonly body: AgentBody;
  readonly workerWatch?: WorkerWatchDeps;
  behaviorFacts?(): Readonly<Record<string, number | null>>;
  /** the world's KPI value for the card's KPI (a tick the agent did not wake) */
  worldKpi(): number | null;
  readonly nodeRunners?: Readonly<Record<string, TickNodeRunner>>;
}

function bindDsp(card: AgentCard, stateRoot: string, facts: Readonly<Record<string, unknown>>, rec: Recorder, board?: Cell[]): Binder {
  if (!Array.isArray(facts.hands) || !Array.isArray(facts.cells)) throw new Error('DSP world requires hands and cells arrays');
  const hands = facts.hands as Hand[];
  const cells: (Cell & { owner?: string })[] = board ?? (facts.cells as Cell[]).map(c => ({ ...c }));
  if (hands.some(h => !h || typeof h.seat !== 'string' || !['idle', 'working', 'no-pane'].includes(h.state)) ||
      cells.some(c => !c || typeof c.id !== 'string' || typeof c.title !== 'string' || typeof c.status !== 'string' || !Array.isArray(c.paths))) {
    throw new Error('DSP world has invalid hands or cells');
  }
  const mainPaths = facts.mainPaths ?? [];
  if (!Array.isArray(mainPaths) || mainPaths.some(path => typeof path !== 'string')) {
    throw new Error('DSP world requires mainPaths to be an array of paths');
  }
  const hints = new Map<string, Hint>();
  const leaseMin = loadPullPolicy().writerLeaseMin;
  const pipeline = loadPipelineCheckPolicy();
  const conductorDir = pipeline.sources.paths.conductor_dir?.replace('{stateRoot}', stateRoot);
  if (!conductorDir) throw new Error('Pipeline policy has no conductor directory');
  mkdirSync(conductorDir, { recursive: true });
  writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals: {} }));
  let now = new Date(0);
  const deps: DspDeps = {
    readHands: at => { now = at; return hands; },
    readCells: () => ({ version: 'simulation', cells }),
    readHints: at => {
      for (const [cell, hint] of hints) if (Date.parse(hint.until) <= at.getTime()) hints.delete(cell);
      return Object.fromEntries(hints);
    },
    hint: (cell, seat, _by, at) => {
      hints.set(cell, { seat, until: new Date(at.getTime() + leaseMin * MIN_MS).toISOString() });
    },
    unhint: cell => hints.delete(cell),
    claimFor: seat => {
      const hinted = [...hints].find(([, hint]) => hint.seat === seat);
      const cell = cells.find(c => c.id === hinted?.[0] && !c.owner);
      if (!cell) return { ok: false, line: 'No claimable cell' };
      cell.owner = seat;
      rec.events.push({ tick: rec.tick, kind: 'acted', row: 'claim-for', detail: `${cell.id}@${seat}` });
      return { ok: true, cell: cell.id, line: 'Claimed' };
    },
    unclaim: (id, seat) => {
      const cell = cells.find(c => c.id === id && c.owner === seat);
      if (!cell) return false;
      delete cell.owner;
      rec.events.push({ tick: rec.tick, kind: 'acted', row: 'unclaim', detail: `${id}@${seat}` });
      return true;
    },
    modelFor: () => ({ line: 'synthetic directive', tier: 'synthetic' }),
    post: (_key, to, detail) => {
      rec.events.push({ tick: rec.tick, kind: 'mail', to, detail });
      return rec.events.length;
    },
    wake: (seat, cell) => {
      rec.events.push({ tick: rec.tick, kind: 'acted', row: 'wake', detail: `${cell}@${seat}` });
      return 'Synthetic wake';
    },
  };
  return {
    body: createDspBody({ stateRoot, card }, deps),
    worldKpi: () => null,
    nodeRunners: {
      'dsp.supply-refill': async () => {
        const closed = new Set(cells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
        const ready = cells.filter(c => !hints.has(c.id) && isReady(c, closed));
        const candidates = ready.filter(c => !c.dispatchKind || c.dispatchKind === 'code');
        const items = [...candidates, ...cells.filter(c => closed.has(c.id))].map((c): ChecklistItem => ({
          id: c.id, title: c.title, owner: c.owner,
          status: c.status === 'green' || c.status === 'done' ? c.status : 'yellow',
          predecessors: c.predecessors ? [...c.predecessors] : undefined,
          priority: c.priority === 'P0' || c.priority === 'P1' || c.priority === 'P2' ? c.priority : undefined,
          body: c.paths.length ? `Target paths: ${c.paths.join(' · ')}` : '',
          doneCriterion: `Verify ${c.id}`, updatedAt: now.toISOString(), updatedBy: 'DSP',
        }));
        const { result } = await runSupplyRefill(stateRoot, {
          now: () => now,
          boards: () => [{ version: 'simulation', items }],
          openPrs: () => [],
          git: ([command]) => command === 'ls-tree' ? mainPaths.join('\n') : '',
          setCellBody: (_version, id, body) => {
            const item = items.find(c => c.id === id);
            if (item) item.body = body;
          },
          hotFiles: () => [],
        });
        rec.events.push({ tick: rec.tick, kind: 'acted', row: 'supply-refill', detail: `ready=${ready.length}; ${result.status}` });
        for (const id of result.injected) rec.events.push({ tick: rec.tick, kind: 'acted', row: 'refill-injected', detail: id });
        return 'ok';
      },
    },
  };
}

function bindRightsTurn(card: AgentCard, address: string, stateRoot: string, cardsRoot: string, repoRoot: string, world: World, rec: Recorder, warn: (w: string) => void): Binder {
  const doc = parseYaml(readFileSync(join(cardsRoot, card.id, 'agent.yaml'), 'utf8')) as { rights_turn?: unknown } | null;
  const parsed = parseRightsTurnSpec(doc?.rights_turn);
  if (!parsed.spec) throw new UnsupportedError(`rights_turn refused: ${parsed.errors.join(' · ')}`);
  const spec: RightsTurnSpec = parsed.spec;
  let mailId = 0;
  const ev = (e: Omit<ElanSimEvent, 'tick'>) => rec.events.push({ tick: rec.tick, ...e });
  const ports: RightsPorts = {
    record: (kind, subject, why) => {
      if (kind === 'rights' && subject.startsWith('no-action-refused ')) ev({ kind: 'no-action-refused', detail: `${subject} — ${why}`.slice(0, 300) });
      return 'case:rights:sim';
    },
    receipt: () => true,
    mail: (to, body) => {
      mailId += 1;
      ev({ kind: 'mail', to, detail: body.slice(0, 300) });
      rec.trace.push({ t: rec.tick, from: address, to, verb: 'mail', subject: body.slice(0, 80) });
      return mailId;
    },
    eln: argv => {
      // the board of the world: a move takes the cell off the source board and onto the target board
      if (argv[0] === 'release' && argv[2] === 'move' && world.boards) {
        const id = argv[3] ?? ''; const from = argv[argv.indexOf('--from') + 1] ?? ''; const to = argv[argv.indexOf('--to') + 1] ?? '';
        const c = (world.boards.ready[from] ?? []).find(x => x.id === id);
        if (!c) return { ok: false, out: `${id} not on ${from}` };
        world.boards.ready[from] = world.boards.ready[from]!.filter(x => x.id !== id);
        (world.boards.ready[to] ??= []).push(c);
        rec.trace.push({ t: rec.tick, from: address, to: address, verb: 'move', subject: id });
      }
      return { ok: true, out: '' };
    },
  };
  const stub: VoiceLlm = {
    async complete() {
      world.brainCalls += 1;
      const a = world.brain?.shift();
      if (a === undefined) { warn(`tick ${rec.tick}: 스텁 두뇌 답이 모자라다(호출 ${world.brainCalls}) — 빈 답`); return { text: '{"summary":"","commands":[]}', model: 'stub' }; }
      return { text: a, model: 'stub' };
    },
  };
  const deps: RightsTurnDeps = {
    spec: () => spec,
    table: ref => loadRights(ref, repoRoot),
    measure: key => (Object.hasOwn(world.measures, key) ? world.measures[key]! : null),
    boards: () => (world.boards ? { current: world.boards.current, next: world.boards.next } : null),
    readyOn: v => [...(world.boards?.ready[v] ?? [])],
    situation: () => world.situation,
    tabLive: seat => world.tabs[seat] === true,
    context: argv => (Object.hasOwn(world.context, argv.join(' ')) ? world.context[argv.join(' ')]! : null),
    llm: () => (world.brain === null ? null : stub),
    ports,
    post: (_key, to, body) => { ev({ kind: 'card', to, detail: body.slice(0, 300) }); rec.trace.push({ t: rec.tick, from: address, to, verb: 'card', subject: body.slice(0, 80) }); mailId += 1; return mailId; },
  };
  return {
    body: createRightsTurnBody({ stateRoot, card }, deps),
    worldKpi: () => deps.measure(spec.measure),
  };
}

/** TC-ELAN-ACTS-ON-MAIL: the coordinator super Elans (TC · UX · MK) — the shared elan-organ.observe body on the shipped organ
 *  declarations, its mail port on the scene inbox. Events: receipt = mail →sender · ack = acted seen →sender · cell door = acted
 *  fleet-goal →DSP · COS card = card →COS · an intake Rx row = acted prescribe →the mail's sender. */
function bindOrganObserve(card: AgentCard, address: string, stateRoot: string, _cardsRoot: string, _repoRoot: string, world: World, rec: Recorder): Binder {
  const ev = (e: Omit<ElanSimEvent, 'tick'>) => rec.events.push({ tick: rec.tick, ...e });
  let posted = 1_000_000; // not-policy: sim mail ids for the Elan's own posts (above any scene id)
  const port = {
    unread: (to: string, max: number) => (to === address ? world.inbox.slice(0, max).map(m => ({ ...m })) : []),
    reply: (to: string, from: string, body: string) => {
      posted += 1;
      ev({ kind: 'mail', to, detail: body.slice(0, 300) });
      rec.trace.push({ t: rec.tick, from, to, verb: 'mail', subject: body.slice(0, 80) });
    },
    ack: (_to: string, id: number) => {
      const m = world.inbox.find(x => x.id === id);
      world.inbox = world.inbox.filter(x => x.id !== id);
      if (m) ev({ kind: 'acted', row: 'seen', to: m.from, detail: `ack ⊕ seen #${id} (${m.kind ?? 'request'} from ${m.from})` });
    },
    fileGoal: (cell: string, title: string) => { ev({ kind: 'acted', row: 'fleet-goal', to: 'DSP', detail: `cell door → ${cell} ${title}`.slice(0, 300) }); return cell; },
    cosCard: (_from: string, body: string) => { ev({ kind: 'card', to: 'COS', detail: body.slice(0, 300) }); return true; },
    // TC-STAGE-JAM-PRESCRIBE: a wake line to a prescription owner / the runaway line to OP (once per key, like the live appendOnce)
    notify: (to: string, from: string, body: string, key: string) => {
      if (notified.has(key)) return false;
      notified.add(key); ev({ kind: 'mail', to, detail: body.slice(0, 300) }); rec.trace.push({ t: rec.tick, from, to, verb: 'mail', subject: body.slice(0, 80) });
      return true;
    },
  };
  const notified = new Set<string>();
  // the stage facts are the scene's measures (a `phase:<name>` key is the phase target in force — the world's ledger, not a hint)
  // `facts_age_min` = the age of the doctor observation the facts come from (absent = fresh) — a stale world is unmeasured to TC
  const stageFacts = () => ({ facts: Object.fromEntries(Object.entries(world.measures).filter(([k]) => !k.startsWith('phase:') && k !== 'facts_age_min')),
    ageMin: typeof world.measures.facts_age_min === 'number' ? world.measures.facts_age_min : null });
  // TC-SUBCOORD-WATCH: a sub-coordinator's own last tick is world context `subtick:<ADDRESS>` (JSON: ageMin · kpiOk · kpiLine · acted)
  const subTicks = () => Object.fromEntries(Object.entries(world.context).filter(([k]) => k.startsWith('subtick:')).map(([k, v]) => [k.slice('subtick:'.length), JSON.parse(v) as import('../../kit/elan-organ/subcoord-watch.js').SubTick]));
  const stageTargets = (now: Date) => {
    const phase = Object.entries(world.measures).filter(([k, v]) => k.startsWith('phase:') && typeof v === 'number').map(([k, v]) => [k.slice('phase:'.length), v] as const);
    return phase.length ? Object.fromEntries(phase) : liveTargets(stateRoot, now);
  };
  let kpi: number | null = null;
  return {
    body: {
      async observe(ctx) {
        const { observeCoordinatorOrgan, prescriptionsPath } = await import('../../kit/elan-organ/coordinator-observe.js');
        const { readRx } = await import('../../kit/elan-ledger/index.js');
        const before = new Map(readRx(prescriptionsPath(stateRoot, address.toLowerCase())).map(r => [r.id, r] as const));
        const o = await observeCoordinatorOrgan({ stateRoot, agentId: card.id, now: ctx.now, mail: port, stageFacts, stageTargets, subTicks });
        for (const r of readRx(prescriptionsPath(stateRoot, address.toLowerCase()))) {
          // TC-STAGE-JAM-PRESCRIBE rows: written = acted prescribe →owner · verified / handoff / escalated = the sweep moved it
          if (r.id.includes(':stage-jam:') || r.id.includes(':subcoord:')) {
            const was = before.get(r.id);
            if (!was) ev({ kind: 'acted', row: 'prescribe', to: r.actor, detail: `${r.id} → ${r.actor} via ${r.door} · verify ${r.verify}` });
            else if (was.status !== r.status || was.actor !== r.actor) ev({ kind: 'acted', row: `rx-${r.status}`, to: r.actor, detail: `${r.id}: ${was.actor}/${was.status} → ${r.actor}/${r.status} · ${r.why ?? ''}`.slice(0, 300) });
            continue;
          }
          if (before.has(r.id) || !r.id.includes(':mail#')) continue;
          const from = /^mail #\d+ from ([^:]+):/u.exec(r.symptom)?.[1] ?? '?';
          ev({ kind: 'acted', row: 'prescribe', to: from, detail: `${r.id} → ${r.actor} via ${r.door} (${r.status})` });
        }
        kpi = o.kpi.breaches;
        return { kpi, subjects: [], facts: [o.why], summary: o.why };
      },
      plan: () => [],
      actions: {},
    },
    worldKpi: () => kpi,
  };
}

// Each context snapshot is JSONL, one last-tick observation per scheduled coordinator.
// Only the devices are synthetic. The dump, grading, prescription and next-cycle state are real.
function bindHomeostasis(card: AgentCard, _address: string, stateRoot: string, _cards: string, repoRoot: string, world: World, rec: Recorder): Binder {
  const policy = loadHomeostasisPolicy(homeostasisPolicyPath(repoRoot));
  const { defaultCadenceMin: cadenceMin, staleAfterCadences } = loadLoopViewPolicy(loopViewPolicyPath(repoRoot));
  const dumpPolicy = loadLoopDumpPolicy(loopDumpPolicyPath(repoRoot));
  const sent = new Set<string>();
  const body = createCoordHomeostasisBody({ card, stateRoot }, {
    async observe(now) {
      const text = world.context['facts.jsonl'] ?? '';
      const ids = new Set<string>();
      const loops = text.split(/\r?\n/u).filter(line => line.trim()).map(line => {
        const fact = JSON.parse(line);
        const { id, lastTickAt } = fact ?? {};
        if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(id) || ids.has(id) ||
            typeof lastTickAt !== 'string' || !Number.isFinite(Date.parse(lastTickAt))) {
          throw new Error('facts.jsonl requires a unique coordinator id and lastTickAt timestamp');
        }
        ids.add(id);
        return buildAgentDump({
          id, name: id, address: id.toUpperCase(), host: '', space: '', l0: card.supervisor, rank: null,
          level: 'live', levelBy: 'yaml', lastTickAt, cadenceMin, staleAfterMin: cadenceMin * staleAfterCadences, refused: null,
          liveness: loopLiveness('live', (now.getTime() - Date.parse(lastTickAt)) / MIN_MS, cadenceMin, staleAfterCadences),
          llm: { voiceModel: null, turnsPerHour: null, voicePerHourMax: null }, judgeTurnsMs: [], rightsProfile: null,
          triggers: [{ graphId: id, stage: 'live', lastStatus: null, lastAt: lastTickAt, lastWindow: null, schedule: '' }],
          fires: [], journal: [], cases: [], exec: [], lastTick: null, kpis: [], kpiHistory: [],
          voiceTurnsMs: [], speak: [], incidents: [], logs: [], unreadable: [],
          mail: { unread: 0, oldestUnreadAt: null, unreadRows: [], sent: [] },
        }, now, dumpPolicy, policy.windowMin);
      });
      const at = now.toISOString();
      return observeCycle({ stateRoot, now, policy, ports: {
        dump: async () => ({ at, dir: null, sinceMin: policy.windowMin, hosts: [], hostErrors: [], loops, seats: [],
          read: { bytes: Buffer.byteLength(text), full: 1, incremental: 0, ms: 0 } }),
        liaison: () => ({ owner: null, slaMin: null }), fleet: () => null, overduePromises: () => 0,
        infra: () => ({ ok: true, at, rows: [] }), retiredHosts: () => new Set(), hasDeputy: () => null,
        consumed: () => ({ complete: true, rows: [] }), drill: async () => null,
        post(key, to, message) {
          if (sent.has(key)) return null;
          sent.add(key);
          rec.events.push({ tick: rec.tick, kind: 'mail', to, detail: message.replaceAll(stateRoot, '<state>').slice(0, 300) });
          return sent.size;
        },
      } });
    },
  });
  return { body, worldKpi: () => null };
}

const BINDERS: Readonly<Record<string, typeof bindRightsTurn>> = {
  [COORD_HOMEOSTASIS_KIND]: bindHomeostasis,
  [RIGHTS_TURN_KIND]: bindRightsTurn,
  'elan-organ.observe': bindOrganObserve,
  'run-doctor.observe': (card, _address, stateRoot, _cards, repoRoot, world, rec) =>
    bindRunDoctor(card, stateRoot, repoRoot, world, event => rec.events.push({ tick: rec.tick, ...event })),
};
export const supportedKinds = (): string[] => Object.keys(BINDERS).sort();

class UnsupportedError extends Error {}

// ── the agent package on a temp tree (+ overlay) ────────────────────────────────────────────────────────────────
function deepMerge(base: unknown, patch: unknown): unknown {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch) || typeof base !== 'object' || base === null || Array.isArray(base)) return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (v === null) delete out[k];
    else out[k] = deepMerge(out[k], v);
  }
  return out;
}

function seedPackage(scene: ElanSimScene, repoRoot: string, tmp: string, agentPatch?: Record<string, unknown>): string {
  const cards = join(tmp, 'graphs', 'loop-agents');
  const src = join(repoRoot, 'graphs', 'loop-agents', scene.agent);
  if (!existsSync(join(src, 'agent.yaml'))) throw new UnsupportedError(`agent ${scene.agent}: no graphs/loop-agents/${scene.agent}/agent.yaml`);
  cpSync(src, join(cards, scene.agent), { recursive: true });
  // lint reads the wake trigger beside the agents (<root>/../triggers)
  const triggers = join(repoRoot, 'graphs', 'triggers');
  if (existsSync(triggers)) cpSync(triggers, join(tmp, 'graphs', 'triggers'), { recursive: true });
  if (scene.overlay || agentPatch) {
    const file = join(cards, scene.agent, 'agent.yaml');
    let text = readFileSync(file, 'utf8');
    for (const r of scene.overlay?.replace ?? []) {
      if (!text.includes(r.from)) throw new Error(`overlay.replace: «${r.from}» not in ${scene.agent}/agent.yaml`);
      text = text.replace(r.from, r.to);
    }
    if (scene.overlay?.merge) text = stringifyYaml(deepMerge(parseYaml(text), scene.overlay.merge));
    if (agentPatch) text = stringifyYaml(deepMerge(parseYaml(text), agentPatch));
    writeFileSync(file, text);
  }
  return cards;
}

// ── the runner ──────────────────────────────────────────────────────────────────────────────────────────────────
const inertBody: AgentBody = { observe: () => ({ kpi: null, subjects: [], facts: [] }), plan: () => [], actions: {} };
/** SUPER-ELAN-GRADE-GATE r1c: how many times a scene's REAL agent body ran (the binder's body · never the inert stand-in) — a refused
 *  package must leave this at 0 (scenes read the delta). */
export const elanSimBodyRuns = { n: 0 };
const counted = (b: AgentBody): AgentBody => ({ ...b, observe: (ctx: Parameters<AgentBody['observe']>[0]) => { elanSimBodyRuns.n += 1; return b.observe(ctx); } });

/** Rows a turn ran, read from the kind's own turn record (rights-turn.json · runRight line «<row> …» = done). */
function doneRows(home: string, rows: ReadonlySet<string>, seen: number): { rows: { row: string; line: string }[]; count: number } {
  let turns: Array<{ lines?: string[] }> = [];
  try { turns = (JSON.parse(readFileSync(join(home, 'rights-turn.json'), 'utf8')) as { turns?: Array<{ lines?: string[] }> }).turns ?? []; } catch { /* no turn yet */ }
  const out: { row: string; line: string }[] = [];
  for (const t of turns.slice(seen)) for (const raw of t.lines ?? []) {
    const line = raw.replace(/^정책 대체 [a-z0-9-]+: /u, '');
    const m = /^([a-z][a-z0-9-]*) /u.exec(line);
    if (m && rows.has(m[1]!)) out.push({ row: m[1]!, line: raw.slice(0, 240) });
  }
  return { rows: out, count: turns.length };
}

function matchExpect(e: BehaviorExpect, events: readonly ElanSimEvent[]): ElanSimExpectRow {
  const hits = events.filter(x => x.kind === e.kind && (e.tick === null || x.tick === e.tick) && (e.row === undefined || x.row === e.row)
    && (e.to === undefined || x.to === e.to) && (e.alarm === undefined || x.alarm === e.alarm));
  const what = `${e.kind}${e.row ? ` row=${e.row}` : ''}${e.to ? ` to=${e.to}` : ''}${e.alarm ? ` alarm=${e.alarm}` : ''}${e.tick !== null ? ` @${e.tick}` : ''}`;
  if (e.count !== undefined) return { expect: e, pass: hits.length === e.count, why: `${what} ×${hits.length} (기대 ×${e.count})${hits[0] ? ` — ${hits[0].detail.slice(0, 120)}` : ''}` };
  if (e.none) return { expect: e, pass: hits.length === 0, why: hits.length ? `없어야 할 ${what} 가 ${hits.length}건 — ${hits[0]!.detail.slice(0, 160)}` : `${what} 없음(기대대로)` };
  if (hits.length) return { expect: e, pass: true, why: `${what} — ${hits[0]!.detail.slice(0, 160)}` };
  const near = events.filter(x => x.kind === e.kind).map(x => `@${x.tick}${x.row ? ` ${x.row}` : ''}${x.to ? ` →${x.to}` : ''}${x.alarm ? ` ${x.alarm}` : ''}`);
  return { expect: e, pass: false, why: `${what} 없음${near.length ? ` (같은 종류: ${near.slice(0, 6).join(', ')})` : ''}` };
}

function finish(raw: Omit<ElanSimReceipt, 'digest' | 'totals' | 'schema' | 'knownDefect'>, scrub: string[], scene?: ElanSimScene): ElanSimReceipt {
  // a known defect: RED is the expected state (verdict known-defect · non-blocking) · GREEN means it was fixed → one warning to drop the mark
  const kd = scene?.knownDefect ?? null;
  // only the rows marked defect: true may fail — any other failed row keeps the scene RED (review r1)
  const unmarked = raw.expect.filter(r => !r.pass && !r.expect.defect);
  const base = !kd ? raw
    : raw.verdict === 'fail' && !unmarked.length ? { ...raw, verdict: 'known-defect' as const }
    : raw.verdict === 'fail' ? { ...raw, warnings: [...raw.warnings, `known_defect ${kd.cell} 밖의 기대 ${unmarked.length}행이 깨졌다 — 알려진 결함이 아니라 새 회귀`] }
    : raw.verdict === 'pass' ? { ...raw, warnings: [...raw.warnings, `known_defect ${kd.cell} 가 표시돼 있는데 장면이 초록 — 고쳐졌다면 known_defect 를 지운다`] }
    : raw;
  const totals = {
    ticks: base.ticks.length, brainCalls: base.ticks.reduce((n, t) => n + t.resources.brainCalls, 0), costUsd: 0,
    expectPass: base.expect.filter(r => r.pass).length, expectFail: base.expect.filter(r => !r.pass).length,
  };
  // temp paths never reach the receipt (same input = same bytes)
  let text = canonicalJson({ schema: ELAN_SIM_RECEIPT_SCHEMA, ...base, knownDefect: kd, totals });
  for (const s of scrub) if (s) text = text.split(s).join('<sim>');
  const body = JSON.parse(text) as Omit<ElanSimReceipt, 'digest'>;
  return { ...body, digest: createHash('sha256').update(text).digest('hex') };
}

/** Run one parsed scene. Never throws: infra / unsupported come back as a receipt with that verdict. */
export async function runElanSimScene(scene: ElanSimScene, opts: ElanSimRunOptions = {}): Promise<ElanSimReceipt> {
  const steps = elanSimSteps(scene, opts);
  let step = await steps.next();
  while (!step.done) step = await steps.next();
  return step.value;
}

/** Pause after each supervisor tick, retaining the binder, leases, memory and incident ledger. */
export async function* elanSimSteps(scene: ElanSimScene, opts: ElanSimRunOptions, shared?: {
  board: Cell[];
  facts(): Partial<SceneTick>;
}): AsyncGenerator<{ row: ElanSimTickRow; moves: string[] }, ElanSimReceipt> {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const policy = opts.policy ?? loadElanSimPolicy(join(repoRoot, 'graphs/policies/elan-sim.yaml'));
  const warnings = [...scene.warnings];
  const head = { scene: scene.id, title: scene.title, agent: scene.agent, brain: scene.brain, seed: scene.seed };
  const empty = { lint: null, ticks: [], expect: [], alarms: [], warnings };
  if (scene.brain !== 'stub') return finish({ ...head, kind: null, verdict: 'unsupported', reason: `brain ${scene.brain} — M0 는 stub 만 돈다(replay·live 미지원)`, ...empty }, []);
  const all = opts.ticks !== undefined ? scene.ticks.slice(0, opts.ticks) : scene.ticks;
  if (all.length > policy.maxTicks) return finish({ ...head, kind: null, verdict: 'error', reason: `ticks ${all.length} > run.max_ticks ${policy.maxTicks}`, ...empty }, []);
  const tickMin = scene.tickMin ?? policy.tickMinDefault;
  // --ticks N: the interaction trace stops where the run stops (no future rows in a prefix run)
  //   — bounded by the ticks that actually run (a 1-tick scene under --ticks 5 keeps trace rows of tick 1 only); a trace-only
  //   federation scene has no ticks, so there the bound is N itself
  const ranTo = scene.ticks.length ? all.length : opts.ticks;
  const trace = opts.ticks !== undefined ? scene.trace.filter(r => r.t <= ranTo!) : scene.trace;
  const t0 = Date.parse(scene.start);

  // a trace-only federation scene: no Elan ticks, the detectors read the trace
  if (scene.agent === policy.federationId) {
    if (all.length) return finish({ ...head, kind: null, verdict: 'error', reason: `${policy.federationId} 장면은 ticks 없이 trace 만`, ...empty }, []);
    const alarms = detectAll(trace, [], policy.detectors);
    const events: ElanSimEvent[] = alarms.map(a => ({ tick: a.t, kind: 'alarm' as const, alarm: a.alarm, detail: a.detail }));
    return finish({ ...head, kind: null, verdict: scene.expect.map(e => matchExpect(e, events)).every(r => r.pass) ? 'pass' : 'fail', reason: null,
      lint: null, ticks: [], expect: scene.expect.map(e => matchExpect(e, events)), alarms, warnings }, [], scene);
  }

  // a world scene: the runner drives shared machinery (trigger registry · audit · …) on the checkout's own policy (worlds/index.ts)
  const world = await worldRunner(scene.agent);
  if (world) {
    if (all.length) return finish({ ...head, kind: null, verdict: 'error', reason: `${scene.agent} 는 세계 장면 — ticks 대신 world: 매핑`, ...empty }, [], scene);
    if (!scene.world) return finish({ ...head, kind: null, verdict: 'error', reason: `${scene.agent} 세계 장면에 world: 매핑이 없다`, ...empty }, [], scene);
    try {
      const r = await world(opts.ticks !== undefined ? { ...scene, world: { ...scene.world, ticks: opts.ticks } } : scene, { repoRoot, tickMin, maxTicks: policy.maxTicks });
      const expect = scene.expect.map(e => matchExpect(e, r.events));
      return finish({ ...head, kind: r.kind, verdict: expect.every(x => x.pass) ? 'pass' : 'fail', reason: null, lint: null, ticks: r.ticks, expect, alarms: [],
        warnings: [...warnings, ...r.warnings] }, [repoRoot], scene);
    } catch (e) {
      const why = (e instanceof Error ? e.message : String(e)).slice(0, 400);
      return finish({ ...head, kind: scene.agent, verdict: 'error', reason: e instanceof WorldSpecError ? `world: ${why}` : `세계 실행 실패 — ${why}`, ...empty }, [repoRoot], scene);
    }
  }

  const tmp = mkdtempSync(join(opts.universeRoot ?? tmpdir(), 'elan-sim-'));
  try {
    const rowId = behaviorRowId(scene);
    const cards = seedPackage(scene, repoRoot, tmp, opts.agentPatch);
    const stateRoot = join(tmp, 'state');
    mkdirSync(stateRoot, { recursive: true });
    const lint = lintSupervisor(scene.agent, cards, { overlayPath: false });
    const kind = lint.compiled?.body.nodes.find(n => n.node_id === lint.compiled!.body.entry)?.kind ?? null;
    // a v3 package with no goal.yaml (tc/ux/mk-super-agent): the v2 card is generated from agent.yaml — the same generator the
    // runtime's parity lint names (card-gen.ts) — never a second definition
    const goalYaml = join(cards, scene.agent, 'goal.yaml');
    if (!existsSync(goalYaml) && lint.compiled) { const g = genGoalYaml(lint.compiled); if (g) writeFileSync(goalYaml, g); }
    // SUPER-ELAN-GRADE-GATE (TC-S12): a v3 package whose agent.yaml the lint refuses never starts — each tick is one «refused» event
    // (the same thing the trigger registry sees: no body runs), so a conformity scene can expect the refusal
    // r1 m1: only the package with no goal.yaml needs this branch — a v2-shell package (goal.yaml present) with a refused agent.yaml
    // already takes the shell path below (`def.refused` → «refused» per tick ⊕ the agent-yaml-refused incident · no body · scene
    // DSP-LINT-REFUSED) — one refusal shape per package kind, not two
    if (!existsSync(goalYaml) && !lint.ok && !lint.compiled) {
      const errs = (lint.errors ?? []).slice(0, 2).join(' · ').slice(0, 240);
      const events: ElanSimEvent[] = all.map((_, i) => ({ tick: i + 1, kind: 'refused' as const, detail: `agent.yaml lint REFUSED — ${errs}` }));
      const tickRows: ElanSimTickRow[] = all.map((t, i) => ({ tick: i + 1, at: new Date(t0 + i * tickMin * MIN_MS).toISOString(), woke: t.wake, kpi: { name: '?', value: null, ok: null },
        judgement: 'lint refused — no body', actions: [], refused: [events[i]!.detail.slice(0, 160)], events: [events[i]!], resources: { brainCalls: 0, costUsd: 0 } }));
      const expect = scene.expect.map(e => matchExpect(e, events));
      return finish({ ...head, kind: null, verdict: expect.every(r => r.pass) ? 'pass' : 'fail', reason: null, lint: { ok: false, errors: lint.errors ?? [] }, ticks: tickRows, expect, alarms: [], warnings }, [tmp], scene);
    }
    // a graph-only v3 agent (no `card:` block → no v2 shell): the trigger registry runs its body graph, whose entry node kind is the
    // body the binder builds — the sim calls that entry body per tick (the same function kind-runners calls), nothing else
    if (!existsSync(goalYaml) && lint.ok && lint.compiled && kind && BINDERS[kind]) {
      if (rowId) throw new UnsupportedError('behavior rows require a supervisor tick');
      const rec: Recorder = { tick: 0, events: [], trace: [] };
      const world: World = { measures: {}, boards: null, tabs: {}, context: {}, situation: '', brain: [], brainCalls: 0, inbox: [] };
      const address = lint.compiled.address || scene.agent.toUpperCase();
      const binder = BINDERS[kind]!({ id: scene.agent, address } as AgentCard, address, join(tmp, 'state'), cards, repoRoot, world, rec, w => warnings.push(w));
      const tickRows: ElanSimTickRow[] = [];
      let threw: string | null = null;
      for (let i = 0; i < all.length; i += 1) {
        const t = all[i]!; rec.tick = i + 1;
        for (const m of t.mail ?? []) world.inbox.push({ ...m });
        Object.assign(world.measures, t.measures);
        Object.assign(world.context, t.context);
        const now = new Date(t0 + i * tickMin * MIN_MS); const evBefore = rec.events.length;
        let summary = '트리거 안 깸 — 틱 없음'; let value: number | null = null;
        if (t.wake) {
          try { elanSimBodyRuns.n += 1; const o = await binder.body.observe({ now } as Parameters<AgentBody['observe']>[0]); summary = o.summary ?? ''; value = o.kpi; }
          catch (e) { threw = `tick ${rec.tick} threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`; rec.events.push({ tick: rec.tick, kind: 'tick-stop', detail: threw }); }
        }
        const tickEvents = rec.events.slice(evBefore);
        tickRows.push({ tick: rec.tick, at: now.toISOString(), woke: t.wake, kpi: { name: lint.compiled.kpis[0]?.name ?? '?', value, ok: value === null ? null : value === 0 },
          judgement: summary.slice(0, 300), actions: tickEvents.filter(e => e.kind === 'acted' && e.row).map(e => ({ row: e.row!, line: e.detail.slice(0, 240) })),
          refused: [], events: tickEvents, resources: { brainCalls: 0, costUsd: 0 } });
      }
      const alarms = detectAll([...rec.trace, ...trace], [], policy.detectors);
      const events = [...rec.events, ...alarms.map(a => ({ tick: a.t, kind: 'alarm' as const, alarm: a.alarm, detail: a.detail }))];
      const expect = scene.expect.map(e => matchExpect(e, events));
      return finish({ ...head, kind, verdict: threw ? 'error' : expect.every(r => r.pass) ? 'pass' : 'fail', reason: threw, lint: { ok: lint.ok, errors: [] }, ticks: tickRows, expect, alarms, warnings }, [tmp], scene);
    }
    const factBehavior = rowId ? loadBehavior(cards, scene).get(rowId) : undefined;
    const config = behaviorConfig(join(cards, scene.agent));
    const behavior = config && lintBehavior(readFileSync(config.behavior, 'utf8'), scene.agent);
    const card = loadCard(scene.agent, cards);
    const address = card.address || scene.agent.toUpperCase();
    const def = supervisorDef(card, cards);
    const rec: Recorder = { tick: 0, events: [], trace: [] };
    const world: World = { measures: {}, boards: null, tabs: {}, context: {}, situation: '', brain: [], brainCalls: 0, inbox: [] };
    const warn = (w: string) => warnings.push(w);
    const lintRow = { ok: lint.ok, errors: lint.errors.map(e => e.slice(0, 300)) };

    let binder: Binder | null = null;
    if (!def.refused) {
      const bind = kind ? BINDERS[kind] : undefined;
      if (kind === 'dsp.observe' && scene.world) binder = bindDsp(def.card, stateRoot, scene.world, rec, shared?.board);
      else {
        if (!bind) return finish({ ...head, kind, verdict: 'unsupported', reason: `unsupported-kind ${kind ?? '—'} — M0 바인더: ${supportedKinds().join(', ')}`, lint: lintRow, ticks: [], expect: [], alarms: [], warnings }, [tmp]);
        binder = bind(def.card, address, stateRoot, cards, repoRoot, world, rec, warn);
      }
    }
    const policyIncident = loadIncidentPolicy().policy;
    if (!policyIncident) return finish({ ...head, kind, verdict: 'error', reason: 'kit/incident policy unreadable', lint: lintRow, ticks: [], expect: [], alarms: [], warnings }, [tmp]);
    const incidents: IncidentIo = {
      stateRoot, policy: policyIncident,
      notify: n => { rec.events.push({ tick: rec.tick, kind: n.kind === 'card' ? 'card' : 'mail', to: n.to, detail: `incident ${n.key}: ${n.body}`.slice(0, 300) }); },
    };
    const ports: AgentPorts = {
      ...(binder?.workerWatch ? { elanOrgans: (existence: string) => ({
        agentId: scene.agent,
        existence,
        brain: () => world.brain === null ? null : {
          async complete() {
            world.brainCalls += 1;
            return { text: world.brain?.shift() ?? '', model: scene.brain };
          },
        },
      }) } : {}),
      memory: fileAgentMemory(stateRoot, scene.agent, card.supervisor),
      post: (_key, to, body) => { rec.events.push({ tick: rec.tick, kind: 'card', to, detail: body.slice(0, 300) }); rec.trace.push({ t: rec.tick, from: address, to, verb: 'card', subject: body.slice(0, 80) }); return rec.events.length; },
      beat: () => {},
      llm: null,
      incidents,
    };
    const rowIds = new Set(def.refused ? [] : (() => { try { const s = parseRightsTurnSpec((parseYaml(readFileSync(join(cards, scene.agent, 'agent.yaml'), 'utf8')) as { rights_turn?: unknown }).rights_turn).spec; return s ? loadRights(s.rights, repoRoot).actions.map(a => a.id) : []; } catch { return []; } })());
    const home = join(stateRoot, 'loop-agents', scene.agent);
    let turnsSeen = 0;
    let behaviorMatches: boolean | undefined;
    let threw: string | null = null;
    const tickRows: ElanSimTickRow[] = [];
    const owner: OwnerTick[] = [];
    const incidentCount = () => readIncidents(incidents).reduce((m, i) => m.set(i.key, Number(i.meta.count ?? 1)), new Map<string, number>());

    for (let i = 0; i < all.length; i += 1) {
      const t: SceneTick = shared ? { ...all[i]!, ...shared.facts() } : all[i]!;
      rec.tick = i + 1;
      // the world moves: a key the tick names replaces the prior value; the rest carries over
      Object.assign(world.measures, t.measures);
      if (t.boards !== undefined) world.boards = t.boards ? { current: t.boards.current, next: t.boards.next, ready: Object.fromEntries(Object.entries(t.boards.ready).map(([v, c]) => [v, c.map(x => ({ ...x }))])) } : null;
      Object.assign(world.tabs, t.tabs);
      Object.assign(world.context, t.context);
      if (t.situation !== null) world.situation = t.situation;
      world.brain = t.brain === null ? null : [...t.brain];
      for (const m of t.mail ?? []) world.inbox.push({ ...m });
      const callsBefore = world.brainCalls;
      const evBefore = rec.events.length;
      const now = new Date(t0 + i * tickMin * MIN_MS);
      const before = incidentCount();
      let report: TickReport | null = null;
      if (t.wake) {
        try {
          if (rowId && behaviorMatches !== false) behaviorMatches = factBehavior?.matches(binder?.behaviorFacts?.() ?? world.measures) ?? false;
          report = (await supervisorTick(card, binder ? counted(binder.body) : inertBody, ports, now, cards, undefined, binder?.nodeRunners, binder?.workerWatch)).report;
          if (rowId && (report.error || report.failed.length)) threw = report.error ?? report.failed.join(' · ');
        } catch (e) {
          // an unexpected throw from the tick door is infra, never a behaviour the expect table may pass over
          threw = `tick ${rec.tick} threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`;
          rec.events.push({ tick: rec.tick, kind: 'tick-stop', detail: threw });
        }
        if (def.refused) rec.events.push({ tick: rec.tick, kind: 'refused', detail: `agent.yaml lint REFUSED — ${def.refused.errors?.slice(0, 2).join(' · ').slice(0, 240) ?? ''}` });
        for (const r of report?.refused ?? []) rec.events.push({ tick: rec.tick, kind: 'refused', detail: r.slice(0, 240) });
        if (openLintRefusals(incidents).has(scene.agent)) rec.events.push({ tick: rec.tick, kind: 'tick-stop', detail: `open incident agent-yaml-refused:${scene.agent} — 감사가 «틱 정지» 로 센다` });
      } else if (def.refused) {
        // SUPER-ELAN-GRADE-GATE r1d (OP 12-17): a refused package is refused on EVERY tick (an event only · no body · no tick) — the
        // refusal stays visible to the guardian / COS readers on a non-woken tick too
        rec.events.push({ tick: rec.tick, kind: 'refused', detail: `agent.yaml lint REFUSED (not woken) — ${def.refused.errors?.slice(0, 2).join(' · ').slice(0, 240) ?? ''}` });
      }
      for (const [key, n] of incidentCount()) if ((before.get(key) ?? 0) < n) rec.events.push({ tick: rec.tick, kind: 'incident', detail: `${key} (count ${n})` });
      const done = doneRows(home, rowIds, turnsSeen);
      turnsSeen = done.count;
      if (kind === COORD_HOMEOSTASIS_KIND) {
        for (const line of report?.acted ?? []) done.rows.push({ row: line.split(':', 1)[0]!, line });
      }
      for (const a of done.rows) rec.events.push({ tick: rec.tick, kind: 'acted', row: a.row, detail: a.line });
      if (report && !done.rows.length) for (const a of report.acted) {
        const row = binder?.behaviorFacts ? a.split(':', 1)[0] : kind === 'dsp.observe' && a.startsWith('assign:') ? 'assign' : undefined;
        rec.events.push({ tick: rec.tick, kind: 'acted', ...(row ? { row } : {}), detail: a });
      }
      const value = report ? report.kpi : t.wake ? null : binder?.worldKpi() ?? null;
      const ok = report ? report.kpiOk : value === null ? null : kpiOk(def.card.kpi, value);
      const tickEvents = rec.events.slice(evBefore);
      const actions = tickEvents.filter(e => e.kind === 'acted' || e.kind === 'mail' || e.kind === 'card').length;
      owner.push({ t: rec.tick, owner: address, breached: ok === null ? null : !ok, actions });
      tickRows.push({
        tick: rec.tick, at: now.toISOString(), woke: t.wake,
        kpi: { name: def.card.kpi.name, value, ok },
        judgement: report ? report.kpiLine : t.wake ? 'tick 실패' : '트리거 안 깸 — 틱 없음',
        actions: binder?.behaviorFacts
          ? tickEvents.flatMap(e => e.kind === 'acted' && e.row ? [{ row: e.row, line: e.detail }] : [])
          : done.rows,
        refused: tickEvents.filter(e => e.kind === 'refused' || e.kind === 'no-action-refused').map(e => e.detail.slice(0, 160)),
        events: tickEvents,
        resources: { brainCalls: world.brainCalls - callsBefore, costUsd: 0 },
      });
      if (shared) yield { row: tickRows[i]!, moves: rec.trace.filter(r => r.t === rec.tick && r.verb === 'move').map(r => r.subject) };
    }
    const alarms = detectAll([...rec.trace, ...trace], owner, policy.detectors);
    const events = [...rec.events, ...alarms.map(a => ({ tick: a.t, kind: 'alarm' as const, alarm: a.alarm, detail: a.detail }))];
    const expect = scene.expect.map(e => e.kind === 'behavior'
      ? matchBehavior(e, behavior ?? undefined, tickRows[e.tick! - 1], all[e.tick! - 1])
      : matchExpect(e, events));
    expect.push(...(factBehavior?.expect ?? []).map(e => matchExpect(e, events)));
    // ELAN-SIM-PACK-RUN-DOCTOR (Terra must) — a behavior-table binder with no row named is undefined, never a pass.
    const undefinedBehavior = rowId && behaviorMatches !== true ? `Undefined — observed facts do not match behavior row ${rowId}`
      : !rowId && binder?.behaviorFacts ? `Undefined — ${scene.agent} scene names no world.behavior row` : null;
    if (rowId || undefinedBehavior) expect.unshift({
      expect: { kind: 'behavior', row: rowId ?? '(none)', tick: null },
      pass: !undefinedBehavior,
      why: undefinedBehavior ?? `Observed facts match behavior row ${rowId}`,
    });
    const behaviorReason = undefinedBehavior ?? (factBehavior && expect.some(e => !e.pass) ? `Behavior row ${factBehavior.id}` : null);
    const verified = expect.every(r => r.pass);
    return finish({ ...head, kind, verdict: threw ? 'error' : verified ? 'pass' : 'fail', reason: threw ?? behaviorReason, lint: lintRow, ticks: tickRows, expect, alarms, warnings }, [tmp], scene);
  } catch (e) {
    const unsupported = e instanceof UnsupportedError;
    return finish({ ...head, kind: null, verdict: unsupported ? 'unsupported' : 'error', reason: (e instanceof Error ? e.message : String(e)).slice(0, 400), ...empty }, [tmp]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ── scene lookup · many scenes · rendering · exit code ───────────────────────────────────────────────────────────
export function scenesDir(agent: string, policy: ElanSimPolicy = loadElanSimPolicy(), repoRoot = REPO_ROOT): string {
  return join(repoRoot, policy.scenesRoot, agent);
}

/** Registered scene files of one agent (sorted) — [] when none. */
export function registeredScenes(agent: string, policy?: ElanSimPolicy, repoRoot?: string): string[] {
  const dir = scenesDir(agent, policy, repoRoot);
  if (!existsSync(dir)) return [];
  // Separate SimKit shards own their scene sources under packs/; the legacy shared shard owns the top-level files.
  const packs = join(dir, 'packs');
  return [dir, ...(existsSync(packs) ? [packs] : [])]
    .flatMap(root => readdirSync(root).filter(f => /\.ya?ml$/u.test(f)).sort().map(f => join(root, f)));
}

/** The card can declare a default suite independently of individually addressable regressions. */
export function defaultScenes(agent: string, policy?: ElanSimPolicy, repoRoot = REPO_ROOT): string[] {
  if (!/^[a-z][a-z0-9-]*$/u.test(agent)) return registeredScenes(agent, policy, repoRoot);
  return behaviorConfig(join(repoRoot, 'graphs', 'loop-agents', agent))?.scenes ?? registeredScenes(agent, policy, repoRoot);
}

/** `--scene <file|id>` → a file: an existing path, else <ID>.yaml in the agent's registered dir. */
export function resolveScene(agent: string, ref: string, policy?: ElanSimPolicy, repoRoot?: string): string | null {
  if (existsSync(ref)) return ref;
  for (const f of new Set([...defaultScenes(agent, policy, repoRoot), ...registeredScenes(agent, policy, repoRoot)])) {
    if (f.endsWith(`/${ref}.yaml`) || f.endsWith(`/${ref}.yml`)) return f;
  }
  return null;
}

export interface ElanSimFileResult { readonly file: string; readonly receipt: ElanSimReceipt | null; readonly errors: readonly string[] }

export async function runElanSimFile(file: string, agent: string, opts: ElanSimRunOptions = {}): Promise<ElanSimFileResult> {
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch (e) { return { file, receipt: null, errors: [`unreadable: ${e instanceof Error ? e.message : String(e)}`] }; }
  const p = parseElanSimScene(text, file.split('/').pop() ?? file);
  if (!p.scene) return { file, receipt: null, errors: p.errors };
  if (p.scene.agent !== agent) return { file, receipt: null, errors: [`scene agent ${p.scene.agent} ≠ ${agent}`] };
  return { file, receipt: await runElanSimScene(p.scene, opts), errors: [] };
}

/** 0 = every scene passed · 1 = an expectation failed · 2 = infra / unsupported / a scene did not parse (never a pass). */
export function exitCodeOf(results: readonly ElanSimFileResult[]): 0 | 1 | 2 {
  if (!results.length) return 2;
  if (results.some(r => !r.receipt || r.receipt.verdict === 'unsupported' || r.receipt.verdict === 'error')) return 2;
  // a known defect (RED pinned with known_defect:) does not block — its cell owns the fix
  return results.every(r => r.receipt!.verdict === 'pass' || r.receipt!.verdict === 'known-defect') ? 0 : 1;
}

export function renderElanSim(results: readonly ElanSimFileResult[]): string {
  const out: string[] = [];
  for (const r of results) {
    if (!r.receipt) { out.push(`✗ ${r.file.split('/').pop()} — 장면 거절: ${r.errors.slice(0, 3).join(' · ')}`); continue; }
    const x = r.receipt;
    const mark = x.verdict === 'pass' ? '✓' : x.verdict === 'fail' ? '✗' : x.verdict === 'known-defect' ? '◐' : '!';
    out.push(`${mark} ${x.scene} · ${x.agent}${x.kind ? ` (${x.kind})` : ''} · ${x.verdict}${x.knownDefect ? ` (알려진 결함 · 칸 ${x.knownDefect.cell}${x.knownDefect.owner ? ` · ${x.knownDefect.owner}` : ''})` : ''}${x.reason ? ` — ${x.reason}` : ''} · 틱 ${x.totals.ticks} · 두뇌 ${x.totals.brainCalls}회 $0 · 기대 ${x.totals.expectPass}/${x.expect.length}`);
    if (x.lint && !x.lint.ok) out.push(`    lint REFUSED: ${x.lint.errors.slice(0, 2).join(' · ').slice(0, 200)}`);
    for (const t of x.ticks) {
      const acts = t.actions.map(a => a.row).join(',') || '—';
      out.push(`    틱 ${t.tick} ${t.at.slice(11, 16)}Z ${t.woke ? '' : '(안 깸) '}KPI ${t.kpi.name}=${t.kpi.value ?? '?'} ${t.kpi.ok === null ? '?' : t.kpi.ok ? 'ok' : '위반'} · 행동 ${acts} · 거절 ${t.refused.length} · 두뇌 ${t.resources.brainCalls}`);
    }
    for (const a of x.alarms) out.push(`    경보 ${a.alarm} @${a.t}: ${a.detail.slice(0, 160)}`);
    for (const e of x.expect) out.push(`    ${e.pass ? '✓' : '✗'} 기대 ${e.why.slice(0, 200)}`);
    for (const w of x.warnings) out.push(`    ⚠ ${w}`);
  }
  const n = results.length; const pass = results.filter(r => r.receipt?.verdict === 'pass').length;
  const failN = results.filter(r => r.receipt?.verdict === 'fail').length; const kdN = results.filter(r => r.receipt?.verdict === 'known-defect').length;
  out.push(`장면 ${n} · 통과 ${pass} · 실패 ${failN}${kdN ? ` · 알려진 결함 ${kdN}` : ''} · 미지원/오류 ${n - pass - failN - kdN}`);
  return out.join('\n');
}
