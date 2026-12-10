import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGoalDecompose, type FleetDecomposePorts } from './fleet-decompose-graph.js';
import { loadFleetDecomposePolicy } from './fleet-decompose.js';

test('graph abort with a worktree cause retries within the real decompose graph', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-retry-sim-'));
  const launches: string[] = []; const retries: string[] = [];
  const plan = { subcells: ['A', 'B'].map((id) => ({ id: `CELL-${id}`, title: id, files: [`src/${id}.ts`], done_when: 'test passes', depends_on: [], sim: `eln sim new worker/${id} --cell CELL-${id}` })) };
  const ports: FleetDecomposePorts = {
    policy: loadFleetDecomposePolicy(), fileExists: () => true, pathState: () => 'file', listFiles: () => [], radiusOf: () => [], pastFailures: () => 9,
    llm: async () => JSON.stringify(plan), register: async () => ({ ok: true, detail: 'ok' }),
    runSubCell: async (sub, attempt) => {
      launches.push(`${sub.id}#${attempt}`);
      return sub.id === 'CELL-A' && attempt === 1
        ? { ok: false, pr: null, summary: 'incomplete blocked · graph error · engine graph · failed node checkout (git): worktree locked' }
        : { ok: true, pr: 42, summary: 'done' };
    },
    onInfraRetry: (_sub, cause) => { retries.push(cause); },
    verifyParent: async () => ({ verdict: 'pass', detail: 'ok' }), raiseCard: async () => ({ ok: true, id: 'x', detail: 'ok' }),
    markBlocked: async () => ({ ok: true, detail: 'ok' }),
  };
  try {
    const out = await runGoalDecompose({ id: 'CELL', goal: 'CELL big goal' }, ports, { root });
    expect(out.terminal).toBe('decomposed');
    expect(launches.filter((x) => x.startsWith('CELL-A'))).toEqual(['CELL-A#1', 'CELL-A#2']);
    expect(retries).toHaveLength(1);
    expect(out.summary).toContain('failed node checkout (git): worktree locked');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('infra retry budget is bounded and goal errors use the normal budget', async () => {
  const { runLane } = await import('./fleet-decompose.js');
  const policy = loadFleetDecomposePolicy();
  const lane = { lane: 'lane', wave: 0, serial: false, subcells: ['CELL-A'] };
  const sub = { id: 'CELL-A', title: 'a', files: ['src/a.ts'], doneWhen: 'test', dependsOn: [], sim: 'sim' };
  const opts = { infraRetries: policy.fanOut.infraRetries, infraPatterns: policy.fanOut.infraErrorPatterns };
  const infra = await runLane(lane, new Map([[sub.id, sub]]), policy.fanOut.subcellAttempts, async () => ({ ok: false, pr: null, summary: 'graph error · failed node checkout (git): worktree locked' }), opts);
  expect(infra.tries.length).toBe(policy.fanOut.infraRetries + 1);
  expect(infra.autopsy).toContain('worktree locked');
  const goal = await runLane(lane, new Map([[sub.id, sub]]), policy.fanOut.subcellAttempts, async () => ({ ok: false, pr: null, summary: 'graph error · failed node verify (gate): assertion failed' }), opts);
  expect(goal.tries.length).toBe(policy.fanOut.subcellAttempts);
  expect(goal.autopsy).toContain('assertion failed');
});

test('a contract-less parent whose plan names an unregistered sim world is re-planned at verify, never registered (#43818 r4)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-legacy-world-'));
  const registered: string[] = [];
  const plan = { subcells: ['A', 'B'].map((id) => ({ id: `CELL-${id}`, title: id, files: [`src/${id}.ts`], done_when: 'test passes', depends_on: [], sim: `eln sim new nowhere/S-${id} --cell CELL-${id}` })) };
  const ports: FleetDecomposePorts = {
    policy: loadFleetDecomposePolicy(), fileExists: () => true, pathState: () => 'file', listFiles: () => [], radiusOf: () => [], pastFailures: () => 9,
    llm: async () => JSON.stringify(plan), register: async (sub) => { registered.push(sub.id); return { ok: true, detail: 'ok' }; },
    runSubCell: async () => ({ ok: true, pr: 1, summary: 'done' }),
    verifyParent: async () => ({ verdict: 'pass', detail: 'ok' }), raiseCard: async () => ({ ok: true, id: 'x', detail: 'ok' }),
    markBlocked: async () => ({ ok: true, detail: 'ok' }),
  };
  try {
    const out = await runGoalDecompose({ id: 'CELL', goal: 'CELL big goal' }, ports, { root });
    expect(out.terminal).not.toBe('decomposed');
    expect(registered).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
