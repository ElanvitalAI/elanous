// KERNEL-PRIM-DEDUPE-KILL (0.4.3 P2) —
//   - Sim receipt 1: `kernel.dedupe@1` suppresses duplicate firings so downstream side effects run once
//   - Sim receipt 2: `act.kill@1` kills exact PID when command matches, and refuses when PID command changed or PID <= 1
//   - Mapping table maps remaining kernel primitives onto existing HARNESS_CORE_KINDS
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HARNESS_CORE_KINDS } from '../../graph-kinds/registry.js';
import { runGraph } from '../runner.js';
import {
  createKernelPrimitivesRegistry,
  kernelPrimitiveKindMap,
  readDedupeLedger,
} from './kernel-primitives.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('KERNEL-PRIM-DEDUPE-KILL', () => {
  test('sim receipt 1: kernel.dedupe@1 runs downstream side-effect exactly once on duplicate firing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kernel-prim-dedupe-'));
    temps.push(dir);
    const singleVisit = 1; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    const graphPath = join(dir, 'dedupe-graph.yaml');
    writeFileSync(join(dir, 'recipes.yaml'), '{}\n', 'utf8');
    writeFileSync(graphPath, [
      'graph_id: sim-dedupe-flow',
      'version: 1',
      'entry_node: dedupe_gate',
      'terminal_nodes: [done, failed]',
      'nodes:',
      `  - { node_id: dedupe_gate, kind: capability, recipe: none, requires: kernel.dedupe@1, max_visits: ${singleVisit} }`,
      `  - { node_id: fire_alert, kind: gate, recipe: 'handler:fire-alert', max_visits: ${singleVisit} }`,
      `  - { node_id: done, kind: gate, recipe: none, max_visits: ${singleVisit} }`,
      `  - { node_id: failed, kind: gate, recipe: none, max_visits: ${singleVisit} }`,
      'edges:',
      '  - { from: dedupe_gate, on: outcome, map: { ok: fire_alert, duplicate: done, failed: failed } }',
      '  - { from: fire_alert, on: outcome, map: { ok: done, fail: failed } }',
      '',
    ].join('\n'), 'utf8');

    const ledgerPath = join(dir, 'dedupe-ledger.jsonl');
    const registry = createKernelPrimitivesRegistry({
      dedupeLedgerPath: ledgerPath,
      now: () => new Date('2026-12-01T02:40:00Z'),
    });

    const firedKeys: string[] = [];
    const handlers = {
      'fire-alert': (ctx: { input: unknown }) => {
        firedKeys.push(String((ctx.input as { key?: string })?.key ?? ''));
        return { ok: true, outcome: 'ok' };
      },
    };

    // First firing: allowed -> executes fire_alert once.
    const r1 = await runGraph(graphPath, {
      input: { key: 'alert:disk-full:node-1', scope: 'ops-alerts' },
      deps: { root: join(dir, 'runs'), capabilityProviders: registry, inProcessHandlers: handlers },
      quiet: true,
    });
    expect(r1.status).toBe('done');
    expect(r1.path).toEqual(['dedupe_gate', 'fire_alert', 'done']);
    expect(firedKeys).toEqual(['alert:disk-full:node-1']);

    // Second firing with identical key: suppressed as duplicate -> skips fire_alert!
    const r2 = await runGraph(graphPath, {
      input: { key: 'alert:disk-full:node-1', scope: 'ops-alerts' },
      deps: { root: join(dir, 'runs'), capabilityProviders: registry, inProcessHandlers: handlers },
      quiet: true,
    });
    expect(r2.status).toBe('done');
    expect(r2.path).toEqual(['dedupe_gate', 'done']);
    expect(firedKeys).toEqual(['alert:disk-full:node-1']);

    // Third firing with a distinct key: allowed -> executes fire_alert once for new key.
    const r3 = await runGraph(graphPath, {
      input: { key: 'alert:disk-full:node-2', scope: 'ops-alerts' },
      deps: { root: join(dir, 'runs'), capabilityProviders: registry, inProcessHandlers: handlers },
      quiet: true,
    });
    expect(r3.status).toBe('done');
    expect(r3.path).toEqual(['dedupe_gate', 'fire_alert', 'done']);
    expect(firedKeys).toEqual(['alert:disk-full:node-1', 'alert:disk-full:node-2']);
    expect(readDedupeLedger(ledgerPath)).toHaveLength(2);
  });

  test('sim receipt 2: act.kill@1 kills exact matching PID and refuses when PID command changed or PID <= 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kernel-prim-kill-'));
    temps.push(dir);
    const singleVisit = 1; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    const graphPath = join(dir, 'kill-graph.yaml');
    writeFileSync(join(dir, 'recipes.yaml'), '{}\n', 'utf8');
    writeFileSync(graphPath, [
      'graph_id: sim-act-kill',
      'version: 1',
      'entry_node: kill_target',
      'terminal_nodes: [done, failed]',
      'nodes:',
      `  - { node_id: kill_target, kind: capability, recipe: none, requires: act.kill@1, max_visits: ${singleVisit} }`,
      `  - { node_id: record_killed, kind: gate, recipe: 'handler:record-killed', max_visits: ${singleVisit} }`,
      `  - { node_id: record_refused, kind: gate, recipe: 'handler:record-refused', max_visits: ${singleVisit} }`,
      `  - { node_id: done, kind: gate, recipe: none, max_visits: ${singleVisit} }`,
      `  - { node_id: failed, kind: gate, recipe: none, max_visits: ${singleVisit} }`,
      'edges:',
      '  - { from: kill_target, on: outcome, map: { killed: record_killed, refused: record_refused, failed: failed } }',
      '  - { from: record_killed, on: outcome, map: { ok: done } }',
      '  - { from: record_refused, on: outcome, map: { ok: done } }',
      '',
    ].join('\n'), 'utf8');

    // Simulated process table: PID 42001 runs expected orphan worker; PID 42002 was recycled to postgres.
    const liveTable = new Map<number, string>([
      [42001, 'bun run orphan-worker.ts --job 1'],
      [42002, 'postgres -D /var/lib/postgresql/data'],
    ]);
    const actuallySignalled: number[] = [];

    const registry = createKernelPrimitivesRegistry({
      dedupeLedgerPath: join(dir, 'dedupe.jsonl'),
      killExact: (_host, cands) => {
        const killed: number[] = [];
        const skipped: number[] = [];
        for (const c of cands) {
          const currentCmd = liveTable.get(c.pid);
          if (currentCmd && currentCmd.slice(0, 60) === c.command.slice(0, 60)) { // 출처: src/guardian-agent/reaper.ts (60-char exact command prefix verification)
            actuallySignalled.push(c.pid);
            liveTable.delete(c.pid);
            killed.push(c.pid);
          } else {
            skipped.push(c.pid);
          }
        }
        return { killed, skipped };
      },
    });

    const trail: string[] = [];
    const handlers = {
      'record-killed': () => { trail.push('killed'); return { ok: true, outcome: 'ok' }; },
      'record-refused': () => { trail.push('refused'); return { ok: true, outcome: 'ok' }; },
    };

    // Case A: Exact PID + command match -> killed cleanly.
    const killedRun = await runGraph(graphPath, {
      input: { host: 'worker-node', pid: 42001, expectedCommand: 'bun run orphan-worker.ts --job 1' },
      deps: { root: join(dir, 'runs'), capabilityProviders: registry, inProcessHandlers: handlers },
      quiet: true,
    });
    expect(killedRun.status).toBe('done');
    expect(killedRun.path).toEqual(['kill_target', 'record_killed', 'done']);
    expect(actuallySignalled).toEqual([42001]);

    // Case B: Recycled PID running a different command -> re-verification refuses (0 signals sent).
    const refusedRun = await runGraph(graphPath, {
      input: { host: 'worker-node', pid: 42002, expectedCommand: 'bun run orphan-worker.ts --job 2' },
      deps: { root: join(dir, 'runs'), capabilityProviders: registry, inProcessHandlers: handlers },
      quiet: true,
    });
    expect(refusedRun.status).toBe('done');
    expect(refusedRun.path).toEqual(['kill_target', 'record_refused', 'done']);
    expect(actuallySignalled).toEqual([42001]);
    expect(liveTable.has(42002)).toBe(true);

    // Case C: Protected PID <= 1 -> refused fail-closed before killExact is even called.
    const protectedRun = await runGraph(graphPath, {
      input: { host: 'worker-node', pid: 1, expectedCommand: '/sbin/launchd' },
      deps: { root: join(dir, 'runs'), capabilityProviders: registry, inProcessHandlers: handlers },
      quiet: true,
    });
    expect(protectedRun.status).toBe('done');
    expect(protectedRun.path).toEqual(['kill_target', 'record_refused', 'done']);
    expect(trail).toEqual(['killed', 'refused', 'refused']);
  });

  test('remaining kernel primitives map onto existing HARNESS_CORE_KINDS', () => {
    const coreSet = new Set<string>(HARNESS_CORE_KINDS);
    for (const [name, mapping] of Object.entries(kernelPrimitiveKindMap)) {
      expect(coreSet.has(mapping.kind), `mapping for ${name} must use existing core kind`).toBe(true);
    }
    expect(kernelPrimitiveKindMap.dedupe).toEqual({ kind: 'capability', requires: 'kernel.dedupe@1' });
    expect(kernelPrimitiveKindMap['act.kill']).toEqual({ kind: 'capability', requires: 'act.kill@1' });
  });
});
