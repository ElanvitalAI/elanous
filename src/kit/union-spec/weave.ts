// Run the shipped pattern unit over the same engine as a Union document. The
// launch port is supplied by the host, never deserialized from graph input.
import { join } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import { runUnionMap, type UnionLaunchPort } from './map-reduce.js';
import type { UnionSpec } from './types.js';

export async function runUnionWeave(spec: UnionSpec, root: string, port: UnionLaunchPort,
  options: { resolved?: { items?: unknown[]; groups?: unknown[] }; signal?: AbortSignal } = {}) {
  const pattern = spec.spec.topology.pattern;
  if (pattern !== 'map-reduce' && pattern !== 'race' && pattern !== 'vote')
    throw new Error(`Unsupported Union weave pattern: ${pattern}`);
  const path = join(import.meta.dir, '../../../graphs/unions/templates/weave', `${pattern}.yaml`);
  return runGraph(path, { quiet: true, deps: { root, inProcessHandlers: {
    'union-pattern': async () => {
      try {
        const result = await runUnionMap(spec, port, options);
        return { ok: true, outcome: result.cancelled ? 'cancelled' : result.reduction.outcome, result,
          evidence: { pattern, failed: result.reduction.failed } };
      } catch (e) {
        return { ok: true, outcome: 'failed', result: { reason: String(e) }, evidence: { pattern } };
      }
    },
  } } });
}
