// UNION-SPEC §4/§5 teammates + pipeline adapters. Observation = picked rows + refusal reasons + graph nodes;
// judgment = validated spec, union-spec policy and a fresh capability manifest; recovery = refusal before launch,
// bounded loop-back rounds, engine retries. Pure functions: the controller calls them, nothing here starts a process.
import { stringify } from 'yaml';
import { loadGraphV2Schema, validateGraphV2AgainstSchema } from '../../graph-v2/schema.js';
import { unionImplPolicy, runUnionImplementation, validateUnionUnits, type UnionImplPorts } from '../elan-organ/union-impl.js';
import type { LiveUnit } from '../elan-organ/live.js';
import type { BodyManifestRow, BodyPickPolicy, BodyPickRow } from '../../worker/body-picker.js';
import { loadUnionMapPolicy, pickUnionPoolBody, poolMinLevel, type UnionMapPolicy } from './map-reduce.js';
import type { UnionSpec } from './types.js';

type Teammates = Extract<UnionSpec['spec']['topology'], { pattern: 'teammates' }>;
type Pipeline = Extract<UnionSpec['spec']['topology'], { pattern: 'pipeline' }>;
export interface TeamMember { unit: LiveUnit; pool: string; role: string; independentOf?: string }
export interface TeamPlan { cell: string; goal: string; context: string; captainPool: string; members: TeamMember[] }

/** Roles come from the spec. An independent verify role adds the implementation engine's `review` unit. */
export function compileUnionTeam(spec: UnionSpec): TeamPlan {
  const t = spec.spec.topology as Teammates;
  if (t.pattern !== 'teammates') throw new Error(`Not a teammates pattern: ${t.pattern}`);
  const engine = Object.keys(unionImplPolicy().roles);
  const roster = t.roles.map(r => `${r.name}×${r.count ?? 1}${r.handoffTo ? `→${r.handoffTo}` : ''}`).join(' ');
  const scope = (spec.spec.scope?.paths ?? []).join(', ') || '.';
  const context = `Shared context — goal: ${spec.spec.goal} | scope: ${scope} | team: ${roster}`;
  const members: TeamMember[] = [];
  for (const r of t.roles) {
    if (!engine.includes(r.name)) throw new Error(`Role not supported by the implementation engine: ${r.name}`);
    const count = Math.max(1, Math.min(r.count ?? 1, spec.spec.budgets.members));
    const kinds = r.name === 'verify' && r.independentOf ? [...Array<string>(count).fill('verify'), 'review'] : Array<string>(count).fill(r.name);
    kinds.forEach((role, i) => members.push({ pool: r.body, role, independentOf: role === 'review' ? r.independentOf : undefined, unit: {
      id: `${spec.metadata.name}:${role}-${i + 1}`, role,
      goal: `${context}\nYour role: ${role}${r.handoffTo ? `; hand off to ${r.handoffTo}` : ''}.` } }));
  }
  return { cell: spec.metadata.cell ?? spec.metadata.name, goal: spec.spec.goal, context, captainPool: t.captain.body, members };
}

const describe = (spec: UnionSpec, pool: string) => {
  const n = spec.spec.bodies[pool]!.needs;
  return `verbs=${n.verbs.join('+')} level=${n.level ?? 'verb-floor'} os=${n.os ?? 'any'} brain=${n.brain ?? 'any'} tools=${(n.tools ?? []).join('+') || 'none'}`;
};
export interface TeamPreflight { ok: boolean; picks: Record<string, BodyPickRow>; missing: string[] }
/** Refuses before launch: every member needs a capable body now; independent roles need a host other than theirs. */
export function preflightUnionTeam(spec: UnionSpec, plan: TeamPlan, manifest: readonly BodyManifestRow[], policy: BodyPickPolicy,
  ledger: readonly BodyPickRow[], now: number, union: UnionMapPolicy = loadUnionMapPolicy()): TeamPreflight {
  const picks: Record<string, BodyPickRow> = {}, missing: string[] = [];
  const ordered = [...plan.members].sort((a, b) => Number(!!a.independentOf) - Number(!!b.independentOf));
  for (const m of ordered) {
    const avoid = m.independentOf ? plan.members.filter(x => x.role === m.independentOf).map(x => picks[x.unit.id]?.host).filter((h): h is string => !!h) : [];
    try { picks[m.unit.id] = pickUnionPoolBody(spec, m.pool, manifest, policy, ledger, now, union, avoid); }
    catch (e) { missing.push(`${m.role} (${m.unit.id}) needs ${describe(spec, m.pool)}${avoid.length ? ' on a host independent of ' + m.independentOf : ''}: ${(e as Error).message}`); }
  }
  return { ok: !missing.length, picks, missing };
}

