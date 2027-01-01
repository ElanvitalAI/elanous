import { mergeUnionCode } from './union-code.js';
import type { CodeDeliverable } from '../../worker/code-deliverable.js';
// kit/elan-organ/aggregate — the captain's aggregation step (ELAN-ORGAN-AGGREGATE · 대표 12-03 23:41 «기관이 생기면 독립 부분(부서·
// 하위 목표)마다 엘란 하나 + 지휘하고 취합하는 캡틴 — 산출 병합 · 일관성 교차 확인 · 충돌 해소»).
//
// S: an organ splits a mission into parts, one task Elan each (organTick split · hot-file lanes).
// C: nothing put the parts back together — no merge of their outputs, no cross-check that they agree (two parts writing the same
//    file · a unit nobody finished · parts built on different bases), no rule for a conflict. The coordination cost of an organ was
//    invisible, so «organ vs single Elan» could not be measured honestly.
// Q: what is the captain's one step that merges, checks and resolves — declared, not coded per organ — and what does it cost?
// A: the aggregate@1 unit (graphs/units/aggregate.yaml · handler `organ-aggregate` here) inside a small captain graph compiled
//    from organ.yaml `aggregate:` (merge fields · checks with their failure exit · resolve rule · max rounds). A conflict goes to
//    the captain's resolve node (serialize = re-run the conflicting parts one after another through the caller's port), then
//    aggregate runs again. The result carries the rounds and the re-runs — the A/B counts them as organ cost.
//
// 세 얼굴: 관측 = the captain run ledger (`<root>/graph-runs/organ-<id>-captain/<runId>.json`) ⊕ the returned checks / 판단 근거 =
//          organ.yaml `aggregate:` / 수복과 인계 = conflict → serialize re-run (bounded by max_rounds) → needs-human.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { readGraphFile } from '../../graph-v2/graph-document.js';

const REPO = resolvePath(import.meta.dir, '..', '..', '..');
import type { InProcessHandler } from '../../graph-runner/in-process-registry.js';
import type { OrganAggregateSpec, OrganSpec } from './spec.js';

/** One part's output as the captain sees it (a task Elan's result envelope, reduced). */
export interface OrganPart {
  readonly part: string;
  readonly units: readonly string[];
  /** Host that ran this member (when assigned across a multi-host union). */
  readonly host?: string;
  /** done · failed · needs-human … (the part's body outcome). */
  readonly code?: CodeDeliverable;
  readonly outcome: string;
  readonly files: readonly string[];
  /** The base the part built on (a commit or a ref) — null = not reported. */
  readonly base: string | null;
  readonly evidence: readonly string[];
}
export interface AggregateCheck { readonly check: string; readonly ok: boolean; readonly detail: string; readonly parts: readonly string[] }
export interface AggregateOut {
  readonly outcome: 'done' | 'conflict' | 'needs-human';
  readonly merged: Readonly<Record<string, readonly string[]>>;
  /** Member evidence links (and host assignment when reported); absent in receipts produced before this field was introduced. */
  readonly members?: readonly { part: string; evidence: readonly string[]; host?: string }[];
  readonly checks: readonly AggregateCheck[];
}

