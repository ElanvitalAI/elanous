// WEAVE-ORGAN-NODE (0.4.12 P0 · 내부 문서 `WEAVE-DYNAMIC-ELAN` §3c · §5e · §6): a weave node `kind: subgraph · call:
// organ:<id>@^1` calls a federated Elan organ — no new node kind, no new engine, no new execution path.
//
// S: an organ (kit/elan-organ) formed only from a trigger or `eln elan organs --run`; no graph could call one (0 callers · §5d-3).
// C: the weave needs the organ as one node — units in, package and an honest exit out — while the organ's roles, recruiting,
//    signals and budget stay in organ.yaml (one canon · D18).
// Q: how does the existing unit path (resolver → child runGraph → exit map → unitCalls) reach the organ engine?
// A: a resolver branch `organ:` turns the call into a component unit: a one-node graph whose node is the in-process handler
//    `handler:organ-unit`. The real runGraph runs it as the child run; the handler drives the existing live driver
//    (live.ts driveLiveOrgan · tick.ts) over the units organ.yaml `boundary.inputs` names, returns the captain's aggregate@1
//    package, and maps the dissolve memory to `done · needs-human · failed` by `boundary.exits`. An organ without `boundary:`
//    (or not found) is refused when the weave loads (E2) — never at run time. The caller's budget is min(weave, organ).
//
// 세 얼굴: 관측 = the child run ledger ⊕ the parent `unitCalls` row (`childRunId = organ:<id>#g<n>` · `graphRunId`) ⊕ the
//          organ-event@1 lines of that generation / 판단 근거 = organ.yaml `boundary:` (units_from · exits rules) ⊕ the
//          dissolve memory note / 수복과 인계 = units left come back on the `needs-human` exit (with the blocked units' owner cards
//          already raised by the organ); a refused organ is a load error naming the missing block.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { boundaryUnitsValue, organBoundaryExit, organBoundaryOf, type OrganBoundary } from '../../kit/elan-organ/boundary.js';
import { organMaxTicks } from '../../kit/elan-organ/form-source.js';
import { driveLiveOrgan, type LiveOrganDeps, type LiveUnit } from '../../kit/elan-organ/live.js';
import { loadOrgans, parseOrganSpec, taskRoleOf, taskRolesOf, withVerbCalls, type OrganSpec } from '../../kit/elan-organ/spec.js';
import { shippedVerbCatalog } from '../verb-catalog.js';
import { parseGraphTemplateYaml } from '../../self-implement/graph-yaml.js';
import type { ResolvedGraphUnit } from '../../self-implement/graph-unit-resolver.js';
import type { InProcessHandler, InProcessHandlerContext } from '../in-process-registry.js';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { designOrganExit, designOrganLink } from './design-organ-output.js';

export const ORGAN_CALL_PREFIX = 'organ:';

/** graphs/loop-agents/_organs/organ-unit-frame.yaml — the unit shape, the boundary major and the tick period (YAML is canon). */
export interface OrganUnitFrame {
  readonly boundaryMajor: number;
  readonly tickEveryMs: number;
  readonly graphIdPrefix: string;
  /** The frame as a graph document (graph_id · entry_node · terminal_nodes · unit · nodes · edges). */
  readonly graph: Readonly<Record<string, unknown>>;
}
const FRAME_PATH = join(import.meta.dir, '..', '..', '..', 'graphs', 'loop-agents', '_organs', 'organ-unit-frame.yaml');
let cachedFrame: OrganUnitFrame | null = null;
export function loadOrganUnitFrame(path = FRAME_PATH): OrganUnitFrame {
  if (path === FRAME_PATH && cachedFrame) return cachedFrame;
  const raw = readGraphFile(path) as Record<string, unknown>;
  const { boundary_major: major, tick_every_ms: tick, graph_id_prefix: prefix, ...graph } = raw;
  if (typeof major !== 'number' || !Number.isSafeInteger(major) || typeof tick !== 'number' || !(tick > 0) || typeof prefix !== 'string' || !prefix)
    throw new Error(`organ unit frame invalid: ${path} (boundary_major · tick_every_ms · graph_id_prefix)`);
  const frame = { boundaryMajor: major, tickEveryMs: tick, graphIdPrefix: prefix, graph };
  if (path === FRAME_PATH) cachedFrame = frame;
  return frame;
}

