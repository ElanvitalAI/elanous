// LOOP-AGENT v3 — run a v2-shell supervisor from its agent.yaml (YAML-SUPERVISORS-DEF · 대표 11-27 12:0x).
// The agent.yaml is the definition: its policies override every number of the v2 card and are in force for the tick
// (`pv()` in the body), its body graph is the order of the tick steps, its supervisor is an org duty. No agent.yaml → the
// v2 card as before. A refused agent.yaml posts one deduped L0 card; DSP refusals and unsupported subgraph calls also stop the tick.
import { randomUUID } from 'node:crypto';
import { tickTimeoutMs } from '../../kit/tick-clock/index.js';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { goalYamlParity } from './card-gen.js';
import type { AgentCard } from '../card.js';
import { cardsRoot, kpiLine } from '../card.js';
import { levelOf, tickAgent, type AgentBody, type AgentPorts, type ShellSmart, type TickGraph, type TickReport, type TickStep, type V2TickHookOption } from '../runtime.js';
import { lintAgentDir, refusalReport, supervisorSeat, type AgentMemoryConfig, type AgentSoul, type CompiledAgent, type LintResult } from './agent-yaml.js';
import { smartConfig } from './smart.js';
import { nodeKind } from './node-kinds.js';
import { createWorkerWatchBody, liveWorkerWatchDeps, type WorkerWatchDeps } from './worker-watch-kind.js';

/** `opts.parity` (lint CLI · rail · OP world card): also refuse a goal.yaml that is not what agent.yaml generates. The tick
 *  path leaves it off — agent.yaml is the truth; a stale fallback card must not stop the agent (it is a lint failure). */
export function lintSupervisor(id: string, root = cardsRoot(), opts: { parity?: boolean; overlayPath?: string | false } = {}): LintResult & { present: boolean } {
  // AGENT-POLICY-OVERLAY: the installed tree reads this instance's live overlay; another tree (a sim copy) only the one it names
  const overlayPath = opts.overlayPath !== undefined ? opts.overlayPath : root === cardsRoot() ? undefined : false;
  const r = lintAgentDir(join(root, id), { triggersDir: join(root, '..', 'triggers'), ...(overlayPath !== undefined ? { overlayPath } : {}) });
  if (!opts.parity || !r.ok || !r.compiled?.card) return r;
  // YAML-SUPERVISORS-RUNTIME: goal.yaml is generated from the SHIPPED agent.yaml — a hand edit (drift) is a second definition
  // (the live overlay never touches goal.yaml: parity is judged on the shipped file)
  const shipped = r.overlay ? lintAgentDir(join(root, id), { triggersDir: join(root, '..', 'triggers'), overlayPath: false }).compiled : r.compiled;
  const gp = join(root, id, 'goal.yaml');
  const parity = shipped ? goalYamlParity(shipped, existsSync(gp) ? readFileSync(gp, 'utf8') : null) : [];
  return parity.length ? { ...r, ok: false, errors: [...r.errors, ...parity], compiled: null } : r;
}

/** agent.yaml body → the tick graph (node kinds with a v2-shell step · `gate` = terminal/join). */
export function graphOf(c: CompiledAgent): TickGraph {
  // Do not turn a subgraph into a successful no-op gate if a caller bypasses lint.
  // Remove only when the tick executor actually delegates to the graph runner.
  if (c.body.nodes.some(n => n.kind === 'subgraph')) {
    throw new Error('subgraph calls are not supported by the supervisor tick executor');
  }
  return {
    entry: c.body.entry, terminal: c.body.terminal,
    nodes: c.body.nodes.map(n => ({ node_id: n.node_id, step: (nodeKind(n.kind)?.step ?? 'gate') as TickStep | 'gate', kind: n.kind, ...(n.max_visits !== undefined ? { max_visits: n.max_visits } : {}) })),
    edges: c.body.edges.map(e => ({ from: e.from, map: e.map })),
  };
}

const num = (p: Readonly<Record<string, number>>, k: string, d: number): number => (typeof p[k] === 'number' && Number.isFinite(p[k]) ? p[k]! : d);

