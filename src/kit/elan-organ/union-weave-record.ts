// The stage draws a union from one weave run record (graph state + stage.event ledger).
// The shipped entry keeps launching members the way it does today and writes that same record.
import { mkdirSync } from 'node:fs';
import { appendGraphRunEvent, graphRunEventLedgerPath } from '../../graph-runner/graph-run-event-ledger.js';
import type { GraphEvent } from '../../graph-runner/graph-events.js';
import { graphRunPath, persistGraphRun } from '../../graph-runner/runner/state-store.js';
import type { GraphRunState } from '../../graph-runner/runner-types.js';
import { debug } from '../../debug/log.js';

/** The weave template the stage already opens for a captain-led union. */
export const UNION_WEAVE_GRAPH = 'union-teammates';
const NODE = 'run';

export interface UnionWeaveRecord {
  /** Tell the stage one member movement. A write that fails is said once and never stops the union. */
  note(type: string, data: Record<string, unknown>): void;
  /** Close the one record. `ok` is the union's own end, never whether the record could be written. */
  close(ok: boolean): void;
  /** The one reason a write failed, or null when every write landed. */
  readonly refused: string | null;
}

/** Open the one weave run record for this union. Nothing is written until the first note. */
export function openUnionWeaveRecord(root: string, runId: string, title: string, now: () => string = () => new Date().toISOString()): UnionWeaveRecord {
  const statePath = graphRunPath(UNION_WEAVE_GRAPH, runId, root);
  const ledgerPath = graphRunEventLedgerPath(root, UNION_WEAVE_GRAPH, runId);
  let sequence = 0;
  let opened = false;
  let closed = false;
  let refused: string | null = null;
  const state = (): GraphRunState => ({
    graphId: UNION_WEAVE_GRAPH, runId, startedAt: now(), status: 'running', path: [NODE], nodes: [], executed: 0, dryRun: false, statePath,
  });
  const fail = (error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    if (refused === null) {
      refused = reason;
      debug.log('union', 'weave-record-unwritten', { runId, reason });
    }
  };
  const write = (type: string, data: Record<string, unknown>) => {
    if (closed || refused !== null) return;
    try {
      if (!opened) {
        mkdirSync(root, { recursive: true });
        persistGraphRun(state());
        opened = true;
      }
      sequence += 1;
      const event: GraphEvent = {
        eventId: `${UNION_WEAVE_GRAPH}:${runId}:${sequence}`, sequence, emittedAt: now(),
        graphId: UNION_WEAVE_GRAPH, runId, type: 'stage.event', source: { kind: 'node', nodeId: NODE }, data: { type, ...data },
      };
      appendGraphRunEvent(ledgerPath, event);
    } catch (error) { fail(error); }
  };
  write('organ.formed', { title, depts: { captain: { elan: `${runId}:captain` } } });
  write('member.joined', { member: { id: `${runId}:captain`, name: 'Captain', role: 'captain' } });
  write('node.started', { elan: `${runId}:captain`, node: 'coordinate' });
  return {
    note: write,
    close(ok) {
      write(ok ? 'node.done' : 'node.failed', { elan: `${runId}:captain`, node: 'coordinate' });
      if (!opened || refused !== null) { closed = true; return; }
      try {
        persistGraphRun({ ...state(), status: ok ? 'done' : 'failed', finishedAt: now(),
          nodes: [{ nodeId: NODE, ok: true, exit: 0, executed: true, output: { outcome: ok ? 'done' : 'failed' } }], executed: 1 });
      } catch (error) { fail(error); }
      closed = true;
    },
    get refused() { return refused; },
  };
}
