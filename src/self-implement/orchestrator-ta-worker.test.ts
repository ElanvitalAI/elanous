// ELS-ORCH-TA-WORKER-FU-FB9D42F5-1 — baseline pin of the production TA-worker path.
// Audit: 내부 문서 `ELS-ORCHESTRATION` §ELS-ORCH-TA-WORKER — a coordinator envelope (correlationId·from·cellId·doneWhen)
// goes through runTaWorker, whose default `execute` is the REAL `runGraph` (src/graph-runner/runner.ts) and whose default
// event sources are the runner's global lifecycle/progress/idle-wake hooks. The baseline below drives that production path
// end-to-end with no runGraph mock: real runner, real global-hook wiring, real persisted run ledger, hashed artifacts.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEventEmitter } from '../agent-events/emit.js';
import { runTaWorker } from '../orchestrate/ta-worker.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

interface Frame { type: string; id: string; ok?: boolean; label?: string; source?: string; parent?: string }

function recordingEmitter(): { emitter: AgentEventEmitter; frames: Frame[] } {
  const frames: Frame[] = [];
  const emitter = {
    child: {
      start: (input: { id: string; source: string; label: string; parent?: string }) => { frames.push({ type: 'start', id: input.id, source: input.source, label: input.label, parent: input.parent }); },
      progress: (id: string, line: string) => { frames.push({ type: 'progress', id, label: line }); },
      status: (id: string, state: string, line?: string) => { frames.push({ type: 'status', id, label: state, parent: line }); },
      end: (id: string, ok: boolean, summary: string) => { frames.push({ type: 'end', id, ok, label: summary }); },
    },
    flush: async () => undefined,
  } as unknown as AgentEventEmitter;
  return { emitter, frames };
}

// Fixture literals (never derived from product code): two agent nodes over cmd recipes, ok/fail edge maps, done/failed gates.
function writeBaselineGraph(root: string): string {
  writeFileSync(join(root, 'recipes.yaml'), 'build:\n  command: build\nverify:\n  command: verify\n');
  const graph = join(root, 'graph.yaml');
  writeFileSync(graph, [
    'graph_id: ta-baseline',
    'version: 1',
    'entry_node: build',
    'terminal_nodes: [done, failed]',
    'nodes:',
    '  - { node_id: build, kind: agent, recipe: "cmd:build", max_visits: 1 }',
    '  - { node_id: verify, kind: agent, recipe: "cmd:verify", max_visits: 1 }',
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
    'edges:',
    '  - { from: build, on: outcome, map: { ok: verify, fail: failed } }',
    '  - { from: verify, on: outcome, map: { ok: done, fail: failed } }',
    '',
  ].join('\n'));
  return graph;
}

