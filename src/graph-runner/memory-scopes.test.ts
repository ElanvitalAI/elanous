import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideGraphApproval, runGraph } from './runner.js';
import type { InProcessHandler } from './in-process-registry.js';
import {
  createSqliteGraphMemoryBinding,
  createSqliteGraphMemoryPort,
  resolveRunnerMemoryBinding,
  templateGraphIdFor,
  type GraphMemoryIdentity,
  type PortMemoryRow,
} from './memory-scopes.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function scratchRoot(prefix = 'mem-scopes-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  writeFileSync(join(dir, 'recipes.yaml'), 'approve:\n  approval: Promote memory item?\n');
  return dir;
}

function idOf(memberId: string, universe: GraphMemoryIdentity['universe'] = 'test'): GraphMemoryIdentity {
  return { memberId, universe, provenance: universe === 'prod' || universe === 'test' ? 'real' : universe };
}

const VISITS = 1; // single-visit fixture nodes (value, not a bound)

function writeTestGraph(dir: string, graphId: string, steps: readonly string[]): string {
  const file = join(dir, `${graphId}.yaml`);
  const nodeLines = steps.map((step) => {
    if (step === 'okt' || step === 'okg') {
      const target = step === 'okg' ? 'global' : 'template';
      return `  - { node_id: ${step}, kind: hitl, recipe: 'approval:approve', max_visits: ${VISITS}, input: { memorySourceNode: w, memoryKey: lesson, memoryTarget: ${target} } }`;
    }
    return `  - { node_id: ${step}, kind: agent, recipe: 'handler:${step}', max_visits: ${VISITS} }`;
  });
  const edgeLines = steps.map((step, index) => {
    const next = steps[index + 1] ?? 'done';
    if (step === 'okt' || step === 'okg') {
      return `  - { from: ${step}, on: outcome, map: { approved: ${next}, rejected: failed } }`;
    }
    return `  - { from: ${step}, on: outcome, map: { done: ${next}, failed: failed } }`;
  });
  writeFileSync(
    file,
    [
      `graph_id: ${graphId}`,
      'version: 1',
      `entry_node: ${steps[0]}`,
      'terminal_nodes: [done, failed]',
      'nodes:',
      ...nodeLines,
      `  - { node_id: done, kind: gate, recipe: none, max_visits: ${VISITS} }`,
      `  - { node_id: failed, kind: gate, recipe: none, max_visits: ${VISITS} }`,
      'edges:',
      ...edgeLines,
      '',
    ].join('\n'),
  );
  return file;
}

function handler(memory?: unknown, seen?: PortMemoryRow[][]): InProcessHandler {
  return (ctx) => {
    seen?.push([...((ctx as { memory?: PortMemoryRow[] }).memory ?? [])]);
    return Object.assign({ ok: true, outcome: 'done' as const }, memory === undefined ? {} : { memory }) as never;
  };
}

