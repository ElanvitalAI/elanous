import { expect, spyOn, test } from 'bun:test';
import * as childProcess from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runPregateBoardEdge, runPregateTicks } from '../../ux-sim/sim-world/fleet/fleet-conductor-pregate-fail-edge.js';
import { fleetConductorGraphPath } from './graph-nodes.js';

test('a timed-out pregate reaches pass, notify and report, then the next tick recovers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pregate-fail-edge-'));
  try {
    const { timeout, recovery, missingEdges } = await runPregateTicks(root, true);
    expect(timeout.tail).toEqual(['pregate', 'pass', 'notify', 'report', 'done']);
    expect(timeout.status).toBe('done');
    expect(timeout.reason).toContain('timed out after 120000 ms');
    expect(timeout.ready).toEqual([81]);
    expect(timeout.report).toMatchObject({ run: 'timeout-tick', pregateFailure: 'Command failed: timed out after 120000 ms' });
    expect(timeout.lockReleased).toBe(true);
    expect(recovery?.status).toBe('done');
    expect(recovery?.ready).toEqual([81, 82]);
    expect(recovery?.report.run).toBe('recovery-tick');
    expect(recovery?.report).not.toHaveProperty('pregateFailure');
    expect(missingEdges).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('all nonterminal fleet conductor nodes map ok, error and fail', () => {
  const graph = parse(readFileSync(fleetConductorGraphPath(), 'utf8')) as {
    nodes: { node_id: string }[]; terminal_nodes: string[];
    edges: { from: string; map: Record<string, string> }[];
  };
  const missing = graph.nodes.filter(node => !graph.terminal_nodes.includes(node.node_id)).flatMap(({ node_id }) => {
    const edge = graph.edges.find(entry => entry.from === node_id);
    return ['ok', 'error', 'fail'].filter(outcome => !edge?.map[outcome]).map(outcome => `${node_id}:${outcome}`);
  });
  expect(missing).toEqual([]);
});

test('pregate repairs resolve a three-board duplicate once and defer the remaining PR on budget exhaustion', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pregate-board-edge-'));
  const spawn = spyOn(childProcess, 'spawnSync');
  try {
    const result = await runPregateBoardEdge(root);
    expect(result.registered).toEqual([[81, '0.4.15'], [82, '0.4.8']]);
    expect(result.rejected).toBe(0);
    expect(result.repairCalls).toEqual([[81], [82]]);
    expect(spawn.mock.calls.length).toBeLessThanOrEqual(0);
    // The simulated PR views are the only requests that would enter the gh subprocess boundary.
    expect(result.views.flat().length).toBeLessThanOrEqual(2);
    expect(result.first.out).toMatchObject({ outcome: 'ok', deferred: 1, summary: 'Pregate budget exhausted; deferred 1 PR(s) to the next tick' });
    expect(result.first.repairs).toEqual(['LAND-REPAIR-81', null]);
    expect(result.second.repairs).toEqual(['LAND-REPAIR-81', 'LAND-REPAIR-82']);
    expect(result.target).toEqual(['LAND-REPAIR-82']);
    expect(result.duplicates).toEqual([1, 1, 1]);
  } finally {
    spawn.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