describe('ELS-ORCH-TA-WORKER baseline (production path, no runGraph mock)', () => {
  test('happy path: real runGraph → global hooks → child frames → validated envelope reply → persisted run ledger', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ta-worker-baseline-'));
    roots.push(root);
    const graphPath = writeBaselineGraph(root);
    const artifactPath = join(root, 'out.txt');
    writeFileSync(artifactPath, 'baseline artifact\n');
    const commands: string[] = [];
    const { emitter, frames } = recordingEmitter();
    let posted: unknown;

    const result = await runTaWorker({
      correlationId: 'corr-b1',
      from: 'OP',
      cellId: 'ELS-ORCH-TA-WORKER-FU-FB9D42F5-1',
      graphPath,
      graphId: 'ta-baseline',
      runId: 'ta-b1',
      parent: 'task-b1',
      doneWhen: 'baseline case green',
      artifactPaths: [artifactPath],
      runOptions: {
        quiet: true,
        deps: {
          root,
          runBash: async (command: string) => { commands.push(command); return { stdout: '{"exit":"ok"}', stderr: '', exitCode: 0 }; },
        },
      },
    }, { emitter, postResult: (envelope) => { posted = envelope; } });

    // the production runner executed both recipes through the deps.runBash seam
    expect(commands).toEqual(['build', 'verify']);
    expect(result.status).toBe('done');
    expect(result.runId).toBe('ta-b1');
    expect(result.graphId).toBe('ta-baseline');
    expect(result.posted).toBe(true);
    expect(posted).toEqual(result.reply);

    // validated TaskResultEnvelope reply (validation already ran inside buildTaResultEnvelope)
    expect(result.reply.kind).toBe('receipt');
    expect(result.reply.to).toBe('OP');
    expect(result.reply.correlationId).toBe('corr-b1');
    expect(result.reply.refs).toEqual(['cell:ELS-ORCH-TA-WORKER-FU-FB9D42F5-1', 'run:ta-b1', 'graph:ta-baseline']);
    expect(result.reply.result?.state).toBe('done');
    expect(result.reply.result?.artifacts?.[0]?.path).toBe(artifactPath);
    expect(result.reply.result?.artifacts?.[0]?.sha ?? '').toMatch(/^[0-9a-f]{64}$/);

    // neutral agent-events child frames — one ⎔ run child + nested node children, sourced from the REAL global runner hooks
    const runStart = frames.find((f) => f.id === 'graph:ta-b1' && f.type === 'start');
    expect(runStart?.source).toBe('graph');
    expect(runStart?.label).toContain('ta-baseline');
    expect(frames.filter((f) => f.id === 'graph:ta-b1:n:build:1' && f.type === 'start')).toHaveLength(1);
    expect(frames.filter((f) => f.id === 'graph:ta-b1:n:verify:1' && f.type === 'start')).toHaveLength(1);
    expect(frames.find((f) => f.id === 'graph:ta-b1:n:build:1' && f.type === 'end')?.ok).toBe(true);
    expect(frames.find((f) => f.id === 'graph:ta-b1:n:verify:1' && f.type === 'end')?.ok).toBe(true);
    expect(frames.find((f) => f.id === 'graph:ta-b1' && f.type === 'end')?.ok).toBe(true);

    // the production run ledger persisted under deps.root
    const statePath = join(root, 'graph-runs', 'ta-baseline', 'ta-b1.json');
    expect(existsSync(statePath)).toBe(true);
    expect(JSON.parse(readFileSync(statePath, 'utf8')).runId).toBe('ta-b1');
    expect(existsSync(join(root, 'graph-runs', 'ta-baseline', 'ta-b1.events.jsonl'))).toBe(true);
  });

  test('failure path: a fail outcome routes to the failed gate and the reply reports state failed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ta-worker-baseline-fail-'));
    roots.push(root);
    const graphPath = writeBaselineGraph(root);
    const commands: string[] = [];
    const { emitter, frames } = recordingEmitter();

    const result = await runTaWorker({
      correlationId: 'corr-b2',
      from: 'OP',
      cellId: 'ELS-ORCH-TA-WORKER-FU-FB9D42F5-1',
      graphPath,
      graphId: 'ta-baseline',
      runId: 'ta-b2',
      doneWhen: 'failure case red',
      runOptions: {
        quiet: true,
        deps: {
          root,
          runBash: async (command: string) => { commands.push(command); return { stdout: '{"exit":"fail"}', stderr: '', exitCode: 1 }; },
        },
      },
    }, { emitter, postResult: () => undefined });

    expect(commands).toEqual(['build']); // verify never ran — the fail edge routed to the failed gate
    expect(result.status).toBe('failed');
    expect(result.reply.result?.state).toBe('failed');
    expect(result.reply.refs).toContain('run:ta-b2');
    expect(frames.find((f) => f.id === 'graph:ta-b2:n:build:1' && f.type === 'end')?.ok).toBe(false);
    expect(frames.find((f) => f.id === 'graph:ta-b2' && f.type === 'end')?.ok).toBe(false);
  });
});