describe('GRAPH-MEMORY-SCOPES — production SQLite 3-layer binding & runner hook', () => {
  test('runner auto-binds SQLite memory from deps.memoryIdentity across instance, template, and global scopes with isolation', async () => {
    const root = scratchRoot('mem-scopes-e2e-');
    const graphA = writeTestGraph(root, 'flow-alpha', ['w', 'r', 'okt', 'pt', 'okg', 'pg']);
    const seenSameRun: PortMemoryRow[][] = [];
    const handlers = {
      w: handler({ write: [{ key: 'lesson', text: 'clean pod before release retry' }] }),
      r: handler(undefined, seenSameRun),
      pt: handler({ promote: [{ key: 'lesson', to: 'template', approvalNode: 'okt' }] }),
      pg: handler({ promote: [{ key: 'lesson', to: 'global', approvalNode: 'okg' }] }),
    };

    const pausedT = await runGraph(graphA, {
      runId: 'run-1',
      quiet: true,
      deps: { root, memoryIdentity: idOf('member-a'), inProcessHandlers: handlers, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    expect(pausedT.status).toBe('awaiting-approval');
    expect(existsSync(join(root, 'graph-memory', 'memory.sqlite'))).toBe(true);
    // Node `r` saw the instance write from node `w` via real SQLite memory.sqlite
    expect(seenSameRun).toEqual([[expect.objectContaining({ scope: 'instance', key: 'lesson', text: 'clean pod before release retry' })]]);

    // Approve template promotion
    decideGraphApproval('flow-alpha', 'run-1', 'approved', 'reviewer-a', root);
    const pausedG = await runGraph(graphA, {
      resumeRunId: 'run-1',
      quiet: true,
      deps: { root, memoryIdentity: idOf('member-a'), inProcessHandlers: handlers, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    expect(pausedG.status).toBe('awaiting-approval');

    // Before global approval, another graph sees nothing while a new run of flow-alpha sees the promoted template item
    const graphBeta = writeTestGraph(root, 'flow-beta', ['rd']);
    const seenBetaBefore: PortMemoryRow[][] = [];
    await runGraph(graphBeta, {
      runId: 'run-b1',
      quiet: true,
      deps: { root, memoryIdentity: idOf('member-a'), inProcessHandlers: { rd: handler(undefined, seenBetaBefore) }, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    expect(seenBetaBefore).toEqual([[]]);

    const graphAlphaRead = writeTestGraph(root, 'flow-alpha', ['rd']);
    const seenAlphaNext: PortMemoryRow[][] = [];
    await runGraph(graphAlphaRead, {
      runId: 'run-2',
      quiet: true,
      deps: { root, memoryIdentity: idOf('member-a'), inProcessHandlers: { rd: handler(undefined, seenAlphaNext) }, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    expect(seenAlphaNext).toEqual([[expect.objectContaining({ scope: 'template', key: 'lesson', text: 'clean pod before release retry' })]]);

    // Approve global promotion on the original graph
    writeTestGraph(root, 'flow-alpha', ['w', 'r', 'okt', 'pt', 'okg', 'pg']);
    decideGraphApproval('flow-alpha', 'run-1', 'approved', 'reviewer-b', root);
    const done = await runGraph(graphA, {
      resumeRunId: 'run-1',
      quiet: true,
      deps: { root, memoryIdentity: idOf('member-a'), inProcessHandlers: handlers, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    expect(done.status).toBe('done');

    // Another graph for the same member+universe recalls global memory
    const seenBetaAfter: PortMemoryRow[][] = [];
    await runGraph(graphBeta, {
      runId: 'run-b2',
      quiet: true,
      deps: { root, memoryIdentity: idOf('member-a'), inProcessHandlers: { rd: handler(undefined, seenBetaAfter) }, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    expect(seenBetaAfter).toEqual([[expect.objectContaining({ scope: 'global', key: 'lesson', text: 'clean pod before release retry' })]]);

    // Tenant and provenance isolation: member-b and sim universe see nothing
    const seenMemberB: PortMemoryRow[][] = [];
    const seenSim: PortMemoryRow[][] = [];
    await runGraph(graphBeta, {
      runId: 'run-b3',
      quiet: true,
      deps: { root, memoryIdentity: idOf('member-b'), inProcessHandlers: { rd: handler(undefined, seenMemberB) }, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    await runGraph(graphBeta, {
      runId: 'run-b4',
      quiet: true,
      deps: { root, memoryIdentity: idOf('member-a', 'sim'), inProcessHandlers: { rd: handler(undefined, seenSim) }, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    expect(seenMemberB).toEqual([[]]);
    expect(seenSim).toEqual([[]]);
  }, 30_000);

  test('seat template key-space isolates seats in SQLite instance and template layers', async () => {
    const root = scratchRoot('mem-scopes-seat-');
    expect(templateGraphIdFor('g1', { namespace: 'seat', id: 'SEAT-A' })).toBe('seat.SEAT-A');
    expect(templateGraphIdFor('g1')).toBe('g1');

    const seatA = createSqliteGraphMemoryBinding({ root, identity: idOf('member-a'), seatKey: 'SEAT-A' });
    const seatB = createSqliteGraphMemoryBinding({ root, identity: idOf('member-a'), seatKey: 'SEAT-B' });

    const gWrite = writeTestGraph(root, 'seat-flow-1', ['w', 'okt', 'pt']);
    const hs = {
      w: handler({ write: [{ key: 'lesson', text: 'seat-a private checklist rule' }] }),
      pt: handler({ promote: [{ key: 'lesson', to: 'template', approvalNode: 'okt' }] }),
    };
    const paused = await runGraph(gWrite, {
      runId: 'run-seat-1',
      quiet: true,
      deps: { root, memory: seatA, inProcessHandlers: hs, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    expect(paused.status).toBe('awaiting-approval');

    // Same run, different seat: SEAT-B cannot see SEAT-A's instance row
    const seenSameRunB = await seatB.port.read({
      tenant: 'member-a', seatKey: 'SEAT-B', graphId: 'seat-flow-1', runId: 'run-seat-1',
      scopes: ['instance', 'template', 'global'], templateKey: { namespace: 'seat', id: 'SEAT-B' },
    });
    expect(seenSameRunB).toEqual([]);

    decideGraphApproval('seat-flow-1', 'run-seat-1', 'approved', 'reviewer-a', root);
    const done = await runGraph(gWrite, {
      resumeRunId: 'run-seat-1',
      quiet: true,
      deps: { root, memory: seatA, inProcessHandlers: hs, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    expect(done.status).toBe('done');

    // Across a different graph, SEAT-A recalls its promoted seat template memory; SEAT-B does not
    const gOther = writeTestGraph(root, 'seat-flow-2', ['rd']);
    const seenA: PortMemoryRow[][] = [];
    const seenB: PortMemoryRow[][] = [];
    await runGraph(gOther, {
      runId: 'run-seat-2',
      quiet: true,
      deps: { root, memory: seatA, inProcessHandlers: { rd: handler(undefined, seenA) }, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    await runGraph(gOther, {
      runId: 'run-seat-3',
      quiet: true,
      deps: { root, memory: seatB, inProcessHandlers: { rd: handler(undefined, seenB) }, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    expect(seenA).toEqual([[expect.objectContaining({ scope: 'template', text: 'seat-a private checklist rule' })]]);
    expect(seenB).toEqual([[]]);
  }, 30_000);

  test('oversized input (>1MB) and empty input fail closed in real SQLite store without corrupting existing rows', async () => {
    const root = scratchRoot('mem-scopes-oversized-');
    const oversizedGraph = writeTestGraph(root, 'edge-flow', ['w', 'big']);
    const oversized = 'x'.repeat(1_000_064);
    const bigRun = await runGraph(oversizedGraph, {
      runId: 'run-edge-oversized',
      quiet: true,
      deps: {
        root,
        memoryIdentity: idOf('member-a'),
        inProcessHandlers: {
          w: handler({ write: [{ key: 'baseline', text: 'valid prior row' }] }),
          big: handler({ write: [{ key: 'huge', text: oversized }] }),
        },
        runBash: async () => { throw new Error('no shell'); },
      } as never,
    });
    expect(bigRun.status).toBe('failed');
    expect(JSON.stringify(bigRun)).toContain('graph memory capacity exceeded');

    // Empty / whitespace input fails closed cleanly
    const emptyGraph = writeTestGraph(root, 'edge-empty-flow', ['w']);
    const emptyRun = await runGraph(emptyGraph, {
      runId: 'run-edge-empty',
      quiet: true,
      deps: {
        root,
        memoryIdentity: idOf('member-a'),
        inProcessHandlers: { w: handler({ write: [{ key: 'blank', text: '   ' }] }) },
        runBash: async () => { throw new Error('no shell'); },
      } as never,
    });
    expect(emptyRun.status).toBe('failed');
    expect(JSON.stringify(emptyRun)).toContain('invalid or sensitive graph memory value');

    // Prior valid row written by node `w` in `run-edge-oversized` survived intact
    const binding = resolveRunnerMemoryBinding({ memoryIdentity: idOf('member-a') }, root)!;
    const rows = await binding.port.read({
      tenant: 'member-a', graphId: 'edge-flow', runId: 'run-edge-oversized', scopes: ['instance'],
    });
    expect(rows).toEqual([expect.objectContaining({ key: 'baseline', text: 'valid prior row' })]);
  }, 30_000);

  test('enforces TTL expiry, isolated-session read-only, tenant mismatch, and unapproved promote refusal', async () => {
    const root = scratchRoot('mem-scopes-guards-');
    let nowMs = Date.parse('2026-12-01T00:00:00.000Z');
    const port = createSqliteGraphMemoryPort({ root, identity: idOf('member-a'), now: () => new Date(nowMs) });

    const written = await port.write({ tenant: 'member-a', graphId: 'ttl-flow', runId: 'r1', nodeId: 'w', key: 'k', text: 'short lived', ttlMs: 60_000 });
    expect(await port.read({ tenant: 'member-a', graphId: 'ttl-flow', runId: 'r1', scopes: ['instance'] })).toHaveLength(1);

    // Unapproved promote refused
    await expect(port.promote({ tenant: 'member-a', graphId: 'ttl-flow', runId: 'r1', nodeId: 'p', sourceId: written.id, to: 'template' }))
      .rejects.toThrow('approval-required');

    // Tenant mismatch refused
    await expect(port.read({ tenant: 'member-other', graphId: 'ttl-flow', runId: 'r1', scopes: ['instance'] }))
      .rejects.toThrow('tenant mismatch');

    // Advance past TTL: row is expired and no longer visible
    nowMs += 120_000;
    expect(await port.read({ tenant: 'member-a', graphId: 'ttl-flow', runId: 'r1', scopes: ['instance'] })).toEqual([]);

    // isolated-session binding refuses writes before touching SQLite
    const roBinding = createSqliteGraphMemoryBinding({ root, identity: idOf('member-a'), mode: 'isolated-session' });
    const gRo = writeTestGraph(root, 'ro-flow', ['w']);
    const res = await runGraph(gRo, {
      runId: 'r-ro',
      quiet: true,
      deps: { root, memory: roBinding, inProcessHandlers: { w: handler({ write: [{ key: 'k', text: 'blocked' }] }) }, runBash: async () => { throw new Error('no shell'); } } as never,
    });
    expect(res.status).toBe('failed');
    expect(JSON.stringify(res)).toContain('memory write refused: read-only-binding');
    expect(resolveRunnerMemoryBinding(undefined, root)).toBeUndefined();
  }, 30_000);
});
