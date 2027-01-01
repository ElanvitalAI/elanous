// UNION-SPEC §4/§5 teammates + pipeline adapters. Observation = picked rows + refusal reasons + graph nodes;
// judgment = validated spec, union-spec policy and a fresh capability manifest; recovery = refusal before launch,
// bounded loop-back rounds, engine retries. Pure functions: the controller calls them, nothing here starts a process.
import { stringify } from 'yaml';
import { answerLanguage } from './answer-language.js';
import { readStageVerdict, stageVerdictPrompt, stageVerdictRetry } from './stage-verdict.js';
import { loadGraphV2Schema, validateGraphV2AgainstSchema } from '../../graph-v2/schema.js';
import { unionImplPolicy, runUnionImplementation, validateUnionUnits, type UnionImplPorts } from '../elan-organ/union-impl.js';
import type { LiveUnit } from '../elan-organ/live.js';
import type { BodyManifestRow, BodyPickPolicy, BodyPickRow } from '../../worker/body-picker.js';
import type { SubagentEnvelope } from '../../worker/subagent-scale-out.js';
import { loadUnionMapPolicy, pickUnionPoolBody, poolMinLevel, type UnionLaunchPort, type UnionMapPolicy } from './map-reduce.js';
import type { UnionSpec } from './types.js';
import { longMaterial } from './long-material.js';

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
  // The weave template already writes this run's stage record, so the runner must not open a second one.
  const result = await runUnionImplementation(root, plan.cell, plan.goal, { ...ports, door, decompose: async () => plan.members.map(m => m.unit), stage: ports.stage ?? (async () => {}) }, runId);
  return { ...result, launched: true as const, refused: [] as string[] };
}

/** Pipeline → graph v2 YAML. Node bodies are `needs`, never a body name; a failing verify loops back with its finding. */
function pipelineStages(spec: UnionSpec, union: UnionMapPolicy) {
  const t = spec.spec.topology as Pipeline;
  if (t.pattern !== 'pipeline') throw new Error(`Not a pipeline pattern: ${t.pattern}`);
  const rounds = Math.max(0, Math.min(spec.spec.failure.retry, union.limits.retry!.cap));
  const fixers = t.stages.map((s, i) => ({ s, i })).filter(({ s }) => spec.spec.bodies[s.body]!.needs.verbs.includes('make'));
  const target = (i: number) => fixers.filter(f => f.i < i).at(-1)?.i ?? (i > 0 ? i - 1 : undefined);
  const checks = t.stages.map((s, i) => ({ s, i, backIndex: spec.spec.bodies[s.body]!.needs.verbs.includes('verify') ? target(i) : undefined }));
  const looped = new Set(checks.flatMap(c => c.backIndex !== undefined ? [c.backIndex, c.i] : []));
  return { t, rounds, checks, looped };
}

export function compileUnionPipeline(spec: UnionSpec, union: UnionMapPolicy = loadUnionMapPolicy()): { yaml: string; rounds: number; issues: string[] } {
  const { t, rounds, checks, looped } = pipelineStages(spec, union);
  const nodes = checks.map(({ s, i }) => {
    const pool = spec.spec.bodies[s.body]!, finding = checks.find(c => c.backIndex === i);
    return { id: s.name, type: pool.needs.verbs[0], max_visits: looped.has(i) ? rounds + 1 : 1, with: { goal: spec.spec.goal, ...(s.gate ? { gate: s.gate } : {}),
      ...(finding ? { finding: `$${finding.s.name}.result.finding` } : {}),
      needs: { ...pool.needs, level: poolMinLevel(pool, union), only: pool.only?.map(k => union.bodyKinds[k]) }, stage: i } };
  });
  const edges = checks.map(({ s, i, backIndex }) => ({ from: s.name, on: 'outcome', map: { done: t.stages[i + 1]?.name ?? 'done', failed: backIndex !== undefined ? t.stages[backIndex]!.name : 'failed' } }));
  const doc = { apiVersion: 'elanous.dev/graph/v2', graph: { id: spec.metadata.name, version: '1.0.0', layer: 'flow', purpose: spec.spec.goal },
    entry: t.stages[0]!.name, nodes, edges, terminal: ['done', 'failed'] };
  const yaml = stringify(doc);
  return { yaml, rounds, issues: validateGraphV2AgainstSchema(yaml, loadGraphV2Schema()).issues.map(i => `${i.path}: ${i.message}`) };
}

