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
import { COORD_HOMEOSTASIS_KIND } from '../../loop-agent/v3/coord-homeostasis-kind.js';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseAssumptions, pickSet } from '../simkit/assumptions.js';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { canonicalJson } from '../sim-world/recorder.js';
import { loadCard, kpiOk, type AgentCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import type { AgentBody, AgentPorts, TickReport } from '../../loop-agent/runtime.js';
import { lintSupervisor, supervisorDef, supervisorTick } from '../../loop-agent/v3/supervisor.js';
import { coordinatorKpi, tickKpiLine, withFlowVerdict } from '../../loop-agent/v3/tick-kpi.js';
import { openLintRefusals } from '../../loop-agent/v3/agent-lint-gate.js';
import { genGoalYaml } from '../../loop-agent/v3/card-gen.js';
import { parseRightsTurnSpec, RIGHTS_TURN_ACTION, RIGHTS_TURN_KIND } from '../../loop-agent/v3/rights-turn-kind.js';
import { loadRights } from '../../kit/agent-rights/index.js';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../kit/incident/index.js';
import { detectAll, type Alarm, type OwnerTick } from './detectors.js';
import { loadElanSimPolicy, REPO_ROOT, type ElanSimPolicy } from './policy.js';
import { parseElanSimScene, sceneFolder, type ElanSimScene, type SceneTick } from './scene.js';
import { behaviorConfig, lintBehavior, matchBehavior } from './behavior.js';
import { bindJudgeButler, JUDGE_BUTLER_KIND } from './judge-butler-binder.js';
import { bindRunDoctor } from './run-doctor-binder.js';
import { behaviorRowId, loadBehavior, type BehaviorExpect } from './run-doctor-behavior.js';
import { worldRunner, WorldSpecError } from './worlds/index.js';
import { bindTrainManager } from './bind-train-manager.js';
import { runVoiceMail } from './voice-mail.js';
import type { Cell } from '../../loop-agent/bodies/hand-steward.js';
import { bindDsp } from './bind-dsp.js';
import { bindRightsTurn } from './bind-rights-turn.js';
import { bindOrganObserve } from './bind-organ-observe.js';
import { bindHomeostasis } from './bind-homeostasis.js';
import { runAgentBody } from '../../loop-agent/v3/kind-runners.js';
import { bindGateDeskScale, GATE_DESK_SCALE } from './gate-desk-scale.js';
import { bindGuardian } from './bind-guardian.js';
import { bindBottleneckDoctor, BOTTLENECK_DIAGNOSE } from './bind-bottleneck-doctor.js';
import { MIN_MS, UnsupportedError, type Binder, type ElanSimEvent, type Recorder, type World } from './binder.js';

export type { ElanSimEvent } from './binder.js';
export const ELAN_SIM_RECEIPT_SCHEMA = 'elan-sim-receipt@1';

export interface ElanSimTickRow {
  readonly tick: number; readonly at: string; readonly woke: boolean;
  readonly kpi: { readonly name: string; readonly value: number | null; readonly ok: boolean | null };
  readonly kpiOk?: boolean | null;
  readonly primaryKpi?: { readonly name: string; readonly value: number | null; readonly ok: boolean | null; readonly line: string };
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


const BINDERS: Readonly<Record<string, typeof bindRightsTurn>> = {
  [COORD_HOMEOSTASIS_KIND]: bindHomeostasis,
  [RIGHTS_TURN_KIND]: bindRightsTurn,
  'elan-organ.observe': bindOrganObserve,
  'run-doctor.observe': (card, _address, stateRoot, _cards, repoRoot, world, rec) =>
    bindRunDoctor(card, stateRoot, repoRoot, world, event => rec.events.push({ tick: rec.tick, ...event })),
};
export const supportedKinds = (): string[] => [...Object.keys(BINDERS), JUDGE_BUTLER_KIND, GATE_DESK_SCALE, 'guardian.pulse', BOTTLENECK_DIAGNOSE].sort();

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
  const agentFile = join(src, 'agent.yaml');
  const retiredFile = join(src, 'RETIRED.yaml');
  if (!existsSync(agentFile) && !existsSync(retiredFile)) throw new UnsupportedError(`agent ${scene.agent}: no graphs/loop-agents/${scene.agent}/agent.yaml`);
  cpSync(src, join(cards, scene.agent), { recursive: true });
  // A retired definition is replayable in the private sim copy, never reactivated in the shipped registry.
  if (!existsSync(agentFile)) cpSync(retiredFile, join(cards, scene.agent, 'agent.yaml'));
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
    && (e.from === undefined || x.from === e.from) && (e.to === undefined || x.to === e.to) && (e.alarm === undefined || x.alarm === e.alarm));
  const what = `${e.kind}${e.row ? ` row=${e.row}` : ''}${e.from ? ` from=${e.from}` : ''}${e.to ? ` to=${e.to}` : ''}${e.alarm ? ` alarm=${e.alarm}` : ''}${e.tick !== null ? ` @${e.tick}` : ''}`;
  if (e.count !== undefined) return { expect: e, pass: hits.length === e.count, why: `${what} ×${hits.length} (기대 ×${e.count})${hits[0] ? ` — ${hits[0].detail.slice(0, 120)}` : ''}` };
  if (e.none) return { expect: e, pass: hits.length === 0, why: hits.length ? `없어야 할 ${what} 가 ${hits.length}건 — ${hits[0]!.detail.slice(0, 160)}` : `${what} 없음(기대대로)` };
  if (hits.length) return { expect: e, pass: true, why: `${what} — ${hits[0]!.detail.slice(0, 160)}` };
  const near = events.filter(x => x.kind === e.kind).map(x => `@${x.tick}${x.row ? ` ${x.row}` : ''}${x.from ? ` ${x.from}` : ''}${x.to ? ` →${x.to}` : ''}${x.alarm ? ` ${x.alarm}` : ''}`);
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
  // A world runner is selected by an explicit `world:` mapping. Tick-only scenes for
  // an agent that also owns a world runner still use that agent's real body/binder.
  // This keeps synthesized door scenes on the M0 tick door while world scenes retain
  // their strict missing-mapping refusal below.
  const world = scene.world !== null || all.length === 0 ? await worldRunner(scene.agent) : null;
  if (world) {
    if (all.length) return finish({ ...head, kind: null, verdict: 'error', reason: `${scene.agent} 는 세계 장면 — ticks 대신 world: 매핑`, ...empty }, [], scene);
    if (!scene.world) return finish({ ...head, kind: null, verdict: 'error', reason: `${scene.agent} 세계 장면에 world: 매핑이 없다`, ...empty }, [], scene);
    try {
      const r = await world(opts.ticks !== undefined ? { ...scene, world: { ...scene.world, ticks: opts.ticks } } : scene, { repoRoot, tickMin, maxTicks: policy.maxTicks, universeRoot: opts.universeRoot });
      // Organ behavior expectations must resolve through the declared table, not be mistaken for ordinary events.
      // Worlds without observable behavior facts remain unresolved rather than claiming a pass.
      const organDir = scene.agent.startsWith('organ:') ? join(repoRoot, 'graphs', 'loop-agents', '_organs', scene.agent.slice(6)) : null;
      const config = organDir && scene.expect.some(e => e.kind === 'behavior') ? behaviorConfig(organDir) : null;
      const behavior = config ? lintBehavior(readFileSync(config.behavior, 'utf8'), scene.agent) : undefined;
      const expect = scene.expect.map(e => e.kind === 'behavior' && organDir
        ? matchBehavior(e, behavior, e.tick === null ? undefined : r.ticks[e.tick - 1], undefined, e.tick === null ? undefined : r.behaviorFacts?.[e.tick - 1])
        : matchExpect(e, r.events));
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
    const entryKind = lint.compiled?.body.nodes.find(n => n.node_id === lint.compiled!.body.entry)?.kind ?? null;
    const kind = entryKind && (BINDERS[entryKind] || entryKind === GATE_DESK_SCALE || entryKind === JUDGE_BUTLER_KIND || entryKind === 'guardian.pulse' || entryKind === BOTTLENECK_DIAGNOSE)
      ? entryKind
      : entryKind === 'board.read'
        ? lint.compiled?.body.nodes.find(n => BINDERS[n.kind])?.kind ?? entryKind
        : entryKind;
    if (kind === JUDGE_BUTLER_KIND && lint.ok && lint.compiled) {
      const compiled = lint.compiled;
      const binder = bindJudgeButler(compiled, cards, stateRoot);
      const events: ElanSimEvent[] = [];
      const ticks: ElanSimTickRow[] = [];
      const unknown: string[] = [];
      for (const [i, t] of all.entries()) {
        const now = new Date(t0 + i * tickMin * MIN_MS);
        const r = t.wake ? await binder.tick(t, now) : null;
        const tickEvents = (r?.events ?? []).map(e => ({ ...e, tick: i + 1 }));
        events.push(...tickEvents);
        unknown.push(...(r?.unknown ?? []));
        ticks.push({
          tick: i + 1, at: now.toISOString(), woke: t.wake,
          kpi: { name: compiled.kpis[0]?.name ?? '?', value: r?.value ?? null, ok: null },
          judgement: r?.summary ?? '트리거 안 깸 — 틱 없음',
          actions: tickEvents.filter(e => e.kind === 'acted' || e.kind === 'mail').map(e => ({ row: e.row!, line: e.detail })),
          refused: tickEvents.filter(e => e.kind === 'refused').map(e => e.detail),
          events: tickEvents, resources: { brainCalls: r?.brainCalls ?? 0, costUsd: 0 },
        });
      }
      const expect = scene.expect.map(e => e.row && !binder.ids.has(e.row)
        ? { expect: e, pass: false, why: `미정 — behavior.yaml 행 없음: ${e.row}` }
        : matchExpect(e, events));
      return finish({ ...head, kind, verdict: !unknown.length && expect.every(e => e.pass) ? 'pass' : 'fail',
        reason: unknown.length ? `미정 — ${unknown.join(' · ')}` : null,
        lint: { ok: true, errors: [] }, ticks, expect, alarms: [], warnings }, [tmp], scene);
    }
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
    const config = behaviorConfig(join(cards, scene.agent));
    const behavior = config && lintBehavior(readFileSync(config.behavior, 'utf8'), scene.agent);
    // ELAN-SIM-PACK-GATE-DESK: a graph-only agent whose entry kind is a shipped KindRunner (gate-desk.scale) runs its real body graph
    // through runAgentBody with the binder's runners — the planner and the guardian budget decision are the live ones.
    if (!existsSync(goalYaml) && lint.ok && lint.compiled && kind && (BINDERS[kind] || kind === GATE_DESK_SCALE || kind === 'guardian.pulse' || kind === BOTTLENECK_DIAGNOSE)) {
      if (rowId) throw new UnsupportedError('behavior rows require a supervisor tick');
      const compiled = lint.compiled;
      const rec: Recorder = { tick: 0, events: [], trace: [] };
      const world: World = { measures: {}, boards: null, tabs: {}, context: {}, situation: '', brain: [], brainCalls: 0, inbox: [] };
      const address = lint.compiled.address || scene.agent.toUpperCase();
      const stateRoot = join(tmp, 'state');
      const graphBinder = kind === GATE_DESK_SCALE
        ? bindGateDeskScale(repoRoot, address, scene.world, event => { rec.events.push({ ...event, tick: rec.tick }); }) : null;
      const guardian = kind === 'guardian.pulse' ? bindGuardian(stateRoot, join(cards, scene.agent), world, event => { rec.events.push({ ...event, tick: rec.tick }); }) : null;
      const doctor = kind === BOTTLENECK_DIAGNOSE ? bindBottleneckDoctor(repoRoot, stateRoot, world, event => { rec.events.push({ ...event, tick: rec.tick }); }) : null;
      const binder = graphBinder || guardian || doctor ? null : BINDERS[kind]!({ id: scene.agent, address } as AgentCard, address, stateRoot, cards, repoRoot, world, rec, w => warnings.push(w));
      const tickRows: ElanSimTickRow[] = [];
      let threw: string | null = null;
      for (let i = 0; i < all.length; i += 1) {
        const t = all[i]!; rec.tick = i + 1;
        for (const m of t.mail ?? []) world.inbox.push({ ...m });
        Object.assign(world.measures, t.measures);
        Object.assign(world.context, t.context);
        const now = new Date(t0 + i * tickMin * MIN_MS); const evBefore = rec.events.length; const brainBefore = world.brainCalls;
        let summary = '트리거 안 깸 — 틱 없음'; let value: number | null = null;
        if (t.wake) {
          try {
            elanSimBodyRuns.n += 1;
            if (graphBinder) {
              const result = await runAgentBody({ agentId: scene.agent, stateRoot, nowMs: now.getTime(), body: compiled.body, runners: graphBinder.runners });
              if (result.failed) throw result.failed;
              const scale = result.runs.find(node => node.kind === kind);
              if (!scale) throw new Error(`body did not run ${kind}`);
              summary = scale.text ?? '';
              value = graphBinder.worldKpi();
            } else if (guardian) {
              const report = await guardian(now, t.detections);
              summary = `guardian pulse: ${report.kpi.length} KPI rows`;
              // The guardian's aggregate facet is not the first declared KPI.
              value = null;
            } else if (doctor) {
              const report = doctor(now);
              summary = `bottleneck doctor: ${report.outcome} ${report.cause ?? 'unknown'}`;
              value = report.kpi.bottleneck_detect_to_prescription_min;
            } else {
              const o = await binder!.body.observe({ now } as Parameters<AgentBody['observe']>[0]); summary = o.summary ?? ''; value = o.kpi;
            }
          } catch (e) { threw = `tick ${rec.tick} threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`; rec.events.push({ tick: rec.tick, kind: 'tick-stop', detail: threw }); }
        }
        const tickEvents = rec.events.slice(evBefore);
        const kpi = compiled.kpis[0];
        tickRows.push({ tick: rec.tick, at: now.toISOString(), woke: t.wake, kpi: { name: kpi?.name ?? '?', value,
          ok: value === null ? null : graphBinder && kpi ? (kpi.dir === 'at_most' ? value <= kpi.target : value >= kpi.target) : value === 0 },
          judgement: summary.slice(0, 300), actions: tickEvents.filter(e => e.kind === 'acted' && e.row).map(e => ({ row: e.row!, line: e.detail.slice(0, 240) })),
          refused: tickEvents.filter(e => e.kind === 'refused').map(e => e.detail), events: tickEvents, resources: { brainCalls: world.brainCalls - brainBefore, costUsd: 0 } });
      }
      const alarms = detectAll([...rec.trace, ...trace], [], policy.detectors);
      const events = [...rec.events, ...alarms.map(a => ({ tick: a.t, kind: 'alarm' as const, alarm: a.alarm, detail: a.detail }))];
      const expect = scene.expect.map(e => e.kind === 'behavior'
        ? matchBehavior(e, behavior ?? undefined, tickRows[e.tick! - 1], all[e.tick! - 1])
        : matchExpect(e, events));
      return finish({ ...head, kind, verdict: threw ? 'error' : expect.every(r => r.pass) ? 'pass' : 'fail', reason: threw, lint: { ok: lint.ok, errors: [] }, ticks: tickRows, expect, alarms, warnings }, [tmp], scene);
    }
    const factBehavior = rowId ? loadBehavior(cards, scene).get(rowId) : undefined;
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
      if (kind === 'train-manager.observe' && scene.world) binder = bindTrainManager(def.card, stateRoot, scene.world, rec);
      else if (kind === 'dsp.observe' && scene.world) binder = bindDsp(def.card, stateRoot, scene.world, rec, shared?.board);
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
    let tickFlow: ReturnType<typeof coordinatorKpi> | undefined;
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
      flowKpi: () => tickFlow,
    };
    const rowIds = new Set(def.refused ? [] : (() => { try { const s = parseRightsTurnSpec((parseYaml(readFileSync(join(cards, scene.agent, 'agent.yaml'), 'utf8')) as { rights_turn?: unknown }).rights_turn).spec; return s ? loadRights(s.rights, repoRoot).actions.map(a => a.id) : []; } catch { return []; } })());
    const home = join(stateRoot, 'loop-agents', scene.agent);
    let turnsSeen = 0;
    let behaviorMatches: boolean | undefined;
    let threw: string | null = null;
    const tickRows: ElanSimTickRow[] = [];
    const expectationFacts: Array<Readonly<Record<string, number | null>> | undefined> = [];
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
      const primaries = lint.compiled?.kpis.filter(k => k.tier === 'primary') ?? [];
      tickFlow = (() => {
        if (!primaries.length) return undefined;
        const bound = binder?.primaryKpi?.(now);
        if (bound) {
          const pk = primaries.find(k => k.name === bound.name) ?? primaries[0]!;
          return { name: pk.name, value: bound.value, line: tickKpiLine(pk, bound.value), target: pk.target, ok: bound.value === null ? null : kpiOk(pk, bound.value) };
        }
        return coordinatorKpi(scene.agent, address, stateRoot, now, cards);
      })();
      let report: TickReport | null = null;
      if (t.wake) {
        try {
          expectationFacts[i] = binder?.expectationFacts?.();
          if (rowId && behaviorMatches !== false) behaviorMatches = factBehavior?.matches(binder?.behaviorFacts?.() ?? world.measures) ?? false;
          report = (await supervisorTick(card, binder ? counted(binder.body) : inertBody, ports, now, cards, undefined, binder?.nodeRunners, binder?.workerWatch)).report;
          if (kind === 'train-manager.observe' && binder && world.inbox.length) await runVoiceMail(card, binder.body, ports, world, rec, now);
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
        if (kind === RIGHTS_TURN_KIND && a.startsWith(`${RIGHTS_TURN_ACTION}:`)) continue;
        const row = binder?.behaviorFacts ? a.split(':', 1)[0] : kind === 'dsp.observe' && a.startsWith('assign:') ? 'assign' : undefined;
        rec.events.push({ tick: rec.tick, kind: 'acted', ...(row ? { row } : {}), detail: a });
      }
      const value = report ? report.kpi : t.wake ? null : binder?.worldKpi() ?? null;
      const ok = report ? report.kpiOk : value === null ? null : kpiOk(def.card.kpi, value);
      const verdictReport = report && tickFlow ? withFlowVerdict(report, tickFlow) : null;
      const effectiveOk = verdictReport ? verdictReport.kpiOk : tickFlow ? (tickFlow.ok !== null ? tickFlow.ok : ok === false ? false : null) : ok;
      const tickEvents = rec.events.slice(evBefore);
      const actions = tickEvents.filter(e => e.kind === 'acted' || e.kind === 'mail' || e.kind === 'card').length;
      owner.push({ t: rec.tick, owner: address, breached: effectiveOk === null ? null : !effectiveOk, actions });
      tickRows.push({
        tick: rec.tick, at: now.toISOString(), woke: t.wake,
        kpi: { name: def.card.kpi.name, value, ok },
        kpiOk: effectiveOk,
        ...(tickFlow ? { primaryKpi: { name: tickFlow.name ?? primaries[0]!.name, value: tickFlow.value ?? null, ok: tickFlow.ok, line: tickFlow.line } } : {}),
        judgement: verdictReport ? verdictReport.kpiLine : report ? report.kpiLine : t.wake ? 'tick 실패' : '트리거 안 깸 — 틱 없음',
        actions: binder?.behaviorFacts || kind === 'dsp.observe'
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
      ? matchBehavior(e, behavior ?? undefined, tickRows[e.tick! - 1], all[e.tick! - 1], expectationFacts[e.tick! - 1])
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
  return join(repoRoot, policy.scenesRoot, sceneFolder(agent));
}

/** Registered scene files of one agent (sorted) — [] when none. */
export function registeredScenes(agent: string, policy?: ElanSimPolicy, repoRoot = REPO_ROOT): string[] {
  const dir = scenesDir(agent, policy, repoRoot);
  // ELAN-SIM-PACK-JUDGE-BUTLER: an agent with no scenes dir under the sim root keeps its scenes beside its card (graphs/loop-agents/<agent>/sim).
  const source = existsSync(dir) ? dir : join(repoRoot, 'graphs', 'loop-agents', agent, 'sim');
  if (!existsSync(source)) return [];
  // Separate SimKit shards own their scene sources under packs/; the legacy shared shard owns the top-level files.
  const packs = join(source, 'packs');
  return [source, ...(existsSync(packs) ? [packs] : [])]
    .flatMap(root => readdirSync(root).filter(f => /\.ya?ml$/u.test(f)).sort().map(f => join(root, f)));
}

/** The card can declare a default suite independently of individually addressable regressions. */
export function defaultScenes(agent: string, policy?: ElanSimPolicy, repoRoot = REPO_ROOT): string[] {
  const organ = /^organ:([a-z][a-z0-9-]*)$/u.exec(agent);
  if (!organ && !/^[a-z][a-z0-9-]*$/u.test(agent)) return registeredScenes(agent, policy, repoRoot);
  const dir = organ ? join(repoRoot, 'graphs', 'loop-agents', '_organs', organ[1]!) : join(repoRoot, 'graphs', 'loop-agents', agent);
  return behaviorConfig(dir)?.scenes ?? registeredScenes(agent, policy, repoRoot);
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
  let sceneText = text;
  try {
    const doc = parseYaml(text) as Record<string, unknown>;
    if (typeof doc.assumptions === 'string') {
      const match = /^([^#]+)#([^#]+)$/u.exec(doc.assumptions);
      if (!match) throw new Error('assumptions reference must be <file>#<set>');
      const assumptions = parseAssumptions(readFileSync(resolve(dirname(file), match[1]!), 'utf8'));
      if (!assumptions.sets.some(set => set.name === match[2])) throw new Error(`assumption set not found: ${match[2]}`);
      const set = pickSet(assumptions, match[2]!);
      const { name: _name, ...sceneSet } = set;
      if (sceneSet.clock === 'now') throw new Error('assumptions clock now is not deterministic');
      doc.assumptions = sceneSet;
      sceneText = stringifyYaml(doc);
    }
  } catch (e) { return { file, receipt: null, errors: [`assumptions: ${e instanceof Error ? e.message : String(e)}`] }; }
  const p = parseElanSimScene(sceneText, file.split('/').pop() ?? file);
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
      const kpiText = t.primaryKpi
        ? `${t.primaryKpi.name}=${t.primaryKpi.value ?? '?'} ${t.primaryKpi.ok === null ? '?' : t.primaryKpi.ok ? 'ok' : '위반'} (control ${t.kpi.name}=${t.kpi.value ?? '?'} ${t.kpi.ok === null ? '?' : t.kpi.ok ? 'ok' : '위반'})`
        : `${t.kpi.name}=${t.kpi.value ?? '?'} ${t.kpi.ok === null ? '?' : t.kpi.ok ? 'ok' : '위반'}`;
      out.push(`    틱 ${t.tick} ${t.at.slice(11, 16)}Z ${t.woke ? '' : '(안 깸) '}KPI ${kpiText} · 행동 ${acts} · 거절 ${t.refused.length} · 두뇌 ${t.resources.brainCalls}`);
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
