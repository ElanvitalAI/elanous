// QUALITY-ONE-SUBGRAPH. S: a graph that builds code measures its result in its own way, or not at all. C: each had its own checks, side by side nowhere,
// and nothing said when one of them could not be measured. Q: how do all of them measure the same things and say one thing?
// A: one subgraph (graphs/units/quality.yaml, quality@1) that every code-building graph includes with its own ports, and one verdict.
// Observe = one row per step in the result · judge = good | repair | unmeasured · recover = `repair` becomes a repair goal, an unmeasured step is named.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { InProcessHandler, InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import { QUALITY_STEPS, type QualityExit, type QualityResult, type QualityStep, type StepRead } from './result.js';

export { QUALITY_STEPS, type QualityExit, type QualityResult, type QualityStep, type StepRead };
export interface QualityAsk { readonly head: string; readonly base: string }

type May<T> = T | Promise<T>;
/** One port per step. A port that throws, or says something that is no `StepRead`, is an unmeasured step: nothing else is held. */
export type QualityPorts = { readonly [S in QualityStep]: (ask: QualityAsk) => May<StepRead> };

const SHA = /^[0-9a-f]{40}$/u;
const asked = (input: unknown): QualityAsk | null => {
  const a = input as Partial<QualityAsk> | undefined;
  return a && typeof a.head === 'string' && typeof a.base === 'string' && SHA.test(a.head) && SHA.test(a.base) ? { head: a.head, base: a.base } : null;
};
const unmeasured = (why: string): StepRead => ({ status: 'unmeasured', why: why.slice(0, 200) });
const valid = (r: unknown): r is StepRead => {
  const s = r as StepRead | undefined;
  return !!s && ['good', 'bad', 'unmeasured'].includes(s.status) && typeof s.why === 'string' && (s.n === undefined || (Number.isSafeInteger(s.n) && s.n >= 0));
};

/** One verdict from the four steps. Pure. */
export function judgeQuality(steps: Readonly<Record<QualityStep, StepRead>>): QualityResult {
  const gone = QUALITY_STEPS.filter(s => steps[s].status === 'unmeasured'), bad = QUALITY_STEPS.filter(s => steps[s].status === 'bad');
  if (bad.length) return { verdict: 'repair', steps, unmeasured: gone, why: bad.map(s => `${s}: ${steps[s].why}`).join(' · ') };
  if (gone.length === QUALITY_STEPS.length) return { verdict: 'unmeasured', steps, unmeasured: gone, why: 'no step could be measured' };
  return { verdict: 'good', steps, unmeasured: gone, why: gone.length ? `good, but not measured: ${gone.join(', ')}` : 'every step is good' };
}

/** The handlers of quality@1 for one graph: `runGraph(graph, { deps: { root, inProcessHandlers: { ...own, ...qualityHandlers(ports) } } })`. */
export function qualityHandlers(ports: QualityPorts): InProcessHandlerRegistry {
  const step = (name: QualityStep): InProcessHandler => async ctx => {
    const ask = asked(ctx.input);
    let read: StepRead;
    if (!ask) read = unmeasured('the caller did not give head and base as commits');
    else try { const got = await ports[name](ask); read = valid(got) ? got : unmeasured('the step answered with something that is no reading'); } catch (e) { read = unmeasured(String(e)); }
    // Always `ok`: an unmeasured step must not fail the join and hold the others.
    return { ok: true, outcome: 'ok', result: read as unknown as Record<string, unknown>, evidence: { step: name } };
  };
  return {
    'quality-look': async ctx => ({ ok: true, outcome: 'ok', result: { valid: asked(ctx.input) !== null }, evidence: {} }),
    'quality-findings': step('findings'), 'quality-tested': step('tested'), 'quality-breaks': step('breaks'), 'quality-unsteady': step('unsteady'),
    'quality-verdict': async ctx => {
      const said = (n: QualityStep) => (ctx.outputs[n] as { result?: unknown } | undefined)?.result;
      const steps = Object.fromEntries(QUALITY_STEPS.map(n => [n, valid(said(n)) ? said(n) as StepRead : unmeasured('this step did not report')])) as Record<QualityStep, StepRead>;
      const result = judgeQuality(steps);
      return { ok: true, outcome: result.verdict, result: result as unknown as Record<string, unknown>, evidence: { unmeasured: result.unmeasured } };
    },
  };
}

/** Of a graph that includes the unit without saying how to measure: nothing is measured, and the verdict says so. */
export const unboundQuality: InProcessHandlerRegistry = qualityHandlers(Object.fromEntries(QUALITY_STEPS.map(s => [s, () => unmeasured('this graph has not said how to measure')])) as unknown as QualityPorts);

// ── the check: a graph that builds code includes quality@1 ──

/** A node that writes code: the implement handlers of the flows, or the implement unit. */
const BUILDS = /^(?:handler:)?(?:[a-z]+-)*implement(?:-stage)?$/u, CALLS_BUILD = /^implement@/u, CALLS_QUALITY = /^quality@/u;
interface Node { readonly recipe?: unknown; readonly call?: unknown }
/** Graph files (flow layer: not under `units/`, not a unit) that build code and have no `call: quality@…` node. Paths are relative to `graphsDir`. */
export function codeBuildingWithoutQuality(graphsDir: string): string[] {
  const out: string[] = [], walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), rel = relative(graphsDir, path);
      if (statSync(path).isDirectory()) { if (name !== 'units' && name !== 'catalog' && name !== '_schema') walk(path); continue; }
      if (!name.endsWith('.yaml') || /(^|\/)recipes\.yaml$/u.test(rel)) continue;
      let doc: { layer?: unknown; unit?: unknown; nodes?: unknown } | null;
      const text = readFileSync(path, 'utf8');
      if (!text.includes('implement')) continue;   // cheap: only those can build code
      try { doc = parseYaml(text) as typeof doc; } catch { continue; }
      if (!doc || typeof doc !== 'object' || doc.unit !== undefined || doc.layer === 'unit' || !Array.isArray(doc.nodes)) continue;
      const nodes = doc.nodes as Node[], builds = nodes.some(n => typeof n?.recipe === 'string' && BUILDS.test(n.recipe) || typeof n?.call === 'string' && CALLS_BUILD.test(n.call));
      if (builds && !nodes.some(n => typeof n?.call === 'string' && CALLS_QUALITY.test(n.call))) out.push(rel);
    }
  };
  walk(graphsDir);
  return out;
}