export type ResolvedOrganUnit = ResolvedGraphUnit & { readonly organ: { readonly id: string; readonly call: string; readonly file: string } };

export const isOrganCall = (call: string | undefined): boolean => typeof call === 'string' && call.startsWith(ORGAN_CALL_PREFIX);

export function parseOrganCall(call: string): { id: string; major: number } | null {
  const m = /^organ:([a-z][a-z0-9-]*)@\^?(\d+)$/u.exec(call);
  return m ? { id: m[1]!, major: Number(m[2]) } : null;
}

/** Where an organ.yaml lives: next to the calling graph (`organs/<id>/organ.yaml`) first, then the shipped and installed organs. */
export function findOrganFile(id: string, callerPath: string): string | null {
  const local = join(dirname(callerPath), 'organs', id, 'organ.yaml');
  if (existsSync(local)) return local;
  const shipped = loadOrgans().find(o => o.name === id);
  const file = shipped ? join(shipped.dir, 'organ.yaml') : null;
  return file && existsSync(file) ? file : null;
}

/** The organ as a weave unit, or a load-time refusal (E2: not found · no `boundary:` · organ.yaml refused · wrong major). */
export function resolveOrganUnit(call: string, callerPath: string): ResolvedOrganUnit {
  const parsed = parseOrganCall(call);
  const { boundaryMajor } = loadOrganUnitFrame();
  if (!parsed) throw new Error(`organ unit refused: ${call} — expected organ:<id>@^${boundaryMajor}`);
  if (parsed.major !== boundaryMajor) throw new Error(`organ unit refused: ${call} — the organ boundary contract is @${boundaryMajor}`);
  const file = findOrganFile(parsed.id, callerPath);
  if (!file) throw new Error(`organ unit refused: ${call} — no organ «${parsed.id}» (organs/<id>/organ.yaml beside the weave · graphs/loop-agents/_organs · installed packs)`);
  const text = readFileSync(file, 'utf8');
  const { spec, errors } = parseOrganSpec(text);
  if (!spec) throw new Error(`organ unit refused: ${call} — organ.yaml does not lint: ${errors.join(' · ')}`);
  const { boundary, errors: boundaryErrors } = organBoundaryOf(text);
  if (boundaryErrors.length) throw new Error(`organ unit refused: ${call} — organ.yaml boundary: ${boundaryErrors.join(' · ')}`);
  if (!boundary) throw new Error(`organ unit refused: ${call} — organ.yaml has no boundary: block (inputs · outputs · exits) — a weave cannot call it`);
  if (boundary.package === 'aggregate@1' && !spec.package)
    throw new Error(`organ unit refused: ${call} — boundary.outputs.package aggregate@1 needs organ.yaml package: (the captain's parts and checks)`);
  const frame = loadOrganUnitFrame();
  const graphId = `${frame.graphIdPrefix}${spec.id}`;
  const entry = frame.graph.entry_node;
  const nodes = (Array.isArray(frame.graph.nodes) ? frame.graph.nodes : []) as Array<Record<string, unknown>>;
  const source = stringifyYaml({ ...frame.graph, graph_id: graphId,
    nodes: nodes.map(n => (n.node_id === entry ? { ...n, input: { organ: spec.id, organ_file: file } } : n)) });
  const lowered = parseGraphTemplateYaml(source, file);
  if (!lowered.template || lowered.errors.length) throw new Error(`organ unit refused: ${call} — ${lowered.errors.map(e => e.message).join('; ')}`);
  // the organ.yaml text is part of the hash: an organ edit between load and call is caught as «unit source changed»
  const hash = createHash('sha256').update(source).update('\0').update(text).digest('hex');
  // The child runGraph needs a real file (and a recipes.yaml beside it): the synthesized unit is written once, content-addressed
  // (same organ.yaml ⊕ same unit = same path), into a cache dir outside the repo. Rewritten if a cleaner removed it.
  const dir = join(tmpdir(), 'elanous-organ-units', `${graphId}-${hash.slice(0, 16)}`);
  const path = join(dir, `${graphId}.yaml`);
  if (!existsSync(path) || readFileSync(path, 'utf8') !== source) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
    writeFileSync(path, source);
  }
  return { path, template: lowered.template, source, hash, definition: 'component', organ: { id: spec.id, call, file } } as ResolvedOrganUnit;
}

