// HARNESS-GRAPH-SLICE-2C — graphs/units/run-recover.yaml runs through production runGraph with the default
// `handler:run-recover-decide`; the decision is decideNextRun's. Expected values are literals (rule 11).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultProductionInProcessHandlers } from './in-process-registry.js';
import { runGraph } from './runner.js';

let workDir: string;
beforeEach(() => { workDir = mkdtempSync(join(tmpdir(), 'run-recover-unit-')); });
afterEach(() => { rmSync(workDir, { recursive: true, force: true }); });

const UNIT = join(process.cwd(), 'graphs/units/run-recover.yaml');
let n = 0;
async function exitFor(context: Record<string, unknown>) {
  const state = await runGraph(UNIT, { runId: `run-recover-${++n}`, input: { ask: 'what next', context, prior: {} }, deps: { root: workDir } });
  const out = JSON.parse(String(state.nodes[0]?.output ?? '{}')) as { result?: Record<string, unknown> };
  return { exit: state.path.at(-1), result: out.result ?? {} };
}

const merged = (id: string) => ({ taskId: id, feature: id, status: 'done', stage: 'merged', merged: true });
const lockRace = (id: string) => ({ taskId: id, feature: id, status: 'failed', stage: 'error',
  error: { code: 'SELF_IMPL_FAILED', message: "error: cannot lock ref 'refs/remotes/origin/main': is at abc123" } });
const depFailed = (id: string) => ({ taskId: id, feature: id, status: 'cancelled', error: { code: 'DEP_FAILED', message: 'dependency failed' } });

describe('run-recover@1 — the run supervisor decision as a graph node', () => {
  test('registered by default', () => {
    expect(typeof defaultProductionInProcessHandlers()['run-recover-decide']).toBe('function');
  });

  test('a lock race and its cancelled dependents are re-run', async () => {
    const { exit, result } = await exitFor({ results: [merged('a'), lockRace('b'), depFailed('c')] });
    expect(exit).toBe('rerun');
    expect(result.action).toBe('relaunch');
    expect([...(result.rerunnable as string[])].sort()).toEqual(['b', 'c']);
  });

  test('all merged — nothing to re-run, the decision stops', async () => {
    const { exit, result } = await exitFor({ results: [merged('a')] });
    expect(exit).toBe('needs-human');
    expect(result.action).toBe('stop');
  });

  test('no run results — nothing to decide on', async () => {
    expect((await exitFor({})).exit).toBe('failed');
  });
});
