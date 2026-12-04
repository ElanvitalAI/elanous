// CAPSULE-A1-GRAPH-AXIS-FU (#39534 / JUD-B #128362):
// Compares the A1 capsule-policy judgment log on the synthetic core-turn `GraphRun` axis
// against a REAL `runGraph(...)` execution judgment log (TURN-EVENT-ARCHITECTURE-AUDIT-1118 :660·675).
// Independent literals (JUD-B #127560 doctrine): expected syncCapMs is NOT imported from CAPSULE_SYNC_CAP_MS
// so product constant drift is caught immediately.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { runGraph } from '../../../graph-runner/runner.js';
import type { LLMProvider } from '../../../llm/types.js';
import type { LLMToolSpec } from '../../../llm/tool-spec.js';
import type { A1PolicyRow } from './a1-sample.js';

export interface A1GraphAxisComparison {
  readonly ok: boolean;
  readonly reason: string | null;
  readonly syntheticRow: A1PolicyRow | null;
  readonly realGraphRow: A1PolicyRow | null;
}

const rowField = (data: unknown, key: string): unknown => {
  if (data !== null && typeof data === 'object') return (data as Record<string, unknown>)[key];
  if (typeof data === 'string') {
    try { return (JSON.parse(data) as Record<string, unknown>)[key]; } catch { return undefined; }
  }
  return undefined;
};

/**
 * Pure comparison between a synthetic core-turn `GraphRun` judgment row and a real
 * `runGraph(...)` judgment row. Enforces session binding, runId binding on the real graph row,
 * and exact parity of `tool`, `kind`, `mode`, `reason`, and `syncCapMs`.
 */
export function compareA1GraphAxisJudgment(input: {
  readonly rows: readonly A1PolicyRow[];
  readonly sessionId: string;
  readonly realRunId: string;
  readonly expectedMode: 'sync' | 'detach';
  readonly expectedReason: string;
  readonly expectedSyncCapMs: number | null;
}): A1GraphAxisComparison {
  const policyRows = input.rows.filter(
    (row) => row.event === 'turn-life:capsule-policy' && rowField(row.data, 'sessionId') === input.sessionId,
  );
  const syntheticRow = policyRows.find(
    (row) => rowField(row.data, 'tool') === 'GraphRun' && rowField(row.data, 'turnId') === undefined,
  ) ?? null;
  const realGraphRow = policyRows.find(
    (row) => rowField(row.data, 'tool') === 'GraphRun' && rowField(row.data, 'turnId') === input.realRunId,
  ) ?? null;

  if (!syntheticRow) {
    return { ok: false, reason: 'missing synthetic core-turn GraphRun judgment row bound to sessionId', syntheticRow, realGraphRow };
  }
  if (!realGraphRow) {
    return { ok: false, reason: 'missing real runGraph judgment row bound to sessionId and turnId=runId', syntheticRow, realGraphRow };
  }

  for (const [label, row] of [['synthetic', syntheticRow], ['real-graph', realGraphRow]] as const) {
    if (rowField(row.data, 'kind') !== 'graph') {
      return { ok: false, reason: `${label} judgment row kind mismatch: expected graph`, syntheticRow, realGraphRow };
    }
    if (rowField(row.data, 'mode') !== input.expectedMode) {
      return { ok: false, reason: `${label} judgment row mode mismatch: expected ${input.expectedMode}`, syntheticRow, realGraphRow };
    }
    if (rowField(row.data, 'reason') !== input.expectedReason) {
      return { ok: false, reason: `${label} judgment row reason mismatch: expected ${input.expectedReason}`, syntheticRow, realGraphRow };
    }
    if (rowField(row.data, 'syncCapMs') !== input.expectedSyncCapMs) {
      return { ok: false, reason: `${label} judgment row syncCapMs mismatch: expected ${String(input.expectedSyncCapMs)}`, syntheticRow, realGraphRow };
    }
  }

  for (const field of ['tool', 'kind', 'mode', 'reason', 'syncCapMs'] as const) {
    if (rowField(syntheticRow.data, field) !== rowField(realGraphRow.data, field)) {
      return { ok: false, reason: `synthetic vs real-graph divergence on field ${field}`, syntheticRow, realGraphRow };
    }
  }

  return { ok: true, reason: null, syntheticRow, realGraphRow };
}

