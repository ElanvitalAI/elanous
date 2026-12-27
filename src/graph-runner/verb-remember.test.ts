// VERB-REMEMBER (0.4.12 P1): verifies production registration of `handler:ta-remember` in
// in-process-registry.ts, integration with the 3-layer GRAPH-MEMORY-SCOPES SQLite port
// (instance · template · global + approval-gated promotion), and execution of graphs/units/verbs/remember.yaml.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultProductionInProcessHandlers, requireInProcessHandler } from './in-process-registry.js';
import { createSqliteGraphMemoryPort, readNodeMemory, type GraphMemoryBinding } from './memory-scopes.js';
import { runGraph } from './runner.js';
import { createTaRememberHandler } from './ta-remember-handler.js';

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'verb-remember-prod-'));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function createTestBinding(root: string, tenant = 'member-verb-remember'): GraphMemoryBinding {
  const port = createSqliteGraphMemoryPort({
    root,
    identity: { memberId: tenant, universe: 'test', provenance: 'sim' },
  });
  return { port, tenant };
}

describe('VERB-REMEMBER: production ta-remember handler + 3-layer GRAPH-MEMORY-SCOPES', () => {
  test('ta-remember is registered in production defaults while explicit empty registry still fails closed', () => {
    const defaults = defaultProductionInProcessHandlers();
    expect(typeof defaults['ta-remember']).toBe('function');
    expect(typeof requireInProcessHandler('handler:ta-remember', 'remember', undefined)).toBe('function');
    expect(() => requireInProcessHandler('handler:ta-remember', 'remember', {})).toThrow('unknown in-process handler');
  });

  test('ta-remember refuses an unbound request even when the caller omits a state root', async () => {
    const handler = createTaRememberHandler();
    const result = await handler({
      graphId: 'verb-remember',
      runId: 'run-unbound',
      nodeId: 'remember',
      input: { ask: 'must not persist without a member session', context: { write: [{ key: 'blocked', text: 'blocked' }] } },
      outputs: {},
    });
    expect(result).toEqual({ ok: false, outcome: 'failed', error: 'Remember requires a verified member session and bound memory' });
  });

  test('graphs/units/verbs/remember.yaml runs through production runGraph without custom inProcessHandlers and persists into 3-layer SQLite memory', async () => {
    const binding = createTestBinding(workDir);
    const rememberGraph = join(process.cwd(), 'graphs/units/verbs/remember.yaml');

    const state = await runGraph(rememberGraph, {
      runId: 'verb-remember-run-1',
      input: {
        ask: 'release checklist gate passed for 0.4.12',
        context: { key: 'gate-note' },
        prior: {},
      },
      deps: {
        root: workDir,
        memory: binding,
      },
    });

    expect(state.status).toBe('done');
    expect(state.path).toEqual(['remember', 'done']);
    const nodeOut = JSON.parse(String(state.nodes[0]?.output ?? '{}')) as {
      outcome: string;
      portMemory?: { writes?: Array<{ key: string; id: string }> };
      evidence?: { handler?: string; layers?: string[] };
    };
    expect(nodeOut.outcome).toBe('done');
    expect(nodeOut.evidence?.handler).toBe('ta-remember');
    expect(nodeOut.evidence?.layers).toEqual(['instance', 'template', 'global']);
    expect(nodeOut.portMemory?.writes?.length).toBe(1);

    const recalled = await readNodeMemory(binding, 'verb-remember', 'verb-remember-run-1');
    expect(recalled.some((row) => row.scope === 'instance' && row.key === 'gate-note' && row.text.includes('0.4.12'))).toBe(true);
  });

  test('createTaRememberHandler writes to instance layer, recalls across 3 layers, and enforces approval for template/global promotion', async () => {
    const binding = createTestBinding(workDir);

    // 1. Write to instance layer + recall
    const handler = createTaRememberHandler({ memory: binding });
    const writeRes = await handler({
      graphId: 'verb-remember',
      runId: 'run-layers',
      nodeId: 'remember',
      input: {
        ask: 'remember lesson',
        context: { write: [{ key: 'lesson', text: 'always run 3-way precheck' }] },
        prior: {},
      },
      outputs: {},
    });
    expect(writeRes.ok).toBe(true);
    expect(writeRes.outcome).toBe('done');
    expect((writeRes.evidence as { writtenCount?: number })?.writtenCount).toBe(1);

    // 2. Promote without approver -> fails closed (approval-required)
    const unapproved = await handler({
      graphId: 'verb-remember',
      runId: 'run-layers',
      nodeId: 'remember',
      input: {
        ask: 'promote lesson',
        context: { promote: [{ key: 'lesson', to: 'template' }] },
        prior: {},
      },
      outputs: {},
    });
    expect(unapproved.ok).toBe(false);
    expect(unapproved.outcome).toBe('failed');
    expect(unapproved.error).toContain('approval-required');

    // 3. Promote with verified human approver -> lands in template layer visible to a new run
    const approvedHandler = createTaRememberHandler({ memory: binding, approverFor: () => 'OP' });
    const promoted = await approvedHandler({
      graphId: 'verb-remember',
      runId: 'run-layers',
      nodeId: 'remember',
      input: {
        ask: 'promote lesson',
        context: { promote: [{ key: 'lesson', to: 'template' }] },
        prior: {},
      },
      outputs: {},
    });
    expect(promoted.ok).toBe(true);
    expect(promoted.outcome).toBe('done');

    const freshRunVisible = await readNodeMemory(binding, 'verb-remember', 'run-layers-2');
    expect(freshRunVisible.some((row) => row.scope === 'template' && row.key === 'lesson')).toBe(true);

    // 4. Empty input fails closed
    const empty = await handler({
      graphId: 'verb-remember',
      runId: 'run-layers',
      nodeId: 'remember',
      input: { ask: '   ', context: {}, prior: {} },
      outputs: {},
    });
    expect(empty.ok).toBe(false);
    expect(empty.outcome).toBe('failed');
  });
});
