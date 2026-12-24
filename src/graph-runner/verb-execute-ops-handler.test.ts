// VERB-EXECUTE-OPS-HANDLER (0.4.12 P1): verifies production registration of `handler:ta-execute` in
// in-process-registry.ts, pre-effect compensation plan (`undo`) enforcement, approval pause (`needs-human`),
// allow-listed operational executor dispatch, and end-to-end execution of graphs/units/verbs/execute.yaml.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultProductionInProcessHandlers, requireInProcessHandler } from './in-process-registry.js';
import { runGraph } from './runner.js';
import { createTaExecuteHandler } from './ta-execute-handler.js';

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'verb-execute-prod-'));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe('VERB-EXECUTE-OPS-HANDLER: production ta-execute registration & guardrails', () => {
  test('ta-execute is registered in production defaults while explicit empty registry still fails closed', () => {
    const defaults = defaultProductionInProcessHandlers();
    expect(typeof defaults['ta-execute']).toBe('function');
    expect(typeof requireInProcessHandler('handler:ta-execute', 'execute', undefined)).toBe('function');
    expect(() => requireInProcessHandler('handler:ta-execute', 'execute', {})).toThrow('unknown in-process handler');
  });

  test('graphs/units/verbs/execute.yaml runs through production runGraph without custom inProcessHandlers for dry-run, missing-undo refusal, and approval pause', async () => {
    const executeGraph = join(process.cwd(), 'graphs/units/verbs/execute.yaml');

    // 1. Dry-run with explicit compensation plan -> done
    const dryRunState = await runGraph(executeGraph, {
      runId: 'verb-execute-dry-1',
      input: {
        ask: 'restart worker pool',
        context: {
          action: 'pool.restart',
          dryRun: true,
          params: { pool: 'minim5' },
          undo: { kind: 'restore-pool', pool: 'minim5' },
        },
        prior: {},
      },
      deps: { root: workDir },
    });
    expect(dryRunState.status).toBe('done');
    expect(dryRunState.path).toEqual(['execute', 'done']);
    const dryOut = JSON.parse(String(dryRunState.nodes[0]?.output ?? '{}')) as {
      outcome: string;
      undo?: { kind: string; pool: string };
      evidence?: { handler?: string; dryRun?: boolean };
    };
    expect(dryOut.outcome).toBe('done');
    expect(dryOut.undo).toEqual({ kind: 'restore-pool', pool: 'minim5' });
    expect(dryOut.evidence?.handler).toBe('ta-execute');
    expect(dryOut.evidence?.dryRun).toBe(true);

    // 2. Missing undo compensation plan -> fails closed before executing
    const noUndoState = await runGraph(executeGraph, {
      runId: 'verb-execute-no-undo',
      input: {
        ask: 'rotate lease',
        context: { action: 'lease.rotate', dryRun: true },
        prior: {},
      },
      deps: { root: workDir },
    });
    expect(noUndoState.status).toBe('failed');
    expect(noUndoState.path).toEqual(['execute', 'failed']);
    expect(noUndoState.nodes[0]?.error).toContain('compensation plan');

    // 3. requiresApproval without approvedBy -> routes to needs-human terminal
    const approvalState = await runGraph(executeGraph, {
      runId: 'verb-execute-hitl',
      input: {
        ask: 'publish release',
        context: {
          action: 'release.publish',
          dryRun: true,
          requiresApproval: true,
          undo: 'unpublish tag',
        },
        prior: {},
      },
      deps: { root: workDir },
    });
    expect(approvalState.path).toEqual(['execute', 'needs-human']);
  });

  test('createTaExecuteHandler executes registered operational action once with undo + evidence and refuses unregistered actions', async () => {
    const executed: Array<{ action: string; params: Readonly<Record<string, unknown>>; approvedBy?: string }> = [];
    const handler = createTaExecuteHandler({
      now: () => '2026-12-02T06:25:00.000Z',
      executors: {
        'config.set': async (req) => {
          executed.push({ action: req.action, params: req.params, approvedBy: req.approvedBy });
          return {
            ok: true,
            outcome: 'done',
            result: { applied: true, key: req.params.key },
            evidence: { receipt: 'cfg-rev-1' },
            undo: { action: 'config.restore', key: req.params.key, previous: 'old' },
          };
        },
      },
    });

    const okRes = await handler({
      graphId: 'verb-execute',
      runId: 'exec-op-1',
      ourRun: true,
      nodeId: 'execute',
      input: {
        ask: 'update switch',
        context: {
          action: 'config.set',
          params: { key: 'quietWindow' },
          requiresApproval: true,
          approvedBy: 'OP',
          undo: 'restore previous switch',
        },
        prior: {},
      },
      outputs: {},
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.outcome).toBe('done');
    expect(executed).toEqual([{ action: 'config.set', params: { key: 'quietWindow' }, approvedBy: 'OP' }]);
    expect(okRes.undo).toEqual({ action: 'config.restore', key: 'quietWindow', previous: 'old' });
    expect(okRes.evidence).toMatchObject({ handler: 'ta-execute', action: 'config.set', approvedBy: 'OP', receipt: 'cfg-rev-1' });

    // Unregistered operational action fails closed without running anything.
    const unknownRes = await handler({
      graphId: 'verb-execute',
      runId: 'exec-op-2',
      ourRun: true,
      nodeId: 'execute',
      input: {
        ask: 'unknown op',
        context: { action: 'shell.arbitrary', undo: 'none-possible' },
        prior: {},
      },
      outputs: {},
    });
    expect(unknownRes.ok).toBe(false);
    expect(unknownRes.outcome).toBe('failed');
    expect(unknownRes.error).toContain('no registered operational executor');
    expect(executed).toHaveLength(1);
  });
});