const INLINE_GRAPH_YAML = [
  'graph_id: a1-graph-axis-probe',
  'version: 1',
  'entry_node: done',
  'terminal_nodes: [done]',
  'nodes:',
  '  - node_id: done',
  '    kind: gate',
  '    recipe: none',
  '    max_visits: 1',
  'edges: []',
].join('\n');

/**
 * Executes BOTH a real `runCoreTurn` dispatching the synthetic `GraphRun` axis AND a real
 * `runGraph(...)` invocation under the same scenario-scoped turn config, then verifies parity
 * between their `turn-life:capsule-policy` judgment rows.
 */
export async function runA1GraphAxisParityCheck(options: {
  readonly syncCapMs: number;
  readonly expectedMode: 'sync' | 'detach';
  readonly expectedReason: string;
  readonly expectedSyncCapMs: number | null;
}): Promise<A1GraphAxisComparison & { readonly sessionId: string; readonly realRunId: string }> {
  const sessionId = `a1-graph-axis-${randomUUID().replaceAll('-', '')}`;
  const tempRoot = mkdtempSync(join(tmpdir(), 'a1-graph-axis-'));
  const rows: A1PolicyRow[] = [];
  const originalLog = debug.log;
  try {
    (debug as { log: (category: string, event: string, data?: unknown) => void }).log = (category, event, data) => {
      if (category === 'turn-life') rows.push({ event, data });
      try { originalLog.call(debug, category, event, data); } catch { /* mirror must not break caller */ }
    };

    const tools: LLMToolSpec[] = [
      {
        name: 'GraphRun',
        description: 'A1 synthetic graph axis probe',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    ];
    let round = 0;
    const provider: LLMProvider = {
      name: 'fake-a1-graph-axis',
      defaultModel: 'fake',
      available: () => true,
      async *chat() { yield 'unused'; },
      async *streamChat() {
        if (++round === 1) {
          yield { type: 'tool_call' as const, id: 'tc-graph-1', name: 'GraphRun', args: { graph: 'probe' } };
        } else {
          yield { type: 'text' as const, delta: 'done' };
        }
      },
    };

    const turnConfig = { syncCapMs: options.syncCapMs };
    const controller = new AbortController();
    await runCoreTurn({
      sessionId,
      messages: [{ role: 'user', content: 'Implement the GraphRun probe and run the tests.' }],
      tools,
      initialProvider: provider,
      signal: controller.signal,
      capsulePolicyTurnConfig: turnConfig,
      dispatchTool: async () => ({ content: [{ type: 'text', text: 'synthetic graph probe done' }] }),
    });

    const graphPath = join(tempRoot, 'a1-probe.yaml');
    writeFileSync(graphPath, INLINE_GRAPH_YAML, 'utf8');
    writeFileSync(join(tempRoot, 'recipes.yaml'), '{}\n', 'utf8');
    const graphState = await runGraph(graphPath, {
      quiet: true,
      deps: { root: join(tempRoot, 'state') },
      capsulePolicySessionId: sessionId,
      capsulePolicyTurnConfig: turnConfig,
    });

    const comparison = compareA1GraphAxisJudgment({
      rows,
      sessionId,
      realRunId: graphState.runId,
      expectedMode: options.expectedMode,
      expectedReason: options.expectedReason,
      expectedSyncCapMs: options.expectedSyncCapMs,
    });
    return { ...comparison, sessionId, realRunId: graphState.runId };
  } finally {
    try { (debug as { log: unknown }).log = originalLog; } catch { /* already restored */ }
    rmSync(tempRoot, { recursive: true, force: true });
  }
}