/** The v2 card with the agent.yaml numbers and L0 (duty → seat now). */
export function cardFromCompiled(card: AgentCard, c: CompiledAgent, orgPath?: string): AgentCard {
  const p = c.policies;
  const kpi = c.kpis.find(k => k.name === (c.card?.controlKpi ?? card.kpi.name)) ?? c.kpis[0];
  return {
    ...card,
    supervisor: supervisorSeat(c.supervisor, card.supervisor, orgPath ? { path: orgPath } : {}, c.address),
    goal: c.goal || card.goal,
    kpi: kpi ? { name: kpi.name, target: kpi.target, dir: kpi.dir, unit: kpi.unit || card.kpi.unit } : card.kpi,
    rights: { ...card.rights, maxPerTick: num(p, 'max_per_tick', card.rights.maxPerTick), cooldownMin: num(p, 'cooldown_min', card.rights.cooldownMin) },
    escalateAfterMin: num(p, 'escalate_after_min', card.escalateAfterMin),
    heartbeatEveryMin: num(p, 'heartbeat_every_min', card.heartbeatEveryMin),
    voice: { ...card.voice, perHourMax: c.voice.perHourMax, model: c.voice.model ?? card.voice.model ?? null },
    startLevel: c.levels.start === 'shadow' || c.levels.start === 'L1' ? c.levels.start : 'live',
    policies: c.policies,
    ...(c.authority ? { authority: c.authority } : {}),
  };
}

export interface SupervisorDef {
  readonly workers?: import('./worker-watch-kind.js').WorkersTarget;
  readonly card: AgentCard; readonly graph?: TickGraph; readonly policies?: Readonly<Record<string, number>>; readonly refused?: { key: string; to: string; body: string; errors?: readonly string[] }; readonly unsafeFallback?: boolean;
  /** LOOP-AGENT-V3-SMART-2: the hook nodes the shell runs (null = the agent.yaml declares none) · the soul block voice loads. */
  readonly smart?: ShellSmart | null; readonly soul?: AgentSoul;
  /** LOOP-AGENT-MEMORY v3.4: 5-layer memory contract declared under agent.yaml memory:. */
  readonly memory?: AgentMemoryConfig | null;
  /** DSP-TO-ELAN: agent.yaml `elan:` (resident Elan organs) · absent = a plain v3 supervisor. */
  readonly elan?: import('../../kit/elan-resident/index.js').ElanResidentSpec | null;
  /** ELAN-JUDGE-REVIEW: every agent.yaml KPI (the declared contract reads the ones its organs name) ⊕ the stale cut for their files. */
  readonly elanKpis?: readonly import('./agent-yaml.js').AgentKpi[];
  readonly elanKpiMaxAgeMin?: number;
  /** OP-PHASE: the policy name the card's KPI target reads ($policies.<name>) — a phase knob on it moves the target too. */
  readonly kpiRef?: string | null;
  /** ELAN-V2: `v2.memory.write_hook` spec (when declared in `agent.yaml`, else explicit non-v2 report state). */
  readonly v2?: V2TickHookOption | null;
}

/** OP-PHASE (구독 확장 · 대표 12-01 «가속 → 국면»): the card numbers that cardFromCompiled froze from the base policies (rights
 *  max_per_tick · cooldown_min · escalate_after_min · the KPI target behind $policies.<ref>) follow the phase overlay too —
 *  otherwise a phase knob on max_per_tick would only reach pv() readers, never the runtime's own action cap. */
export function phaseCard(card: AgentCard, policies: Readonly<Record<string, number>>, kpiRef: string | null | undefined): AgentCard {
  const t = kpiRef ? policies[kpiRef] : undefined;
  return {
    ...card,
    rights: { ...card.rights, maxPerTick: num(policies, 'max_per_tick', card.rights.maxPerTick), cooldownMin: num(policies, 'cooldown_min', card.rights.cooldownMin) },
    escalateAfterMin: num(policies, 'escalate_after_min', card.escalateAfterMin),
    kpi: typeof t === 'number' && Number.isFinite(t) ? { ...card.kpi, target: t } : card.kpi,
  };
}

const DSP_LINT_STOP = 'agent.yaml lint REFUSED: tick stopped';

