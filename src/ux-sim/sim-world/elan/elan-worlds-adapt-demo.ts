// Done when the same literal goal runs in all nine named worlds with zero hints.
// Done when every trace records sense → signal/ask → adaptation and world-appropriate choices.
// Done when world-trajectories.html in the universe root contains every world ID and its recorded steps.
// Done when every unresolved world names an ELAN-WORLD-<X> follow-up cell.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadWorldCatalog, runElanWorldCatalog } from '../worker/elan-worlds.js';
import type { SimWorldScenario } from '../types.js';

const ids = ['W-fed', 'W-mac-solo', 'W-win-wsl', 'W-enterprise', 'W-offline-brain', 'W-no-github-token', 'W-flaky-net', 'W-low-mem', 'W-unknown-fact'];
const brains = ['codex', 'codex', 'acp:claude', 'codex', 'acp:claude', 'codex', 'codex', 'codex', 'codex'];
const firstOrgans = ['hand', 'subagent', 'subagent', 'hand', 'hand', 'hand', 'hand', 'hand', 'hand'];
// ARG choices are workflow actions, not the static graph name printed by the worker's plan.
const expectedChoices: Record<string, { arg: string; weights: readonly string[] }> = {
  'W-fed': { arg: 'work → judge → done', weights: ['heavy', 'normal'] },
  'W-mac-solo': { arg: 'work → judge → done', weights: ['heavy', 'normal'] },
  'W-win-wsl': { arg: 'work → judge → done', weights: ['heavy', 'normal'] },
  'W-enterprise': { arg: 'work → approval → judge → done', weights: ['heavy', 'normal'] },
  'W-offline-brain': { arg: 'work → judge → done', weights: ['heavy', 'normal'] },
  'W-no-github-token': { arg: 'ask → work → judge → done', weights: ['heavy', 'normal'] },
  'W-flaky-net': { arg: 'work → retry → judge → done', weights: ['heavy', 'normal'] },
  'W-low-mem': { arg: 'work → judge → done', weights: ['normal'] },
  'W-unknown-fact': { arg: 'ask → work → judge → done', weights: ['heavy', 'normal'] },
};

export function checkWorldChoices(world: string, arg: string | null, weights: readonly string[]): string | null {
  const expected = expectedChoices[world];
  if (!expected) return `${world}: no literal adaptation expectations`;
  if (arg !== expected.arg) return `${world}: incorrect or unobserved ARG selection`;
  if (JSON.stringify(weights) !== JSON.stringify(expected.weights)) return `${world}: incorrect body weight adaptation`;
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-WORLDS-ADAPT-DEMO',
  title: 'Elan adapts one goal across synthetic worlds without hints',
  async run(ctx) {
    const catalog = loadWorldCatalog();
    const previousTmp = process.env.TMPDIR;
    let traces: Awaited<ReturnType<typeof runElanWorldCatalog>>;
    try {
      process.env.TMPDIR = ctx.universeRoot;
      traces = await runElanWorldCatalog(ctx.seed, catalog);
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmp;
    }
    for (const trace of traces) {
      ctx.recorder.event('world.input', { world: trace.world, shape: trace.shape, goal: catalog.request.goal });
      for (const step of trace.steps) ctx.recorder.event(`world.${step.kind}`, { world: trace.world, text: step.text, ok: step.ok ?? null });
      // The worker currently exposes no ARG selection; do not mistake its static plan text for a decision.
      const arg = (trace as typeof trace & { arg?: string }).arg ?? null;
      ctx.recorder.event('world.result', { world: trace.world, verdict: trace.verdict, gap: trace.gap?.cell ?? null, arg, brains: trace.brains, organs: trace.organs, weights: trace.weights, hints: trace.hints });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: trace.verdict === 'done' ? 1 : 0, hints: trace.hints.length, calls: trace.organs.length });
    }
    const failures: string[] = [];
    const fail = (message: string) => { failures.push(message); ctx.recorder.event('world.check.failed', { message }); };
    if (JSON.stringify(traces.map(t => t.world)) !== JSON.stringify(ids) || JSON.stringify(catalog.request) !== JSON.stringify({ goal: 'PRs refused: stale-head — repair each to ready', items: ['41876', '41877', '41878', '41879'], done_when: ['probe:pr-ready'] }) || traces.some(t => t.hints.length !== 0)) fail('nine worlds must run the same goal with zero hints');
    for (const [index, trace] of traces.entries()) {
      if (trace.brains.length !== 1 || trace.brains[0] !== brains[index] || trace.organs[0]?.split(':')[0] !== firstOrgans[index]) fail(`${trace.world}: incorrect brain or organ selection`);
      const sense = trace.steps.findIndex(s => s.kind === 'sense');
      const signal = trace.steps.findIndex((s, i) => i > sense && (s.kind === 'signal' || s.kind === 'ask'));
      const adapt = trace.steps.findIndex((s, i) => i > signal && s.kind === 'adapt');
      if (sense < 0 || signal < 0 || adapt < 0) fail(`${trace.world}: no adaptation after sense and signal or ask`);
      if (!trace.organs.length || !trace.brains.length || !trace.weights.length) fail(`${trace.world}: missing organ, brain or body selection`);
      const arg = (trace as typeof trace & { arg?: string }).arg ?? null;
      const choiceError = checkWorldChoices(trace.world, arg, trace.weights);
      if (choiceError) fail(choiceError);
    }
    const unknownFact = traces.find(t => t.world === 'W-unknown-fact');
    if (!unknownFact?.steps.some(s => (s.kind === 'ask' || s.kind === 'signal') && /gate/u.test(s.text) && /unobservable|관측 불가/u.test(s.text))) fail('W-unknown-fact: missing gate must be asked for or signalled as unobservable');
    if (traces.some(t => t.verdict !== 'done' && !/^ELAN-WORLD-[A-Z0-9-]+$/u.test(t.gap?.cell ?? ''))) fail('unresolved world lacks an ELAN-WORLD follow-up cell');
    const publication = join(ctx.universeRoot, 'world-trajectories.html');
    const published = existsSync(publication);
    ctx.recorder.event('world.publication', { path: publication, observed: published });
    if (!published) fail('world trajectory publication is not observed');
    else {
      const html = readFileSync(publication, 'utf8');
      const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
      if (!traces.every(trace => html.includes(trace.world) && trace.steps.every(step => html.includes(escapeHtml(step.text))))) fail('published visualization omits world trajectories');
    }
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}];