// ── the handler ─────────────────────────────────────────────────────────────────────────────────────────────────────

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A run-independent breaker ledger shared by the weave's real ARG supervisor. Policy is repository YAML, never a graph input. */
const BREAKER_POLICY_PATH = join(import.meta.dir, '..', '..', '..', 'graphs', 'policies', 'weave-breaker.yaml');
export function loadWeaveBreakerPolicy(path = BREAKER_POLICY_PATH): { consecutiveFailures: number; halfOpenAfterMs: number; fallback: 'R0' } {
  const raw = readGraphFile(path) as Record<string, unknown>;
  if (!Number.isSafeInteger(raw.consecutive_failures) || (raw.consecutive_failures as number) < 1 ||
      typeof raw.half_open_after_hours !== 'number' || !Number.isFinite(raw.half_open_after_hours) || raw.half_open_after_hours <= 0 ||
      raw.fallback !== 'R0') throw new Error(`weave breaker policy invalid: ${path}`);
  return { consecutiveFailures: raw.consecutive_failures as number, halfOpenAfterMs: raw.half_open_after_hours * 60 * 60 * 1000, fallback: 'R0' };
}

export interface WeaveBreakerState {
  readonly phase: 'closed' | 'open' | 'half-open';
  readonly authority: 'adaptive' | 'R0';
  readonly consecutiveFailures: number;
  readonly cards: number;
}

/** `before` reserves the sole half-open probe. Outcomes are recorded after a real adaptive run, not inferred from a proposal. */
export function advanceWeaveBreaker(input: { root: string; graphId: string; outcome: 'before' | 'success' | 'failed'; now?: Date }): WeaveBreakerState {
  const policy = loadWeaveBreakerPolicy();
  const at = (input.now ?? new Date()).toISOString();
  const dir = join(input.root, 'graph-breakers');
  const file = join(dir, `${createHash('sha256').update(input.graphId).digest('hex')}.jsonl`);
  type Row = { type: 'graph.breaker'; loopId: string; fallback: 'R0'; at: string; event: 'failed' | 'success' | 'opened' | 'half-open' | 'closed'; failures: number; card?: { graphId: string; fallback: 'R0'; cause: string; decisionId: string } };
  const rows: Row[] = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Row) : [];
  const last = rows.at(-1);
  let phase: WeaveBreakerState['phase'] = last?.event === 'opened' ? 'open' : last?.event === 'half-open' ? 'half-open' : 'closed';
  // `failed` while already closed is a streak sample; while half-open it reopens the existing outage.
  if (last?.event === 'failed') phase = 'closed';
  const opened = rows.slice().reverse().find(row => row.event === 'opened');
  const cards = rows.filter(row => row.card).length;
  const failures = last?.failures ?? 0;
  const record = (row: Omit<Row, 'type' | 'loopId' | 'fallback'>) => { mkdirSync(dir, { recursive: true }); appendFileSync(file, JSON.stringify({ type: 'graph.breaker', loopId: input.graphId, fallback: policy.fallback, ...row }) + '\n'); };
  if (input.outcome === 'before') {
    if (phase === 'open' && opened && Date.parse(at) - Date.parse(opened.at) >= policy.halfOpenAfterMs) {
      record({ at, event: 'half-open', failures });
      return { phase: 'half-open', authority: 'adaptive', consecutiveFailures: failures, cards };
    }
    return { phase, authority: phase === 'closed' ? 'adaptive' : policy.fallback, consecutiveFailures: failures, cards };
  }
  if (input.outcome === 'success') {
    record({ at, event: phase === 'half-open' ? 'closed' : 'success', failures: 0 });
    return { phase: 'closed', authority: 'adaptive', consecutiveFailures: 0, cards };
  }
  const nextFailures = failures + 1;
  if (phase === 'half-open' || (phase === 'closed' && nextFailures >= policy.consecutiveFailures)) {
    const card = phase === 'half-open' ? undefined : (() => {
      const ledger = new DecisionLedger({ stateDir: input.root });
      const ref = `weave-breaker:${input.graphId}:${at}`;
      const decision = ledger.list({ status: 'all' }).find(entry => entry.refs?.includes(ref)) ?? ledger.raise({
        title: `${input.graphId} 적응 경로 차단`, category: 'scope',
        scqa: { s: `${input.graphId} 적응 경로가 연속 실패했다.`, c: `고정 경로 ${policy.fallback}로 강등하고 반열림 때 한 번만 재시도한다.` },
        options: [{ key: 'a', label: '확인', consequence: '자동 강등을 확인한다' },
          { key: 'b', label: '점검', consequence: '실패 원장을 점검한다' }],
        recommendation: { skipped: true, reason: '자동 강등 알림' }, raisedBy: { agent: 'graph-runner' }, refs: [ref],
      });
      return { graphId: input.graphId, fallback: policy.fallback, cause: 'consecutive-adaptation-failures', decisionId: decision.id };
    })();
    record({ at, event: 'opened', failures: nextFailures, ...(card ? { card } : {}) });
    return { phase: 'open', authority: policy.fallback, consecutiveFailures: nextFailures, cards: cards + (card ? 1 : 0) };
  }
  record({ at, event: 'failed', failures: nextFailures });
  return { phase, authority: phase === 'closed' ? 'adaptive' : policy.fallback, consecutiveFailures: nextFailures, cards };
}