export interface TeamPorts extends Omit<UnionImplPorts, 'decompose'> {
  manifest(): readonly BodyManifestRow[]; policy: BodyPickPolicy; ledger(): readonly BodyPickRow[];
  /** Persist the reason row before the door opens. */
  picked(row: BodyPickRow, unit: string): void;
}
/** Entry for the controller: preflight → engine, with the door re-checking each member against a fresh manifest. */
export async function runUnionTeam(spec: UnionSpec, root: string, ports: TeamPorts, runId?: string) {
  const plan = compileUnionTeam(spec), union = loadUnionMapPolicy();
  try { validateUnionUnits(plan.members.map(m => m.unit)); }
  catch (e) { return { ok: false as const, launched: false as const, refused: [`Team shape: ${(e as Error).message}`] }; }
  const pre = preflightUnionTeam(spec, plan, ports.manifest(), ports.policy, ports.ledger(), ports.now?.() ?? Date.now(), union);
  if (!pre.ok) return { ok: false as const, launched: false as const, refused: pre.missing };
  const byUnit = new Map(plan.members.map(m => [m.unit.id, m]));
  const door: UnionImplPorts['door'] = { release: (o, l, b) => ports.door.release(o, l, b), open: async (need, brain, start) => {
    const m = byUnit.get(need.units?.[0] ?? '');
    if (!m) return { refused: 'Unknown union member', permanent: true };
    try {
      const own = new Set(Object.entries(pre.picks).filter(([id]) => byUnit.get(id)?.role === m.independentOf).map(([, p]) => p.host));
      const pick = pickUnionPoolBody(spec, m.pool, ports.manifest(), ports.policy, ports.ledger(), ports.now?.() ?? Date.now(), union, [...own]);
      ports.picked(pick, m.unit.id);
    } catch (e) { return { refused: `${m.role} (${m.unit.id}) needs ${describe(spec, m.pool)}: ${(e as Error).message}` }; }
    return ports.door.open(need, brain, start);
  } };
  const result = await runUnionImplementation(root, plan.cell, plan.goal, { ...ports, door, decompose: async () => plan.members.map(m => m.unit) }, runId);
  return { ...result, launched: true as const, refused: [] as string[] };
}

/** Pipeline → graph v2 YAML. Node bodies are `needs`, never a body name; a failing verify loops back with its finding. */
export function compileUnionPipeline(spec: UnionSpec, union: UnionMapPolicy = loadUnionMapPolicy()): { yaml: string; rounds: number; issues: string[] } {
  const t = spec.spec.topology as Pipeline;
  if (t.pattern !== 'pipeline') throw new Error(`Not a pipeline pattern: ${t.pattern}`);
  const rounds = Math.max(0, Math.min(spec.spec.failure.retry, union.limits.retry!.cap));
  const fixers = t.stages.map((s, i) => ({ s, i })).filter(({ s }) => spec.spec.bodies[s.body]!.needs.verbs.includes('make'));
  const target = (i: number) => fixers.filter(f => f.i < i).at(-1)?.s.name ?? t.stages[i - 1]?.name;
  const checks = t.stages.map((s, i) => ({ s, i, back: spec.spec.bodies[s.body]!.needs.verbs.includes('verify') ? target(i) : undefined }));
  const looped = new Set(checks.flatMap(c => c.back ? [c.back, c.s.name] : []));
  const nodes = checks.map(({ s, i }) => {
    const pool = spec.spec.bodies[s.body]!, finding = checks.find(c => c.back === s.name);
    return { id: s.name, type: pool.needs.verbs[0], max_visits: looped.has(s.name) ? rounds + 1 : 1, with: { goal: spec.spec.goal, ...(s.gate ? { gate: s.gate } : {}),
      ...(finding ? { finding: `$${finding.s.name}.result.finding` } : {}),
      needs: { ...pool.needs, level: poolMinLevel(pool, union), only: pool.only?.map(k => union.bodyKinds[k]) }, stage: i } };
  });
  const edges = checks.map(({ s, i, back }) => ({ from: s.name, on: 'outcome', map: { done: t.stages[i + 1]?.name ?? 'done', failed: back ?? 'failed' } }));
  const doc = { apiVersion: 'elanous.dev/graph/v2', graph: { id: spec.metadata.name, version: '1.0.0', layer: 'flow', purpose: spec.spec.goal },
    entry: t.stages[0]!.name, nodes, edges, terminal: ['done', 'failed'] };
  const yaml = stringify(doc);
  return { yaml, rounds, issues: validateGraphV2AgainstSchema(yaml, loadGraphV2Schema()).issues.map(i => `${i.path}: ${i.message}`) };
}
