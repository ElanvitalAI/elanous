/**
 * HOST-RECOVERED-TRIGGER — GUARDIAN's reaction to a host coming back as graph nodes (graphs/triggers/host-liveness-recovered.yaml).
 *   bun graphs/loop-agents/guardian/nodes/host-recovered.ts react    # code: host.recovered → waiting experiments start ⊕ control line
 *   bun graphs/loop-agents/guardian/nodes/host-recovered.ts verify   # judge: last.json this run · no failed launch · lines posted
 * The steps live in src/kit/host-liveness/recovered-graph.ts.
 */
import { effectiveInstanceRoot } from '../../../../src/instance/resolve.js';
import type { ReactDeps } from '../../../../src/kit/host-liveness/recovered.js';
import { liveReactDeps, reactStep, verifyStep } from '../../../../src/kit/host-liveness/recovered-graph.js';

/** One node step (the recipe's argv[2]) · `deps` = the live deps with boundaries replaced (sims) · absent = live. */
export function runNodeStep(step: string, root: string, o: { ledgerPath?: string; deps?: (live: ReactDeps) => ReactDeps } = {}): Record<string, unknown> {
  const live = () => liveReactDeps(root, new Date(), o.ledgerPath ? { ledgerPath: o.ledgerPath } : {});
  if (step === 'react') return reactStep(root, o.deps ? o.deps(live()) : live());
  if (step === 'verify') return verifyStep(root, Date.now() - 10 * 60_000);
  return { outcome: 'error', error: `unknown step ${step} (react · verify)` };
}

if (import.meta.main) {
  try { console.log(JSON.stringify(runNodeStep(process.argv[2] ?? '', effectiveInstanceRoot()))); }
  catch (e) { console.log(JSON.stringify({ outcome: 'error', error: String((e as Error).message).slice(0, 300) })); }
}
