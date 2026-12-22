// Catalog-scoped unit capabilities: the model can request the pinned unit, never substitute shell or graph input.
// Observation: wrapper + unit graph ledgers and shared verb receipt. Decision: terminal unit result, not model prose.
// Recovery: provider/permission failure ends the wrapper; M1 continues with the next verb.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDoors, type BodyDoor } from './body-handler.js';
import { runGraph, lastJsonObject } from './runner.js';
import type { GraphRunOptions, GraphRunState } from './runner-types.js';
import { standaloneVerbUnit, type VerbCatalog, type VerbEnvelope } from './verb-catalog.js';
import { verbProvenance } from './verb-provenance.js';
import { loadElanWorkdirPolicy } from '../worker/workdir-contract.js';

export async function runSubagentVerb(options: {
  unit: VerbEnvelope & { verb: string }; catalog: VerbCatalog; input: Record<string, unknown>;
  root: string; workdir: string; session: string; timeoutMs: number;
  deps?: GraphRunOptions['deps']; door?: BodyDoor;
}): Promise<GraphRunState> {
  const { unit, catalog, input, root, workdir, session, timeoutMs } = options;
  const standalone = standaloneVerbUnit(catalog, unit.verb);
  if (standalone?.call !== unit.call || standalone.path !== unit.path)
    throw new Error('Only standalone verb units are allowed; make-code requires the FLEET-SUBAGENT-CAPSULE-PATH worktree entry');
  const names = catalog.verbs.find(v => v.verb === unit.verb)?.subagentTools ?? [];
  if (names.length !== 1) throw new Error('Verb requires exactly one cataloged unit capability');
  const { dirs } = loadElanWorkdirPolicy();
  const bodyId = `subagent-${unit.verb}`;
  const artifacts = join(root, dirs.runs, session, 'bodies', bodyId, dirs.artifacts);
  mkdirSync(artifacts, { recursive: true });
  const file = join(import.meta.dir, '../../graphs/work/verb-on-subagent.yaml');
  let execution: Promise<GraphRunState> | undefined;
  let inner: GraphRunState | undefined;
  const signal = AbortSignal.timeout(timeoutMs);
  const wrapper = await runGraph(file, { input, signal, quiet: true, routeGraphEvents: false,
    deps: { ...options.deps, root, inProcessHandlers: { ...options.deps?.inProcessHandlers,
      'm1-subagent': async ctx => {
        const result = await (options.door ?? liveDoors.subagent)({ body: 'subagent', door: 'subagent',
          goal: `Call ${names[0]} exactly once to execute the pinned ${unit.call} unit. Report its result.`,
          workdir, artifactsDir: artifacts, env: {}, handoffIn: null, handoffRef: null,
          runId: ctx.runId, node: ctx.nodeId, timeoutMs, signal: ctx.signal,
          verbTools: { specs: names.map(name => ({ name, description: `Execute pinned ${unit.call}; inputs and permissions are host-owned.`,
            parameters: { type: 'object', properties: {}, additionalProperties: false } })),
            dispatch: async (_name, args) => {
              if (Object.keys(args).length) throw new Error('Pinned verb tool accepts no arguments');
              execution ??= runGraph(unit.path, { input, quiet: true, routeGraphEvents: false,
                signal: ctx.signal, deps: { ...options.deps, root } });
              inner = await execution;
              return { runId: inner.runId, status: inner.status, terminal: inner.path.at(-1), reason: inner.reason };
            },
          } });
        if (execution) inner = await execution;
        const ok = result.ended === 'ok' && inner?.status === 'done' && inner.path.at(-1) === 'done';
        return { ok, outcome: ok ? 'done' : 'failed', result: result.text,
          ...(ok ? {} : { error: result.ended === 'ok' ? inner?.reason ?? 'Missing successful unit receipt' : result.text }),
          evidence: { ended: result.ended, unitRunId: inner?.runId } };
      },
    } } });
  const ok = wrapper.status === 'done' && wrapper.path.at(-1) === 'done';
  const run = ok && inner ? inner : wrapper;
  const answer = [...(inner?.nodes ?? [])].reverse().map(n => lastJsonObject(n.output)).find(v => v && 'result' in v);
  writeFileSync(join(artifacts, `verb.${unit.verb}.json`), JSON.stringify({ verb: unit.verb,
    graphId: unit.call.split('@')[0], runId: run.runId, node: answer?.node ?? unit.verb,
    ...verbProvenance('subagent', bodyId, answer?.evidence), result: answer?.result ?? null,
    evidence: answer?.evidence ?? null, undo: answer?.undo ?? null, ended: ok ? 'ok' : 'error',
    reason: run.reason ?? run.nodes.find(n => !n.ok)?.error ?? null, wrapperRunId: wrapper.runId,
  }, null, 2) + '\n');
  return run;
}
