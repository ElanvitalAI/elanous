// SIM-WORLD toolbatch · ONE-DISPATCH-* (WORKER-UNIFY §2-4 · ONE-TOOL-DISPATCH): the Next TUI REPL, the skills runner and
// the continuation runner reach a tool through the ONE ToolRuntime registry door — same handler for the same name, the
// same unknown-tool answer, and the dispatch hook (door audit ⊕ dispatchToolByName guardian/verifier) once per call.
// Real parts: buildReplTools · dispatchSkillToolThroughRegistry · buildContinuationAgentTools · the registry. The only
// fake is the tool itself (a registered ToolRuntime that counts its runs). The classic dashboard is retired (delete-only)
// and is not a surface here.
import { debug } from '../../../debug/log.js';
import { buildContinuationAgentTools } from '../../../dispatch/continuation-turn-runner.js';
import { buildReplTools } from '../../../repl/index.js';
import { dispatchSkillToolThroughRegistry } from '../../../skills/runner.js';
import { _unregisterToolRuntimeForTest, registerToolRuntime } from '../../../tool-runtime/registry.js';
import type { ToolRunResult, ToolRuntime } from '../../../tool-runtime/types.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type Outcome = SimWorldScenarioOutcome;
const fail = (reason: string, diff: unknown): Outcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

type Surface = 'repl' | 'skills' | 'continuation';
const SURFACES: readonly Surface[] = ['repl', 'skills', 'continuation'];

/** A registered tool that records who ran it (surface from the runtime ctx). */
function echoRuntime(id: string, runs: { surface: string; args: unknown }[]): ToolRuntime<Record<string, unknown>, ToolRunResult> {
  return {
    id,
    spec: { name: id, description: 'sim echo', input_schema: { type: 'object', properties: { v: { type: 'string' } } } } as never,
    surfaces: ['tui', 'skill', 'chat'],
    async run(req, ctx) { runs.push({ surface: String(ctx.surface), args: req }); return { ok: true, output: `echo:${String(req.v ?? '')}`, handler: id } as ToolRunResult; },
  };
}

/** Call `name` from one surface; returns the result and the audit lines (`tool-runtime.dispatch invoked`) it left. */
async function callFrom(surface: Surface, name: string, args: Record<string, unknown>, ctx: SimWorldScenarioContext) {
  const lines: Record<string, unknown>[] = [];
  const original = debug.log;
  (debug as { log: typeof debug.log }).log = ((category: string, event: string, data?: Record<string, unknown>) => {
    if (category === 'tool-runtime.dispatch' && event === 'invoked' && data?.requested === name) lines.push(data);
  }) as typeof debug.log;
  try {
    let result: unknown;
    if (surface === 'repl') result = await buildReplTools({ nextTui: true, sessionId: `one-dispatch-${ctx.engine}-s${ctx.seed}` }).dispatch(name, args);
    else if (surface === 'skills') result = await dispatchSkillToolThroughRegistry({ table: new Map(), name, args, exposedToolNames: [name.startsWith('SimOneDispatch') ? name : 'Read', 'Read'] });
    else result = await buildContinuationAgentTools().dispatch(name, args);
    return { result, lines };
  } finally { (debug as { log: typeof debug.log }).log = original; }
}

async function sameHandler(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const id = `SimOneDispatchEcho${ctx.seed}${ctx.engine === 'graph' ? 'G' : 'L'}`;
  const runs: { surface: string; args: unknown }[] = [];
  registerToolRuntime(echoRuntime(id, runs) as never);
  try {
    const out: Record<string, unknown> = {};
    for (const surface of SURFACES) out[surface] = (await callFrom(surface, id, { v: surface }, ctx)).result;
    const handlers = SURFACES.map((s) => (out[s] as { handler?: string })?.handler);
    if (handlers.some((h) => h !== id)) return fail('same name reached different handlers', out);
    if (runs.map((r) => r.surface).join(',') !== 'tui,skill,chat') return fail('runtime surface not stamped per caller', runs);
    return { ok: true };
  } finally { _unregisterToolRuntimeForTest(id); }
}

async function unknownSameError(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const name = `NoSuchTool_${ctx.seed}_${ctx.engine}`;
  const out: Record<string, { error?: string; code?: string; tool?: string }> = {};
  for (const surface of SURFACES) out[surface] = (await callFrom(surface, name, {}, ctx)).result as never;
  for (const surface of SURFACES) {
    const r = out[surface]!;
    if (r.code !== 'UNKNOWN_TOOL' || r.tool !== name || !new RegExp(`^Tool '${name}' not available in `).test(r.error ?? ''))
      return fail(`unknown tool answer differs on ${surface}`, out);
  }
  return { ok: true };
}

async function hookOnce(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const id = `SimOneDispatchHook${ctx.seed}${ctx.engine === 'graph' ? 'G' : 'L'}`;
  const runs: { surface: string; args: unknown }[] = [];
  registerToolRuntime(echoRuntime(id, runs) as never);
  try {
    for (const surface of SURFACES) {
      const before = runs.length;
      const { lines } = await callFrom(surface, id, { v: 'x' }, ctx);
      if (lines.length !== 1) return fail(`dispatch hook ran ${lines.length}× on ${surface}`, lines);
      if (runs.length - before !== 1) return fail(`tool ran ${runs.length - before}× on ${surface}`, runs);
    }
    // An unknown name: one audit line too, and nothing runs.
    const before = runs.length;
    const { lines, result } = await callFrom('continuation', `NoSuchHook_${ctx.seed}`, {}, ctx);
    if (lines.length !== 1 || runs.length !== before || (result as { code?: string })?.code !== 'UNKNOWN_TOOL')
      return fail('unknown call not answered once', { lines, result });
    return { ok: true };
  } finally { _unregisterToolRuntimeForTest(id); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'ONE-DISPATCH-SAME-HANDLER', title: 'same tool name via REPL · skills · continuation → the same registered handler', run: sameHandler },
  { id: 'ONE-DISPATCH-UNKNOWN', title: 'an unknown tool → the same UNKNOWN_TOOL answer on every surface', run: unknownSameError },
  { id: 'ONE-DISPATCH-HOOK-ONCE', title: 'the dispatch hook (door audit ⊕ runtime) runs once per call on every surface', run: hookOnce },
];