/** The consistency checks (closed vocabulary — organ.yaml names which run and where a failure goes). */
const CHECKS: Readonly<Record<string, (parts: readonly OrganPart[], units: readonly string[], expected?: unknown) => AggregateCheck>> = {
  'expected-members': (parts, _units, expected) => {
    const ids = parts.map(p => p.part);
    if (expected == null) return { check: 'expected-members', ok: true, detail: 'expected members not supplied', parts: [] };
    const ok = Array.isArray(expected) && expected.length > 0 && expected.every(id => typeof id === 'string' && ids.includes(id)) && ids.every(id => expected.includes(id)) && ids.length === expected.length;
    const missing = Array.isArray(expected) ? expected.filter(id => typeof id === 'string' && !ids.includes(id)) : [];
    return { check: 'expected-members', ok, detail: ok ? 'expected members present' : `expected members differ${missing.length ? `: missing ${missing.join(',')}` : ''}`, parts: missing };
  },
  'all-parts-done': (parts) => {
    const bad = parts.filter(p => p.outcome !== 'done');
    return { check: 'all-parts-done', ok: !bad.length, detail: bad.length ? bad.map(p => `${p.part} ${p.outcome}`).join(' · ') : `${parts.length} parts done`, parts: bad.map(p => p.part) };
  },
  'units-covered': (parts, units) => {
    const seen = new Map<string, string[]>();
    for (const p of parts.filter(x => x.outcome === 'done')) for (const u of p.units) seen.set(u, [...(seen.get(u) ?? []), p.part]);
    const missing = units.filter(u => !seen.has(u));
    const twice = [...seen.entries()].filter(([, ps]) => ps.length > 1);
    return { check: 'units-covered', ok: !missing.length && !twice.length,
      detail: [missing.length ? `not covered ${missing.join(',')}` : '', twice.length ? `covered twice ${twice.map(([u]) => u).join(',')}` : ''].filter(Boolean).join(' · ') || `${units.length} units covered once`,
      parts: [...new Set(twice.flatMap(([, ps]) => ps))] };
  },
  'no-file-overlap': (parts) => {
    const owner = new Map<string, string[]>();
    for (const p of parts) for (const f of new Set(p.files)) owner.set(f, [...(owner.get(f) ?? []), p.part]);
    const clash = [...owner.entries()].filter(([, ps]) => ps.length > 1);
    return { check: 'no-file-overlap', ok: !clash.length, detail: clash.length ? clash.map(([f, ps]) => `${f} ← ${ps.join('+')}`).join(' · ') : 'no file written by two parts',
      parts: [...new Set(clash.flatMap(([, ps]) => ps))].sort() };
  },
  'members-linked': (parts, _units, expectedMembers) => {
    const ids = parts.map(p => p.part);
    const expectedList = Array.isArray(expectedMembers) && expectedMembers.length > 0 &&
      expectedMembers.every(member => typeof member === 'string') && new Set(expectedMembers).size === expectedMembers.length
      ? expectedMembers : undefined;
    const malformedExpected = expectedMembers != null && expectedList == null;
    const bad = parts.filter(p => !p.part?.trim() || ids.filter(id => id === p.part).length !== 1 ||
      !Array.isArray(p.evidence) || !p.evidence.length || p.evidence.some(link => typeof link !== 'string' || !link.trim()));
    const missing = expectedList ? expectedList.filter(m => !ids.includes(m)) : [];
    const unexpected = expectedList ? ids.filter(id => !expectedList.includes(id)) : [];
    const ok = parts.length > 0 && !bad.length && !malformedExpected && !missing.length && !unexpected.length;
    const detail = [
      bad.length || !parts.length ? 'Every member needs a unique id and evidence links' : '',
      malformedExpected ? 'expected members must be a non-empty unique string list' : '',
      missing.length ? `missing expected members: ${missing.join(',')}` : '',
      unexpected.length ? `unexpected members: ${unexpected.join(',')}` : '',
    ].filter(Boolean).join(' · ') || `${parts.length} members linked`;
    return { check: 'members-linked', ok, detail, parts: [...new Set([...bad.map(p => p.part), ...unexpected])] };
  },
  'same-base': (parts) => {
    const bases = [...new Set(parts.map(p => p.base).filter((b): b is string => !!b))];
    return { check: 'same-base', ok: bases.length <= 1, detail: bases.length <= 1 ? `base ${bases[0] ?? '-'}` : `bases differ: ${bases.join(' · ')}`,
      parts: bases.length <= 1 ? [] : parts.filter(p => p.base && p.base !== bases[0]).map(p => p.part) };
  },
};
export const AGGREGATE_CHECKS = Object.keys(CHECKS);