/** Resolve the declared definition or prepare a refusal for the tick entry point. */
export function supervisorDef(card: AgentCard, root = cardsRoot(), orgPath?: string): SupervisorDef {
  const r = lintSupervisor(card.id, root);
  if (!r.present) return { card };
  if (!r.ok || !r.compiled) {
    const unsafeFallback = r.errors.some(error => error.includes('subgraph calls are not supported by the supervisor tick executor'));
    const refused = refusalReport(card.id, r.errors, card.supervisor);
    if (card.id === 'dsp') {
      refused.body = `[DSP → L0 ${refused.to}] ${DSP_LINT_STOP} · ${r.errors.slice(0, 4).join(' · ').slice(0, 600)} · Check: eln loop agent lint dsp`;
    } else if (unsafeFallback) {
      refused.body = refused.body.replace('정의 전 기본 몸으로만 돈다', '기본 몸으로도 돌지 않는다');
    }
    return { card, refused: { ...refused, errors: r.errors }, unsafeFallback };
  }
  const cfg = smartConfig(r.compiled);
  return {
    ...(r.compiled.workers ? { workers: r.compiled.workers } : {}),
    card: cardFromCompiled(card, r.compiled, orgPath),
    graph: graphOf(r.compiled),
    policies: r.compiled.policies,
    smart: cfg ? { cfg } : null,
    soul: r.compiled.soul,
    memory: r.compiled.memory ?? null,
    elan: r.compiled.elan ?? null,
    ...(r.compiled.elan?.contract ? { elanKpis: r.compiled.kpis, elanKpiMaxAgeMin: r.compiled.policies.elan_kpi_max_age_min ?? 60 } : {}), // not-policy: fallback = guardian's elan_kpi_max_age_min when an agent names none
    kpiRef: (r.compiled.kpis.find(k => k.name === (r.compiled?.card?.controlKpi ?? card.kpi.name)) ?? r.compiled.kpis[0])?.ref ?? null,
    v2: r.compiled.v2 ? { hasV2Block: true, writeHook: r.compiled.v2.memory.writeHook } : { hasV2Block: false, writeHook: null },
  };
}

/** The tick entry the trigger runs (`eln loop agent <id> tick`): resolve the definition → a refused agent.yaml posts its one
 *  deduped L0 card through the runtime's post port. DSP stops on refusal; other agents retain the v2 fallback unless unsafe. The CLI and
 *  the sims call this one function, so «one L0 card on refusal» is proven on the real path (Terra #40447 r2). */