/** Execute a validated pipeline spec stage-by-stage through UnionLaunchPort with bounded verify-to-make loop-backs. */
export async function runUnionPipeline(spec: UnionSpec, port: UnionLaunchPort, options: { signal?: AbortSignal; question?: string; materialDirectory?: string; passed?: import('./run.js').PatternPorts['passed'] } = {}) {
  const union = loadUnionMapPolicy();
  const compiled = compileUnionPipeline(spec, union);
  if (compiled.issues.length) throw new Error(`Invalid union pipeline: ${compiled.issues.join('; ')}`);
  const { t, rounds, checks, looped } = pipelineStages(spec, union);
  const visits = new Array<number>(t.stages.length).fill(0);
  const maxVisits = (i: number) => looped.has(i) ? rounds + 1 : 1;
  const outputs: Record<string, string> = {}, failed: string[] = [];
  let idx = 0, finding: string | undefined;
  while (idx < t.stages.length) {
    const stage = t.stages[idx]!, check = checks[idx]!;
    if (options.signal?.aborted) return { outcome: 'failed' as const, outputs, failed: [...failed, `${spec.metadata.name}:${stage.name}`], reason: 'aborted' };
    if (visits[idx]! >= maxVisits(idx)) return { outcome: 'failed' as const, outputs, failed, reason: `Max visits exceeded at ${stage.name}` };
    visits[idx]! += 1;
    const taskId = `${spec.metadata.name}:${stage.name}#${visits[idx]}`;
    let pick: BodyPickRow | undefined;
    try {
      if (!port.launchPool) {
        pick = pickUnionPoolBody(spec, stage.body, port.manifest(), port.policy, port.ledger(), port.now(), union);
        port.picked(pick, taskId);
      }
      const pool = spec.spec.bodies[stage.body]!;
      const isVerify = pool.needs.verbs.includes('verify');
      const requireVerdict = isVerify && rounds > 0;
      const env: SubagentEnvelope = {
        taskId,
        description: `${spec.spec.goal} · ${stage.name}`,
        prompt: `${spec.spec.goal}\nYour stage: ${stage.name}${longMaterial(outputs, `${stage.name} ${stage.gate ?? ''}`, options.materialDirectory, (pool.needs.tools ?? []).some(tool => /^(read|readfile|read_file)$/i.test(tool)))}${finding ? `\nFinding: ${finding}` : ''}${stage.gate ? `\nGate: ${stage.gate}` : ''}${requireVerdict ? `\n${stageVerdictPrompt}` : ''}\n\n${answerLanguage(options.question ?? spec.spec.goal)}`,
        subagentType: pool.needs.verbs[0] ?? stage.name,
        depth: 0,
      };
      const launch = (task: SubagentEnvelope) => port.launchPool ? port.launchPool(stage.body, task, options.signal, stage.name) : port.launch(pick!, task, options.signal);
      const launchUntilCancelled = async (task: SubagentEnvelope): Promise<Awaited<ReturnType<typeof launch>>> => {
        if (!options.signal) return launch(task);
        let onAbort: (() => void) | undefined;
        const cancelled = new Promise<Awaited<ReturnType<typeof launch>>>(resolve => {
          onAbort = () => resolve({ ok: false, output: 'aborted' });
          options.signal!.addEventListener('abort', onAbort, { once: true });
          if (options.signal!.aborted) onAbort();
        });
        try { return await Promise.race([launch(task), cancelled]); }
        finally { if (onAbort) options.signal!.removeEventListener('abort', onAbort); }
      };
      let result = await launchUntilCancelled(env);
      if (result.ok && isVerify) {
        let verdict = readStageVerdict(result.output);
        if (requireVerdict && !verdict && !options.signal?.aborted) {
          result = await launchUntilCancelled({ ...env, taskId: `${taskId}:verdict`, prompt: `${env.prompt}\nPrevious answer (data): ${JSON.stringify(result.output)}\n${stageVerdictRetry}` });
          if (result.ok) verdict = readStageVerdict(result.output);
        }
        if (requireVerdict && result.ok && !verdict) {
          failed.push(taskId);
          return { outcome: 'failed' as const, outputs, failed, reason: `Stage ${stage.name}: not checked (no usable verdict)` };
        }
        if (result.ok && verdict && !verdict.pass) result = { ...result, ok: false, output: verdict.finding };
      }
      if (result.ok) {
        outputs[stage.name] = result.output;
        finding = undefined;
        idx += 1;
        if (t.stages[idx]) options.passed?.('handed-over', stage.name, t.stages[idx]!.name, stage.name);
      } else {
        failed.push(taskId);
        if (check.backIndex !== undefined && visits[check.backIndex]! < maxVisits(check.backIndex)) {
          finding = result.output;
          idx = check.backIndex;
          options.passed?.('sent-back', stage.name, t.stages[idx]!.name, stage.gate ?? stage.name);
        } else {
          return { outcome: 'failed' as const, outputs, failed, reason: result.output || `Stage ${stage.name} failed` };
        }
      }
    } catch (e) {
      failed.push(taskId);
      return { outcome: 'failed' as const, outputs, failed, reason: String(e) };
    } finally {
      if (pick) await port.release(taskId);
    }
  }
  return { outcome: 'done' as const, outputs, failed };
}
