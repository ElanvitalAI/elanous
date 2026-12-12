// Synthetic weave and ARG append events for WEAVE-FREEZE-APPEND proofs (ops-synthetic).
import { weaveIdOf, type WeaveAppendEvent } from './weave-freeze.js';

export const freezeWeave = `# daily digest weave (canon)
apiVersion: elanous.dev/graph/v2
graph: { id: digest, version: 1.0.0, layer: flow, purpose: digest }
entry: fetch
nodes:
  - { id: fetch, type: gate }
  - { id: summarize, type: gate }
  - { id: publish, type: gate }
edges:
  - { from: fetch, to: summarize }
  - { from: summarize, to: publish }
  - { from: publish, to: done }
terminal: [done, failed]
`;

// The id is read from the synthetic weave itself (no feature id literal in src).
const weaveId = (): string => weaveIdOf(freezeWeave);
let seq = 0;
const base = (reason: string) => ({ seq: ++seq, ts: '2026-12-12T00:00:00.000Z', decider: 'loop:digest-keeper@1', reason });

/** A supervisor inserts `node` between `after` and `before` (three ARG steps: add the node, reroute in, route out). */
export function insertEvents(runId: string, node: string, after: string, before: string, prefix = node): WeaveAppendEvent[] {
  return [
    { graphId: weaveId(), runId, eventId: `${prefix}-add`, step: { ...base(`${node} needed`), type: 'node-added', node, kind: 'gate' } },
    { graphId: weaveId(), runId, eventId: `${prefix}-in`, step: { ...base(`route through ${node}`), type: 'edge-rerouted', from: after, outcome: '', was: before, to: node } },
    { graphId: weaveId(), runId, eventId: `${prefix}-out`, step: { ...base(`${node} continues`), type: 'edge-rerouted', from: node, outcome: '', was: '', to: before } },
  ];
}
