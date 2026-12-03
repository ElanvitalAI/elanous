// HARNESS-TO-GRAPH-COMPLETE slice 2 — graphs/units/autopsy.yaml runs through production runGraph with the default
// `handler:classify-failure`, and each failure evidence reaches the expected exit. Expected values are literals (rule 11).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultProductionInProcessHandlers } from './in-process-registry.js';
import { runGraph } from './runner.js';
import { loadFailureRoutePolicy, routeForDeathClass } from '../kit/failure-class/route.js';

let workDir: string;
beforeEach(() => { workDir = mkdtempSync(join(tmpdir(), 'autopsy-unit-')); });
afterEach(() => { rmSync(workDir, { recursive: true, force: true }); });

const AUTOPSY = join(process.cwd(), 'graphs/units/autopsy.yaml');
let n = 0;
async function exitFor(context: Record<string, unknown>): Promise<{ exit: string | undefined; result: Record<string, unknown> }> {
  const state = await runGraph(AUTOPSY, { runId: `autopsy-${++n}`, input: { ask: 'why did it die', context, prior: {} }, deps: { root: workDir } });
  const out = JSON.parse(String(state.nodes[0]?.output ?? '{}')) as { result?: Record<string, unknown> };
  return { exit: state.path.at(-1), result: out.result ?? {} };
}

describe('autopsy@1 — classify-failure handler', () => {
  test('registered by default', () => {
    expect(typeof defaultProductionInProcessHandlers()['classify-failure']).toBe('function');
  });

  test('run results take the triage action edge', async () => {
    const base = { taskId: 't', feature: 'f' };
    expect((await exitFor({ run: { ...base, status: 'failed', stage: 'merge-conflict' } })).exit).toBe('land-repair');
    expect((await exitFor({ run: { ...base, status: 'failed', stage: 'merge-conflict' }, mainSyncRelaunchSpent: true })).exit).toBe('needs-human');
    const gate = await exitFor({ run: { ...base, status: 'failed', stage: 'gate-failed' } });
    expect(gate.exit).toBe('re-author');
    expect(gate.result).toEqual({ route: 're-author', kind: 'unconverged', action: 'rework' });
    expect((await exitFor({ run: { ...base, status: 'failed', stage: 'gate-failed',
      decomposeProposal: { pieces: [{ title: 'a' }, { title: 'b' }] } } })).exit).toBe('split');
    expect((await exitFor({ run: { ...base, status: 'failed', stage: 'merged' } })).exit).toBe('no-action');
  });

  test('death rows take the class edge; unknown goes to a human', async () => {
    expect((await exitFor({ death: { kind: 'land-refused', cls: 'stale-head', text: '' } })).exit).toBe('land-repair');
    const superseded = await exitFor({ death: { kind: 'pr-closed', cls: null, text: 'Superseded by #123' } });
    expect(superseded.exit).toBe('no-action');
    expect(superseded.result).toEqual({ route: 'no-action', cls: 'pr:superseded', basis: 'text' });
    expect((await exitFor({ death: { kind: 'pr-closed', cls: null, text: 'closing' } })).exit).toBe('needs-human');
    expect((await exitFor({ death: { kind: 'run-died', cls: 'pod-died', text: '' } })).exit).toBe('recover');
    expect((await exitFor({})).exit).toBe('needs-human');
  });
});

describe('failure-route policy', () => {
  test('routes are exactly the autopsy exits', () => {
    const { policy, errors } = loadFailureRoutePolicy();
    expect(errors).toEqual([]);
    expect(policy!.routes).toEqual(['recover', 're-author', 'split', 'land-repair', 'needs-human', 'no-action']);
  });

  test('longest prefix wins', () => {
    const { policy } = loadFailureRoutePolicy();
    expect(routeForDeathClass(policy!, 'pr:split')).toBe('split');
    expect(routeForDeathClass(policy!, 'pr:abandoned')).toBe('needs-human');
    expect(routeForDeathClass(policy!, 'mystery')).toBe('needs-human');
  });

  test('an undeclared route is refused', () => {
    const path = join(workDir, 'bad.yaml');
    writeFileSync(path, 'version: 1\nroutes: [needs-human]\nrun_action_route: { rerun: teleport }\ndeath_class_route: {}\n');
    expect(loadFailureRoutePolicy(path)).toEqual({ policy: null, errors: ['run_action_route.rerun: «teleport» is not a declared route'] });
  });
});