/** Merge ⊕ check (pure). An unknown check name fails as needs-human (never skipped). needs-human outranks conflict. */
export function aggregateParts(parts: readonly OrganPart[], units: readonly string[], spec: Pick<OrganAggregateSpec, 'merge' | 'checks'>, expectedMembers?: unknown): AggregateOut {
  const merged: Record<string, string[]> = {};
  for (const field of spec.merge) {
    const vals = parts.flatMap(p => { const v = (p as unknown as Record<string, unknown>)[field]; return Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : []; });
    merged[field] = [...new Set(vals)];
  }
  const checks: AggregateCheck[] = []; let outcome = 'done' as AggregateOut['outcome'];
  for (const c of spec.checks) {
    const fn = CHECKS[c.check];
    const r = fn ? fn(parts, units, expectedMembers ?? (spec as { expected_members?: unknown }).expected_members) : { check: c.check, ok: false, detail: `unknown check ${c.check} (known: ${AGGREGATE_CHECKS.join(', ')})`, parts: [] };
    checks.push(r);
    if (!r.ok) outcome = !fn || c.onFail === 'needs-human' || outcome === 'needs-human' ? 'needs-human' : 'conflict';
  }
  return {
    outcome,
    merged,
    checks,
    members: parts.map(p => ({
      part: p.part,
      evidence: Array.isArray(p.evidence) ? [...p.evidence] : [],
      ...(p.host ? { host: p.host } : {}),
    })),
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** `handler:organ-aggregate` — reads parts · units · aggregate spec from the run context (or from `current` when the captain graph
 *  re-runs parts between rounds). */
export function createOrganAggregateHandler(current?: () => { parts: readonly OrganPart[]; units: readonly string[]; spec: OrganAggregateSpec; expectedMembers?: unknown }): InProcessHandler {
  return async (ctx) => {
    let got = current?.();
    if (!got) {
      const env = isObj(ctx.input) ? ctx.input : {};
      const c = isObj(env.context) ? env.context : {};
      const receipt = isObj(c.body_receipt) ? c.body_receipt : null;
      const parts = receipt && receipt.ok === true && typeof receipt.part === 'string' && typeof receipt.handoff === 'string' &&
        Array.isArray(receipt.artifacts) && receipt.artifacts.every((file) => typeof file === 'string')
        ? [{ part: receipt.part, units: [], outcome: 'done', files: receipt.artifacts,
          base: null, evidence: [receipt.handoff] }]
        : c.parts;
      if (!Array.isArray(parts) || !Array.isArray(c.units) || !isObj(c.aggregate)) {
        return { ok: true, outcome: 'needs-human', result: { reason: 'aggregate needs context.parts · context.units · context.aggregate' }, evidence: { handler: 'organ-aggregate' } };
      }
      const expectedMembers = c.expected_members;
      got = { parts: parts as OrganPart[], units: c.units as string[], spec: c.aggregate as unknown as OrganAggregateSpec, expectedMembers };
    }
    const r = aggregateParts(got.parts, got.units, got.spec, got.expectedMembers);
    if (r.outcome === 'done' && got.parts.some(p => p.code)) {
      const input = isObj(ctx.input) && isObj(ctx.input.context) ? ctx.input.context : {};
      const target = isObj(input.codeUnion) ? input.codeUnion : {};
      try {
        if (typeof target.repo !== 'string' || typeof target.base !== 'string' || typeof target.branch !== 'string'
          || got.parts.some(p => !p.code)) throw new Error('CODE union needs repo, base, branch and a receipt for every member');
        const candidate = mergeUnionCode({ repo: target.repo, base: target.base, branch: target.branch }, got.parts.map(p => p.code));
        return { ok: true, outcome: 'done', result: { ...r, candidate }, evidence: { handler: 'organ-aggregate', head: candidate.head } };
      } catch (error) {
        return { ok: true, outcome: 'needs-human', result: { ...r, outcome: 'needs-human', reason: String(error) }, evidence: { handler: 'organ-aggregate' } };
      }
    }
    return { ok: true, outcome: r.outcome, result: r, evidence: { handler: 'organ-aggregate', checks: r.checks.map(c => `${c.check}:${c.ok ? 'ok' : 'fail'}`) } };
  };
}
export const organAggregateHandler: InProcessHandler = createOrganAggregateHandler();

export const captainFramePath = (repo = REPO): string => join(repo, 'graphs', 'loop-agents', '_organs', 'captain-frame.yaml');
interface CaptainFrame {
  graph_id: string;
  supervisors: { ref: string }[];
  nodes: { node_id: string; call?: string; max_visits?: number }[];
  edges: { from: string; map: Record<string, string> }[];
  terminal_nodes: string[];
  roles: { aggregate: string; resolve: string; conflict_exit: string; human: string };
}

/** The captain graph = graphs/loop-agents/_organs/captain-frame.yaml filled from organ.yaml `aggregate:` (call · rounds · conflict
 *  route · supervisor ref). Node names live in the frame, not here. */
export function compileCaptainGraph(spec: OrganSpec, repo = REPO): { graphId: string; yaml: string; terminals: readonly string[] } | { error: string } {
  const a = spec.aggregate;
  if (!a) return { error: `organ ${spec.id} declares no aggregate:` };
  if (!existsSync(captainFramePath(repo))) return { error: `no captain frame at ${captainFramePath(repo)}` };
  const f = readGraphFile(captainFramePath(repo)) as CaptainFrame;
  const rounds = Math.max(1, a.resolve.maxRounds);
  const graphId = `organ-${spec.id}-captain`;
  const nodes = f.nodes.map(n => (n.node_id === f.roles.aggregate ? { ...n, call: a.call, max_visits: rounds + 1 } : n.node_id === f.roles.resolve ? { ...n, max_visits: rounds } : n));
  const edges = f.edges.map(e => (e.from === f.roles.aggregate ? { ...e, map: { ...e.map, [f.roles.conflict_exit]: a.resolve.conflict === 'serialize' ? f.roles.resolve : f.roles.human } } : e));
  const { roles: _roles, ...rest } = f;
  const doc = { ...rest, graph_id: graphId, supervisors: f.supervisors.map((s, i) => (i === 0 ? { ...s, ref: `loop:${spec.id}-captain@1` } : s)), nodes, edges };
  return { graphId, yaml: stringifyYaml(doc), terminals: f.terminal_nodes };
}

export interface CaptainAggregateResult {
  readonly outcome: string;
  readonly path: readonly string[];
  /** aggregate visits (1 = merged first time). */
  readonly rounds: number;
  /** parts re-run by the resolve step (serialize). */
  readonly reruns: readonly string[];
  readonly last: AggregateOut | null;
}

/** Run the captain's aggregation over the parts (runGraph · the aggregate@1 unit). `rerun` = the caller's port that runs one part
 *  again after the others (serialize) and answers its new output. */
export async function runOrganAggregate(w: { readonly spec: OrganSpec; readonly root: string; readonly runId: string; readonly units: readonly string[];
  readonly parts: readonly OrganPart[]; readonly rerun: (part: OrganPart, others: readonly OrganPart[]) => Promise<OrganPart> }): Promise<CaptainAggregateResult> {
  const compiled = compileCaptainGraph(w.spec);
  if ('error' in compiled) return { outcome: 'failed', path: [], rounds: 0, reruns: [], last: null };
  const { runGraph } = await import('../../graph-runner/runner.js');
  const dir = join(w.root, 'organ-graphs');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${compiled.graphId}.yaml`);
  writeFileSync(path, compiled.yaml);
  writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  let parts = [...w.parts]; let rounds = 0; let last: AggregateOut | null = null; const reruns: string[] = [];
  const spec = w.spec.aggregate!;
  const aggregate = createOrganAggregateHandler(() => ({ parts, units: w.units, spec }));
  const counted: InProcessHandler = async (ctx) => { rounds += 1; const r = await aggregate(ctx); last = r.result as AggregateOut; return r; };
  const resolve: InProcessHandler = async () => {
    const clash = [...new Set((last?.checks ?? []).filter(c => !c.ok).flatMap(c => c.parts))];
    if (!clash.length) return { ok: true, outcome: 'fail', result: { reason: 'conflict names no part' } };
    // serialize: the conflicting parts after the first run again one after another, each on top of what came before
    for (const id of clash.slice(1)) {
      const p = parts.find(x => x.part === id);
      if (!p) continue;
      const again = await w.rerun(p, parts.filter(x => x.part !== id));
      parts = parts.map(x => (x.part === id ? again : x));
      reruns.push(id);
    }
    return { ok: true, outcome: 'ok', result: { reran: clash.slice(1) } };
  };
  // The captain graph is our frame. Only the part it calls comes from the organ's file, so it is ours as long as that is the frame's own part.
  const ownPart = (readGraphFile(captainFramePath(REPO)) as CaptainFrame).nodes.some(n => n.call === spec.call);
  const state = await runGraph(path, { ...(ownPart ? { madeByUs: true as const } : {}),
    runId: w.runId, input: { ask: `aggregate organ ${w.spec.id}`, context: { units: [...w.units] }, prior: {} }, quiet: true,
    deps: { root: w.root, inProcessHandlers: { 'organ-aggregate': counted, 'organ-resolve': resolve } },
  });
  const end = state.path.at(-1) ?? state.status;
  // rounds spent with the parts still in conflict (the resolve node is over max_visits) = a person decides — never a silent pass
  const outcome = compiled.terminals.includes(end) ? end : (last as AggregateOut | null)?.outcome === 'conflict' ? 'needs-human' : state.status;
  return { outcome, path: [...state.path], rounds, reruns, last };
}
