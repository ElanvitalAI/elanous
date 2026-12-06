/**
 * HOST-CHANGE-RECORD — GUARDIAN's reaction to machine changes as graph nodes (graphs/triggers/host-change-react.yaml).
 *   bun graphs/loop-agents/guardian/nodes/host-change.ts react    # code: every pending change → cognition ⊕ registry write ⊕ meter row
 *   bun graphs/loop-agents/guardian/nodes/host-change.ts verify   # judge: last.json written this run · no failed reaction · none pending
 * The steps live in src/resource-ledger/host-change-graph.ts.
 */
import { effectiveInstanceRoot } from '../../../../src/instance/resolve.js';
import { reactStep, verifyStep } from '../../../../src/resource-ledger/host-change-graph.js';

if (import.meta.main) {
  const root = effectiveInstanceRoot();
  const step = process.argv[2] ?? '';
  try {
    const out = step === 'react' ? reactStep(root) : step === 'verify' ? verifyStep(root, Date.now() - 10 * 60_000) : { outcome: 'error', error: `unknown step ${step} (react · verify)` };
    console.log(JSON.stringify(out));
  } catch (e) { console.log(JSON.stringify({ outcome: 'error', error: String((e as Error).message).slice(0, 300) })); }
}