/** The caller's units → live units. A unit is a string (its goal) or a map ({ id?, goal|title, role?, ... }). */
export function boundaryUnits(spec: OrganSpec, boundary: OrganBoundary, input: unknown): LiveUnit[] | { readonly refused: string } {
  const raw = boundaryUnitsValue(boundary.unitsFrom, input);
  if (!Array.isArray(raw) || raw.length === 0) return { refused: `no units at ${boundary.unitsFrom} in the caller input` };
  const roles = new Set(taskRolesOf(spec).map(m => m.role));
  const field = boundary.roleBy?.slice('$item.'.length) ?? null;
  const units: LiveUnit[] = [];
  const seen = new Set<string>();
  for (const [i, item] of raw.entries()) {
    const m: Record<string, unknown> = isMap(item) ? item : { goal: item };
    const goal = typeof m.goal === 'string' && m.goal.trim() ? m.goal.trim() : typeof m.title === 'string' && m.title.trim() ? m.title.trim() : typeof item === 'string' ? item : '';
    if (!goal) return { refused: `unit ${i + 1} has no goal (a string, or { goal | title })` };
    const id = typeof m.id === 'string' && /^[A-Za-z0-9._-]+$/u.test(m.id) ? m.id : `unit-${i + 1}`;
    if (seen.has(id)) return { refused: `unit id ${id} repeats` };
    seen.add(id);
    const wanted = field && m[field] !== undefined ? m[field] : null;
    // a role the caller names must be one of the organ's task roles — never silently given to another member
    if (wanted !== null && (typeof wanted !== 'string' || !roles.has(wanted))) return { refused: `unit ${id}: ${boundary.roleBy} = ${JSON.stringify(wanted)} is not a task role of ${spec.id} (${[...roles].join(' · ')})` };
    const role = wanted ?? taskRoleOf(spec).role;
    units.push({ id, goal, role, ...(typeof m.title === 'string' ? { title: m.title } : {}) });
  }
  return units;
}

/** min(weave, organ): the caller may only tighten the organ's own budget (`context.budget.{elan_runs_max, wall_min}`). */
export function capOrganBudget(spec: OrganSpec, input: unknown): OrganSpec {
  const ctx = isMap(input) && isMap(input.context) ? input.context : {};
  const b = isMap(ctx.budget) ? ctx.budget : {};
  const cap = (own: number, asked: unknown): number => (typeof asked === 'number' && Number.isFinite(asked) && asked >= 0 ? Math.min(own, asked) : own);
  return { ...spec, budget: { elanRunsMax: cap(spec.budget.elanRunsMax, b.elan_runs_max), wallMin: cap(spec.budget.wallMin, b.wall_min) } };
}