export async function supervisorTick(card: AgentCard, body: AgentBody, ports: AgentPorts, now: Date, root = cardsRoot(), orgPath?: string, nodeRunners?: Readonly<Record<string, import('../runtime.js').TickNodeRunner>>, workerWatch?: WorkerWatchDeps): Promise<{ def: SupervisorDef; report: TickReport }> {
  const def = supervisorDef(card, root, orgPath);
  // AGENT-LINT-REFUSED-SILENT: a refused definition is one incident row (merged while open) — never only a deduped L0 mail — and the
  // first clean tick resolves it (src/loop-agent/v3/agent-lint-gate.ts · the fleet audit counts the open row as «틱 정지»).
  const lintRefusal = require('./agent-lint-gate.js') as typeof import('./agent-lint-gate.js');
  const who = { id: card.id, address: card.address || card.id.toUpperCase(), name: card.name || card.id, supervisor: card.supervisor };
  if (def.refused) lintRefusal.raiseLintRefused(ports.incidents, who, def.refused.errors ?? [], now);
  else lintRefusal.resolveLintRefused(ports.incidents, who, now);
  if (def.refused) {
    ports.post(def.refused.key, def.refused.to, def.refused.body, 'request');
    // An unsupported subgraph must not fall back to a different executable v2 body.
    if (def.unsafeFallback) {
      throw new Error('supervisor tick refused: subgraph execution is not supported');
    }
    if (card.id === 'dsp') {
      const error = DSP_LINT_STOP;
      return { def, report: {
        id: card.id, at: now.toISOString(), level: levelOf(card, ports.memory).level,
        subjects: 0, planned: 0, acted: [], refused: [error], failed: [], kpi: null, kpiOk: null,
        kpiLine: kpiLine(card.kpi, null), breach: null, escalated: false, candidates: [], promoted: [], error,
      } };
    }
  }
  // OP-PHASE-LEDGER: a subscriber (agent.yaml `phase:`) ticks with its phase knobs overlaid and leaves one observed ⊕ capacity row
  // (kit/op-phase · fail-open: a non-subscriber or any error = its own policies, no row). Sims pass their own root → off.
  const phase = def.policies && root === cardsRoot() && process.env.ELANOUS_PHASE_OFF !== '1'
    ? (require('../../kit/op-phase/live.js') as typeof import('../../kit/op-phase/live.js')).phaseTickBegin(def.card.address || card.id, def.policies, { now }) : null;
  const policies = phase?.sub ? phase.policies : def.policies;
  const tickCard = phase?.sub ? phaseCard(def.card, phase.policies, def.kpiRef) : def.card;
  // DSP-TO-ELAN: a resident Elan (agent.yaml `elan:`) ticks with its organs — self-check ⊕ brain wrap the body (kit/elan-resident);
  // the existence lines (soul purpose · serves · goal) open the judge prompt. No organ port (sims) = the body alone.
  // ELAN-JUDGE-REVIEW: an Elan with `elan.contract` reads every contract KPI its body did not report (kpis[].from) ⊕ its graph organs
  // (elan.contract.graph_organs — e.g. the scale-out dispatch's organs/capsule-scale.json) before the organs judge (kit/elan-resident/declared).
  const declaredBody = def.elan?.contract && ports.elanOrgans && def.elanKpis
    ? (require('../../kit/elan-resident/declared.js') as typeof import('../../kit/elan-resident/declared.js')).withDeclaredOrgans(body, def.elan,
      { kpis: def.elanKpis, home: join((await import('../live.js')).liveStateRoot(), 'loop-agents', card.id), maxAgeMin: def.elanKpiMaxAgeMin ?? 60 }) // not-policy: same fallback as above
    : body;
  const elanBody = def.elan && ports.elanOrgans
    ? (require('../../kit/elan-resident/index.js') as typeof import('../../kit/elan-resident/index.js')).withElanOrgans(declaredBody, def.elan,
      ports.elanOrgans([def.soul?.purpose ?? '', ...(def.soul?.serves ?? []).map(x => `섬기는 이: ${x}`), `목표: ${tickCard.goal}`].filter(Boolean).join('\n')))
    : body;
  const watchBody = def.workers ? createWorkerWatchBody(elanBody, def.workers, workerWatch ?? liveWorkerWatchDeps(tickCard, ports, (await import('../live.js')).liveStateRoot())) : elanBody;
  // One caller only. A late completion must not overwrite the deadline's unmet verdict.
  const enabled = (policies ?? tickCard.policies)?.verb_watch === 1 && process.env.ELANOUS_VERB_WATCH_OFF !== '1'
    && levelOf(tickCard, ports.memory).level !== 'shadow';
  const limit = tickTimeoutMs(((policies ?? tickCard.policies)?.tick_budget_sec ?? tickCard.heartbeatEveryMin * 60) * 1000); // not-policy: seconds to ms
  let watched: Promise<NonNullable<TickReport['verbWatch']>> | undefined;
  const observe = (finished: boolean) => watched ??= watchTick(card.id, now, finished, ports.verbWatchRoot)
    .catch(error => ({ ok: false as const, error: String(error) }));
  const timer = enabled ? setTimeout(() => observe(false), limit) : undefined;
  let report: TickReport;
  try {
    report = await tickAgent(tickCard, watchBody, ports, now, { ...(def.graph ? { graph: def.graph } : {}), ...(policies ? { policies } : {}), ...(def.smart ? { smart: def.smart } : {}), ...(nodeRunners ? { nodeRunners } : {}), ...(def.v2 ? { v2: def.v2 } : {}) });
  } finally {
    clearTimeout(timer);
  }
  phase?.finish();
  if (enabled) report.verbWatch = await observe(!report.error && report.failed.length === 0);
  return { def, report };
}

async function watchTick(cardId: string, now: Date, finished: boolean, root?: string) {
  const stateRoot = root ?? (await import('../live.js')).liveStateRoot();
  const graph = join(import.meta.dir, '../../../graphs/work/supervisor-tick-watch.yaml');
  const { runGraph } = await import('../../graph-runner/runner.js');
  const home = join(stateRoot, 'loop-agents', cardId);
  const marker = join(home, `supervisor-tick-${randomUUID()}.marker`);
  if (finished) {
    mkdirSync(home, { recursive: true });
    writeFileSync(marker, now.toISOString());
  }
  try {
    const state = await runGraph(graph, {
      deps: { root: stateRoot },
      input: { ask: `file-exists:${marker}`, context: {}, prior: { cardId, at: now.toISOString(), stalled: !finished } },
    });
    const call = state.unitCalls?.[0];
    if (call?.unit !== 'verb-watch' || !call.childRunId) throw new Error(`Missing verb-watch run for ${state.runId}`);
    return { ok: true as const, met: call.exit === 'done', outcome: call.exit, runId: call.childRunId, graphId: call.unit };
  } finally {
    if (finished) rmSync(marker, { force: true });
  }
}