export interface OrganUnitHandlerOptions {
  /** The live driver's ports for this organ — default = live-wiring.ts liveOrganDeps over the instance state root. */
  readonly deps?: (spec: OrganSpec, ctx: InProcessHandlerContext) => LiveOrganDeps | Promise<LiveOrganDeps>;
  /** Tick period while Elans run (the live CLI's period by default). */
  readonly tickEveryMs?: number;
}

/** `handler:organ-unit` — drive one organ generation over the boundary units; outcome = the boundary exit. */
export function createOrganUnitHandler(opts: OrganUnitHandlerOptions = {}): InProcessHandler {
  return async (ctx) => {
    const nodeInput = isMap(ctx.nodeInput) ? ctx.nodeInput : {};
    const file = typeof nodeInput.organ_file === 'string' ? nodeInput.organ_file : '';
    const fail = (why: string) => ({ ok: true, outcome: 'failed', result: { package: null }, evidence: { organ: nodeInput.organ ?? null, refused: why } });
    if (!file || !existsSync(file)) return fail(`organ.yaml missing at run time: ${file || '(none)'}`);
    const text = readFileSync(file, 'utf8');
    const parsed = parseOrganSpec(text);
    const { boundary, errors: boundaryErrors } = organBoundaryOf(text);
    if (!parsed.spec || !boundary) return fail(`organ.yaml no longer lints or has no boundary: ${[...parsed.errors, ...boundaryErrors].join(' · ')}`);
    const spec = capOrganBudget(withVerbCalls(parsed.spec, shippedVerbCatalog().catalog), ctx.input);
    const units = boundaryUnits(spec, boundary, ctx.input);
    if (!Array.isArray(units)) return fail(units.refused);
    const deps = opts.deps
      ? await opts.deps(spec, ctx)
      : await (async () => {
        const { liveOrganDeps } = await import('../../kit/elan-organ/live-wiring.js');
        const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
        return liveOrganDeps(spec, effectiveInstanceRoot());
      })();
    const tickEveryMs = opts.tickEveryMs ?? loadOrganUnitFrame().tickEveryMs;
    const r = await driveLiveOrgan({ spec, units, maxTicks: organMaxTicks(spec, tickEveryMs, null), tickEveryMs }, deps);
    const last = r.aggregates.at(-1);
    // done carries the captain's package — a «done» with no aggregate@1 package is not a delivery (failed, said why)
    const ruled = organBoundaryExit(boundary, r.note);
    const exit = ruled === 'done' && !last ? 'failed' : ruled;
    const left = new Set(r.note?.unitsLeft ?? units.map(u => u.id));
    // the generation is recorded only when the organ's own memory note names it (no note = no observed generation)
    const generation = r.note ? r.note.generation : null;
    const baseOutput = {
      ok: true as const,
      outcome: exit,
      result: { package: last?.package ?? null, packageOutcome: last?.outcome ?? null, checks: last?.checks ?? [],
        remaining: units.filter(u => left.has(u.id)) },
      evidence: { organ: spec.id, organRun: generation === null ? null : `organ:${spec.id}#g${generation}`, generation, dissolved: r.dissolved, delivered: r.delivered,
        reason: r.note?.reason ?? (ruled === 'done' && !last ? 'no aggregate@1 package' : null), unitsDone: r.note?.unitsDone ?? [], unitsLeft: [...left], taskElans: r.note?.taskElans ?? 0,
        budget: spec.budget, asks: r.asks.length },
    };
    // A caller that opens the drafts asks for the link (`context.design_link: true`); one that reads the drafts themselves does not.
    const asked = isMap(ctx.input) && isMap(ctx.input.context) && ctx.input.context.design_link === true;
    const designLink = designOrganLink(baseOutput);
    if (!asked && !designLink) return baseOutput;
    const designExit = asked ? designOrganExit(baseOutput) : exit;
    return {
      ...baseOutput,
      outcome: designExit,
      result: { ...baseOutput.result, ...(designLink ? { designLink } : {}) },
      evidence: {
        ...baseOutput.evidence,
        reason: baseOutput.evidence.reason ?? (designExit === 'failed' && exit === 'done' ? 'no valid design board or frame reference' : null),
        ...(designLink ? { designLink } : {}),
      },
    };
  };
}

export const organUnitHandler: InProcessHandler = createOrganUnitHandler();
