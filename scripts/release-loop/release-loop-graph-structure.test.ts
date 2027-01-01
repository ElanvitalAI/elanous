// HOT-FILE-SPLIT-RELEASE-LOOP-GRAPH-TEST-A2F394 — split from release-loop-graph.test.ts (behavior-invariant).
import { setDefaultTimeout, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as yaml, stringify as yamlStringify } from 'yaml';
import { decideGraphApproval, runGraph as runGraphActual, type GraphRunOptions, type GraphRunState } from '../../src/graph-runner/runner.js';
import { collectGraphEvents } from '../../src/graph-runner/graph-notify.js';
import { runPrLand as realRunPrLand } from '../../src/cli/pr-cli.js';
import { ClaimsLedger } from '../../src/claims/claims-ledger.js';
import { addItem, setItem } from '../../src/release-loop/checklist.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../src/elanous-config-dir.js';
import { runPublish as realRunPublish } from './publish-node.js';
import { runAutoApprove } from './auto-approve-node.js';
import { classifyGateShadow } from './gate-triage-node.js';
import { runVaultNote } from './vault-note-node.js';
import type { GraphContext } from './node-verdict.js';
import { simCli } from '../../src/ux-sim/in-process-cli.js';
import { runSimKit } from '../../src/ux-sim/simkit/run.js';
import type { GraphNotifySetting, ReleaseGraphNode } from './release-loop-graph.test-harness.js';
// Bun caches static imports across test files, but setDefaultTimeout applies to the importing file only.
// A separate instance registers the harness timeout and isolation hooks for this file without consuming the gate file's registration.
const { runGraph, notifyOnValues, GRAPH_NOTIFY_KNOWN } = await import(
  './release-loop-graph.test-harness.js' + '?structure'
) as typeof import('./release-loop-graph.test-harness.js');

test('release dry-run retains packed-service alongside fail notifications', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-route-notify-'));
  try {
    const path = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
    const state = await runGraph(path, {
      input: { version: '9.9.9', previousVersion: '0.2.3' },
      deps: { root, runBash: async () => { throw new Error('dry-run executed a command'); } }, dryRun: true,
    });
    const graph = yaml(readFileSync(path, 'utf8')) as { nodes: ReleaseGraphNode[] };
    expect(state.path).toContain('packed-service');
    expect(notifyOnValues(graph.nodes.find((node) => node.id === 'gate')?.notify)).toEqual(['fail']);
    expect(notifyOnValues(graph.nodes.find((node) => node.id === 'pwa')?.notify)).toEqual(['fail']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function loadReleaseGraph(path: string): unknown {
  const graph = yaml(readFileSync(path, 'utf8')) as {
    nodes?: Array<Record<string, unknown>>;
    edges?: Array<Record<string, unknown>>;
  };
  return {
    ...graph,
    nodes: graph.nodes?.map((node) => ({
      ...node,
      node_id: node.node_id ?? node.id,
      kind: node.kind ?? node.type,
    })),
  };
}

test('release graph CLI dry-run previews automatic route without executing commands', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-cli-dry-run-'));
  try {
    const run = await simCli(['graph', 'run', 'graphs/release/release-loop.yaml', '--dry-run', '--json', '--input', '{"version":"9.9.9","previousVersion":"0.2.3"}'], {
      mode: 'spawn', allowPaths: [['graph', 'run']], stateRoot: root, cwd: join(import.meta.dir, '../..'), env: { NODE_ENV: 'test' },
    });
    expect(run.exitCode).toBe(0);
    const output = JSON.parse(run.stdout.trim().split('\n').at(-1)!) as { status: string; path: string[]; plannedPath?: string[]; executed: number; pending?: { nodeId: string; message: string } };
    expect(output.status).toBe('awaiting-approval');
    expect(output.path).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-ok', 'gate-cutover-switch', 'traffic-gate-passed', 'pre-prepare-join', 'prepare', 'packed-service', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check', 'auto-approve', 'publish', 'npm-publish', 'release-published-event', 'traffic-npm-published', 'release-post-publish-join', 'verify', 'desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish', 'approve-win-signed-upload']);
    expect(output.plannedPath).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'checklist-gate', 'regression-suite', 'prefetch', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-ok', 'gate-cutover-switch', 'traffic-gate-passed', 'export-check', 'pwa', 'mac-smoke', 'pre-prepare-join', 'prepare', 'packed-service', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check', 'auto-approve', 'publish', 'npm-publish', 'release-published-event', 'traffic-npm-published', 'docs-land', 'version-dev-bump', 'release-post-publish-join', 'verify', 'desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish', 'approve-win-signed-upload']);
    expect(output.pending?.nodeId).toBe('approve-win-signed-upload');
    expect(output.executed).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('graph dry-run previews automatic path without executing commands', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-graph-'));
  try {
    const state = await runGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), {
      input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash: async () => { throw new Error('dry-run executed command'); } }, dryRun: true,
    });
    expect(state.status).toBe('awaiting-approval');
    expect(state.path).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-ok', 'gate-cutover-switch', 'traffic-gate-passed', 'pre-prepare-join', 'prepare', 'packed-service', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check', 'auto-approve', 'publish', 'npm-publish', 'release-published-event', 'traffic-npm-published', 'release-post-publish-join', 'verify', 'desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish', 'approve-win-signed-upload']);
    expect(state.plannedPath).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'checklist-gate', 'regression-suite', 'prefetch', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-ok', 'gate-cutover-switch', 'traffic-gate-passed', 'export-check', 'pwa', 'mac-smoke', 'pre-prepare-join', 'prepare', 'packed-service', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check', 'auto-approve', 'publish', 'npm-publish', 'release-published-event', 'traffic-npm-published', 'docs-land', 'version-dev-bump', 'release-post-publish-join', 'verify', 'desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish', 'approve-win-signed-upload']);
    expect(state.pending?.nodeId).toBe('approve-win-signed-upload');
    expect(state.executed).toBe(0);
    expect(state.nodes.every((node) => !node.executed)).toBe(true);
    expect(JSON.parse(readFileSync(state.statePath, 'utf8')).plannedPath).toEqual(state.plannedPath);
    const graph = loadReleaseGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml')) as { edges: Array<{ from: string; map?: Record<string, string> }> };
    expect(graph.edges.filter((e) => Object.values(e.map ?? {}).includes('publish')).map((e) => e.from)).toEqual(['auto-approve', 'approve-publish']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function elapsedSeconds(startedAt: string | undefined, endedAt: string | undefined): number | null {
  const start = Date.parse(startedAt ?? '');
  const end = Date.parse(endedAt ?? '');
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? (end - start) / 1000 : null;
}

function releaseDurations(state: GraphRunState): { totalSeconds: number | null; gateToPublishSeconds: number | null } {
  const gate = state.nodes.find((node) => node.nodeId === 'gate');
  const publish = state.nodes.find((node) => node.nodeId === 'publish');
  return { totalSeconds: elapsedSeconds(state.startedAt, state.finishedAt),
    gateToPublishSeconds: elapsedSeconds(gate?.endedAt, publish?.startedAt) };
}

test('serial release baseline: RFC #24935 recorded figures (not a live measurement) vs projected savings, and graph boundaries', () => {
  // #24935 measured one 0.2.19 ledger: gate end → publish start ≈663s (11.1m).
  // A1's ≈646s (10.8m) is a projection, not a measured reduction; post-change runs measured: 0.
  const rfc = { measuredPostGateSeconds: 663, projectedA1SavingsSeconds: 646, measuredA1Runs: 0 };
  expect(rfc.measuredPostGateSeconds / 60).toBeCloseTo(11.1, 1);
  expect(rfc.projectedA1SavingsSeconds / 60).toBeCloseTo(10.8, 1);
  expect(rfc.measuredA1Runs).toBe(0);
  expect(rfc.measuredPostGateSeconds - rfc.projectedA1SavingsSeconds).toBe(17);
  expect(releaseDurations({ startedAt: '2026-10-08T00:00:00Z', finishedAt: '2026-10-08T01:15:00Z',
    nodes: [{ nodeId: 'gate', endedAt: '2026-10-08T00:00:00Z' },
      { nodeId: 'publish', startedAt: '2026-10-08T00:11:03Z' }] } as GraphRunState)).toEqual({ totalSeconds: 4500, gateToPublishSeconds: 663 });
  expect(releaseDurations({ nodes: [{ nodeId: 'gate' }, { nodeId: 'publish' }] } as GraphRunState)).toEqual({ totalSeconds: null, gateToPublishSeconds: null });
  const graph = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), 'utf8')) as {
    nodes: Array<{ id: string; type?: string; recipe?: string; needs?: string[]; call?: string }>;
    edges: Array<{ from: string; map?: Record<string, string>; branches?: Record<string, string[]>; join?: string; warning_branches?: string[] }>;
  };
  expect(graph.nodes.find((node) => node.id === 'prefetch')?.recipe).toBe('cmd:docs');
  expect(graph.nodes.find((node) => node.id === 'tui')?.recipe).toBe('cmd:docs');
  expect(graph.nodes.find((node) => node.id === 'docs')?.recipe).toBe('cmd:docs');
  const next = (from: string) => {
    const edge = graph.edges.find((candidate) => candidate.from === from);
    const target = edge?.map?.ok ?? null;
    return target;
  };
  // The historical RFC figures remain a serial measurement; current concurrency is declared on join-node needs.
  expect(next('traffic-gate-passed')).toBeNull();
  expect(['gate', 'gate-cutover-switch', 'receipt-audit', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'cloud-leave-ok', 'cloud-leave-fail', 'pre-prepare-join', 'prepare', 'packed-service', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check', 'auto-approve']
    .map(next)).toEqual(['cloud-leave-ok', null, 'traffic-gate-passed', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate-cutover-switch', 'emergency-switch', 'prepare', 'packed-service', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check', 'auto-approve', 'publish']);
  expect(graph.edges.find((edge) => edge.from === 'cutoff')).toMatchObject({ warning_branches: ['prefetch'] });
  expect(graph.nodes.find((node) => node.id === 'checklist-gate')?.needs).toEqual(['cutoff']);
  expect(graph.nodes.find((node) => node.id === 'prefetch')?.needs).toEqual(['cutoff']);
  expect(graph.nodes.find((node) => node.id === 'export-check')?.needs).toEqual(['traffic-gate-passed']);
  expect(graph.nodes.find((node) => node.id === 'regression-suite')?.needs).toEqual(['cutoff']);
  expect(graph.nodes.find((node) => node.id === 'pre-gate-join')?.needs).toEqual(['checklist-gate', 'regression-suite', 'prefetch']);
  expect(graph.edges.find((edge) => edge.from === 'pre-gate-join')?.map).toEqual({ ok: 'cloud-approval-check', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.nodes.find((node) => node.id === 'pod-reuse-prep')?.call).toBe('pod-reuse-prep@1');
  expect(graph.edges.find((edge) => edge.from === 'cloud-join')?.map).toEqual({ ok: 'pod-reuse-prep', fail: 'cloud-leave-join-fail', error: 'cloud-leave-join-fail' });
  expect(graph.edges.find((edge) => edge.from === 'pod-reuse-prep')?.map).toEqual({ reuse: 'gate', legacy: 'gate', skip: 'gate', failed: 'gate', error: 'gate' });
  expect(graph.edges.find((edge) => edge.from === 'gate')?.map).toEqual({ ok: 'cloud-leave-ok', waived: 'receipt-audit', fail: 'cloud-leave-fail', error: 'cloud-leave-error' });
  expect(graph.nodes.find((node) => node.id === 'emergency-switch')).toMatchObject({ type: 'judge', recipe: 'cmd:emergency-switch' });
  expect(graph.nodes.find((node) => node.id === 'emergency-gate')).toMatchObject({ type: 'gate', recipe: 'cmd:emergency-gate' });
  expect(graph.edges.find((edge) => edge.from === 'emergency-switch')?.map).toMatchObject({ switch: 'emergency-gate', 'stay-normal': 'gate-triage' });
  expect(graph.edges.find((edge) => edge.from === 'emergency-gate')?.map).toEqual({ ok: 'traffic-gate-passed', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'receipt-audit')?.map).toEqual({ ok: 'traffic-gate-passed', fail: 'residual-run', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'residual-run')?.map).toEqual({ ok: 'receipt-audit-recheck', fail: 'emergency-switch', error: 'gate-triage' });
  expect(graph.edges.find((edge) => edge.from === 'gate-heal-decision')?.map)
    .toEqual({ ok: 'gate-same-run-recheck', 'waived-known-issue': 'traffic-gate-passed', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'gate-same-run-recheck')?.map)
    .toEqual({ ok: 'gate', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'traffic-gate-passed')).toMatchObject({
    warning_branches: ['mac-smoke'],
  });
  expect(graph.nodes.find((node) => node.id === 'pre-prepare-join')?.needs).toEqual(['mac-smoke', 'pwa', 'export-check']);
  expect(graph.edges.find((edge) => edge.from === 'pre-prepare-join')?.map).toEqual({ ok: 'prepare', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'tui')?.map).toEqual({ ok: 'docs', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'docs')?.map).toEqual({ ok: 'known-issues', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'auto-approve')?.map).toEqual({ ok: 'publish', fail: 'approve-publish', error: 'approve-publish' });
  expect(graph.edges.find((edge) => edge.from === 'approve-publish')?.map).toEqual({ ok: 'publish', fail: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'publish')?.map).toEqual({ ok: 'npm-publish', partial: 'approve-continue', unknown: 'approve-continue', fail: 'approve-continue', error: 'approve-continue' });
});

test('release notes-check gates approval with a recipe and failure routes', () => {
  const graph = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), 'utf8')) as {
    nodes: Array<{ id: string; type: string; recipe?: string; max_visits: number }>;
    edges: Array<{ from: string; map: Record<string, string> }>;
  };
  const recipes = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8')) as Record<string, { command?: string; timeout_ms?: number }>;
  // source: #65574
  expect(graph.nodes.find((node) => node.id === 'notes-check')).toMatchObject({ id: 'notes-check', type: 'gate', recipe: 'cmd:notes-check', max_visits: 1 });
  // source: #65574
  expect(graph.nodes.find((node) => node.id === 'known-issues')).toMatchObject({ type: 'agent', recipe: 'cmd:known-issues', max_visits: 1 });
  expect(graph.edges.find((edge) => edge.from === 'docs')?.map).toEqual({ ok: 'known-issues', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'known-issues')?.map).toEqual({ ok: 'notes-check', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(recipes['known-issues']).toEqual({ command: 'bun scripts/release-loop/known-issues-node.ts', timeout_ms: 600000 });
  expect(graph.edges.find((edge) => edge.from === 'notes-check')?.map).toEqual({ ok: 'auto-approve', fail: 'notes-repair', error: 'notes-repair' });
  expect(graph.edges.find((edge) => edge.from === 'notes-repair')?.map).toEqual({ ok: 'notes-recheck', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'notes-recheck')?.map).toEqual({ ok: 'auto-approve', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  // source: #65574
  expect(graph.nodes.find((node) => node.id === 'notes-repair')).toMatchObject({ type: 'agent', recipe: 'cmd:docs', max_visits: 1 });
  // source: #65574
  expect(graph.nodes.find((node) => node.id === 'notes-recheck')).toMatchObject({ type: 'gate', recipe: 'cmd:notes-check', max_visits: 1 });
  // source: #65574
  expect(graph.nodes.find((node) => node.id === 'auto-approve')).toMatchObject({ type: 'gate', recipe: 'cmd:auto-approve', max_visits: 1 });
  expect(graph.nodes.find((node) => node.id === 'approve-publish')).toMatchObject({ type: 'hitl', recipe: 'approval:publish' });
  expect(graph.edges.find((edge) => edge.from === 'auto-approve')?.map).toEqual({ ok: 'publish', fail: 'approve-publish', error: 'approve-publish' });
  expect(graph.edges.find((edge) => edge.from === 'approve-publish')?.map).toEqual({ ok: 'publish', fail: 'traffic-failed-restore' });
  expect(recipes['notes-check']).toEqual({ command: 'bun scripts/announce-loop/check-node.ts --json', timeout_ms: 600000 });
  expect(recipes['auto-approve']).toEqual({ command: 'bun scripts/release-loop/auto-approve-node.ts', timeout_ms: 600000 });
});

test('graph recipes carry fail notices and measured long-node timeouts', () => {
  const graph = loadReleaseGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml')) as { nodes: ReleaseGraphNode[] };
  const recipes = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8')) as Record<string, { timeout_ms?: number; command?: string; approval?: string }>;
  expect(graph.nodes.filter((node) => node.max_visits !== 1).map((node) => [node.id, node.max_visits])).toEqual([
    ['gate', 4], ['cloud-leave-ok', 4], ['cloud-leave-fail', 4], ['cloud-leave-error', 4], ['cloud-leave-join-fail', 4],
    ['gate-cutover-switch', 4], ['emergency-switch', 4], ['receipt-audit', 3], ['residual-run', 3], ['receipt-audit-recheck', 3], ['gate-triage', 3],
  ]);
  expect(graph.nodes.filter((node) => notifyOnValues(node.notify).length > 0 && notifyOnValues(node.notify).every((value) => value === 'fail')).map((node) => node.id)).toEqual(['gate', 'pwa', 'prepare', 'pwa-formal-update', 'desktop-win-verdict']);
  expect(graph.nodes.filter((node) => node.max_visits !== 1).map((node) => [node.id ?? node.node_id, node.max_visits])).toEqual([
    ['gate', 4], ['cloud-leave-ok', 4], ['cloud-leave-fail', 4], ['cloud-leave-error', 4], ['cloud-leave-join-fail', 4],
    ['gate-cutover-switch', 4], ['emergency-switch', 4], ['receipt-audit', 3], ['residual-run', 3], ['receipt-audit-recheck', 3], ['gate-triage', 3],
  ]);
  expect(graph.nodes.filter((node) => notifyOnValues(node.notify).length > 0 && notifyOnValues(node.notify).every((value) => value === 'fail')).map((node) => node.id ?? node.node_id)).toEqual(['gate', 'pwa', 'prepare', 'pwa-formal-update', 'desktop-win-verdict']);
  expect(recipes.gate?.timeout_ms).toBe(14_400_000);
  expect(recipes.pwa?.timeout_ms).toBe(1_800_000);
  expect(recipes['pwa-formal-update']?.timeout_ms).toBe(1_800_000);
  expect(recipes.prepare?.timeout_ms).toBe(1_800_000);
  expect(recipes.publish?.approval).toContain('되돌릴 수 없다');
  expect(recipes['publish-command']?.command).toContain('publish-node.ts');
});

test('publish and verify notify on ok and fail, and no node uses an unknown notify value', () => {
  const graph = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), 'utf8')) as { nodes: Array<{ id: string; notify?: GraphNotifySetting }> };
  for (const id of ['publish', 'verify'] as const) {
    const values = notifyOnValues(graph.nodes.find((node) => node.id === id)?.notify);
    expect(values).toContain('ok');
    expect(values).toContain('fail');
  }
  for (const node of graph.nodes) {
    for (const value of notifyOnValues(node.notify)) {
      expect(GRAPH_NOTIFY_KNOWN.has(value)).toBe(true);
    }
  }
  expect(graph.nodes.some((node) => notifyOnValues(node.notify).includes('start'))).toBe(false);
});

test('collectGraphEvents emits exactly one publish event for a fake publish-ok run', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-publish-notify-'));
  try {
    const graphsDir = join(root, 'graphs');
    mkdirSync(graphsDir);
    const releaseGraph = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), 'utf8')) as {
      graph?: { id?: string };
      nodes?: Array<Record<string, unknown>>;
    };
    writeFileSync(join(graphsDir, 'release-loop.yaml'), yamlStringify({
      graph_id: releaseGraph.graph?.id,
      nodes: releaseGraph.nodes?.map((node) => ({ ...node, node_id: node.id })),
    }));
    const runDir = join(root, 'graph-runs', 'release-loop');
    mkdirSync(runDir, { recursive: true });
    const runId = 'run-publish-ok';
    const statePath = join(runDir, `${runId}.json`);
    const state: GraphRunState = {
      graphId: 'release-loop', runId, status: 'done', path: ['publish'],
      nodes: [{ nodeId: 'publish', ok: true, exit: 0, executed: true }],
      executed: 1, dryRun: false, statePath,
    };
    writeFileSync(statePath, JSON.stringify(state));
    const events = collectGraphEvents({ root, graphsDir });
    expect(events).toHaveLength(1);
    expect(events.filter((event) => event.nodeId === 'publish')).toHaveLength(1);
    expect(events[0]).toMatchObject({ graphId: 'release-loop', nodeId: 'publish', kind: 'node', status: 'ok' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real node entrypoints pass commit, candidate and worktree through graph contexts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-real-wiring-'));
  const bin = join(root, 'bin');
  const sha = 'a'.repeat(40);
  const graph = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const calls = join(root, 'calls');
  const trafficFile = join(root, 'traffic.json');
  const originalState = process.env.ELANOUS_STATE_DIR;
  try {
    mkdirSync(bin);
    writeFileSync(calls, '');
    writeFileSync(trafficFile, JSON.stringify({ global: 'green', seats: Object.fromEntries(['OP', 'TC', 'MK', 'UX'].map((seat) => [seat, { perCycle: 8 }])) }));
    const fixture = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.RELEASE_WIRING_ROOT;
const args = process.argv.slice(2);
const tool = path.basename(process.argv[1]);
fs.appendFileSync(path.join(root, 'calls'), tool + ' ' + args.join(' ') + '\\n');
const sha = 'a'.repeat(40);
// A158: prepare and verify both carry an installed-package Nexus first-run receipt for 0.2.4.
const nexusFirstRun = {ok:true,versionLine:'0.2.4 261121_0855 '+'e'.repeat(40),health:200,healthOk:true,app:200,testUniverse:true,pid:12345,ownPidStopped:true,forcedKill:false,exitCode:0};
if (tool === 'git') {
  if (args[0] === 'rev-parse') {
    const revision = args.includes('v0.2.3^{commit}') ? 'b'.repeat(40) : fs.existsSync(path.join(root,'dev-bump.done')) ? 'd'.repeat(40) : fs.existsSync(path.join(root,'release.done')) ? sha : 'c'.repeat(40);
    if (args[1] === 'HEAD' && JSON.parse(fs.readFileSync(path.join(process.cwd(),'package.json'),'utf8')).version === '0.2.5-dev.0') fs.writeFileSync(path.join(root,'dev-bump-head'), revision);
    console.log(revision);
  }
  else if (args[0] === 'ls-tree') {} // the fixture repo tracks no server.json / ACP agent.json manifests
  else if (args[0] === 'show-ref') process.exit(1); // first docs attempt has no local release-docs branch
  else if (args[0] === 'ls-remote') {} // first docs attempt has no remote release-docs branch
  else if (args[0] === 'diff') console.log('release/public/docs/releases/0.2.4.md');
  else if (args[0] === 'show') {
    // version-node reads package.json at the resolved origin/main sha (versionAt(repo, before)), not only at the ref name.
    if (args[1] === 'origin/main:package.json' || /^[0-9a-f]{40}:package\.json$/.test(args[1])) console.log(JSON.stringify({version:fs.existsSync(path.join(root,'dev-bump.done')) ? '0.2.5-dev.0' : fs.existsSync(path.join(root,'release.done')) ? '0.2.4' : '0.2.4-dev.0'}));
    // verifyDevBumpManifests reads the bumped bun.lock root version at the merged main sha.
    else if (/^[0-9a-f]{40}:bun\.lock$/.test(args[1])) console.log(JSON.stringify({workspaces:{'':{name:'fixture',version:fs.existsSync(path.join(root,'dev-bump.done')) ? '0.2.5-dev.0' : fs.existsSync(path.join(root,'release.done')) ? '0.2.4' : '0.2.4-dev.0',dependencies:{}}}}));
    else if (args[1].endsWith(':website/pages.json')) console.log(JSON.stringify({pages:[{id:'using-elanous/tasks-and-intake', source:'release/public/docs/tasks-and-intake.md'}]}));
    else console.log('# 0.2.4\\n\\n[Tasks and intake](tasks-and-intake.md)');
  } else if (args[0] === 'worktree' && args[1] === 'add') {
    const tree = args.includes('--detach') ? args[args.indexOf('--detach') + 1] : args[4];
    fs.mkdirSync(path.join(tree,'release/public/docs/releases'),{recursive:true});
    fs.mkdirSync(path.join(tree,'website'),{recursive:true});
    fs.writeFileSync(path.join(tree,'website/pages.json'),JSON.stringify({pages:[]}));
    if (fs.existsSync(path.join(tree,'release/public/docs/releases/0.2.4.md'))) process.exit(1);
    fs.writeFileSync(path.join(tree,'package.json'),JSON.stringify({name:'fixture',version:fs.existsSync(path.join(root,'release.done')) ? '0.2.4' : '0.2.4-dev.0'},null,2)+'\\n');
    fs.writeFileSync(path.join(tree,'bun.lock'),JSON.stringify({workspaces:{'':{name:'fixture',version:fs.existsSync(path.join(root,'release.done')) ? '0.2.4' : '0.2.4-dev.0',dependencies:{}}}}));
  } else if (args[0] === 'worktree' && args[1] === 'remove') fs.rmSync(args.at(-1),{recursive:true,force:true});
  // status: the dev-bump fail-closed stray-untracked probe; the fixture worktree is clean.
  else if (!['fetch','add','commit','push','status'].includes(args[0])) process.exit(1);
} else if (tool === 'bun') {
  if (args.includes('prepare')) {
    const out = args[args.indexOf('--out')+1];
    if (args[args.indexOf('--source')+1] !== sha || args[args.indexOf('--notes-from')+1] !== 'b'.repeat(40)) process.exit(1);
    fs.mkdirSync(path.join(out,'dist'),{recursive:true});
    fs.writeFileSync(path.join(out,'dist/elanous.tgz'),'candidate');
    for (const name of ['manifest.json','runtime.js','cli.js','package.json']) fs.writeFileSync(path.join(out,'dist',name),'fixture');
    fs.writeFileSync(path.join(root,'release/0.2.4/manifest.json'),JSON.stringify({version:'0.2.4',cutoff:{sha},in:[{sha:'a',title:'Release change',kind:'feat',line:'Release change'}]}));
    console.log(JSON.stringify({manifest:{version:'0.2.4',sourceCommit:sha,distDir:path.join(out,'dist'),publicCommit:'e'.repeat(40),e2e:{ran:true,ok:true,nexusFirstRun}}}));
  } else if (args.includes('publish')) {
    if (!fs.existsSync(path.join(args[args.indexOf('--dir')+1],'dist/elanous.tgz'))) process.exit(1);
    if (!fs.readFileSync(args[args.indexOf('--notes-file')+1],'utf8').includes('https://docs.elanous.ai/using-elanous/tasks-and-intake')) process.exit(1);
    console.log(JSON.stringify({ok:true,published:true,tag:'v0.2.4',assets:[]}));
  } else if (args.includes('verify')) console.log(JSON.stringify({ok:true,notesPage:'ok',
    nexusFirstRun:fs.existsSync(path.join(root,'omit-nexus')) ? undefined : nexusFirstRun}));
  else if (args[1] === 'gh' && args[2] === 'pr' && args[3] === 'ready') console.log('✓ ready: 42');
  else if (args.includes('land') && args.includes('--hold')) console.log('✓ find: NONE\\n✓ upsert-ready: https://github.com/example/repo/pull/42 (새 PR)\\n✓ hold: https://github.com/example/repo/pull/42');
  else if (args.includes('land') && args.includes('--pr')) {
    const expectedHead = args[args.indexOf('--expected-head') + 1];
    if (expectedHead !== fs.readFileSync(path.join(root,'dev-bump-head'),'utf8')) process.exit(1);
    if (args.includes('--commit-message')) fs.writeFileSync(path.join(root,args[args.indexOf('--commit-message')+1] === 'release: 0.2.4' ? 'release.done' : 'dev-bump.done'),'yes');
    console.log('✓ merge: squash https://github.com/example/repo/pull/42');
  }
  else if (args.includes('land')) {
    if (args.includes('--commit-message')) fs.writeFileSync(path.join(root,'release.done'),'yes');
    console.log('✓ find: NONE\\n✓ upsert-ready: https://github.com/example/repo/pull/42 (새 PR)\\n✓ merge: squash https://github.com/example/repo/pull/42');
  }
  else if (args[0] !== 'install' && !args.some((arg) => arg.endsWith('deploy-pages.ts'))) process.exit(1);
} else if (tool === 'bash') console.log('ubuntu:24.04 [upgrade] verdict ok\\ndebian:12 [upgrade] verdict ok');
`;
    for (const tool of ['git', 'bun', 'bash']) {
      writeFileSync(join(bin, tool), fixture);
      chmodSync(join(bin, tool), 0o755);
    }
    process.env.ELANOUS_STATE_DIR = root;
    const env = { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, RELEASE_WIRING_ROOT: root,
      ELANOUS_STATE_DIR: root, ELANOUS_RELEASE_TRAFFIC_FILE: trafficFile };
    const real = async (body: string, opts: { env?: NodeJS.ProcessEnv }) => {
      const nodeId = body.includes('docs-node.ts') ? JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')).nodeId : undefined;
      if (nodeId === 'prefetch') {
        return { exitCode: 0, stdout: '{"outcome":"ok","verdict":"pass","summary":"prefetch fixture"}\n', stderr: '' };
      }
      // The tui node now enters through docs-node.ts (cache join → node-verdict.ts tui fallback); keep the costly TUI check isolated as before.
      if (nodeId === 'tui') {
        return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', summary: 'isolated costly check' }) + '\n', stderr: '' };
      }
      if (body.includes('npm-publish-node.ts')) {
        return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', npm: 'published', summary: 'isolated npm publish fixture' }) + '\n', stderr: '' };
      }
      // The independent HTTPS observer has no public release in this fixture.
      if (body.includes('release-outside-update-check-node.ts')) {
        return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', summary: 'isolated public release check' }) + '\n', stderr: '' };
      }
      // Desktop build/upload/feed (RELEASE-DESKTOP-ASSETS-IN-GRAPH) run electron-builder and cloud uploads; their own tests cover them.
      if (body.includes('desktop-build-node.ts') || body.includes('desktop-assets-upload-node.ts') || body.includes('desktop-feed-release-node.ts')) {
        return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', signed: true, summary: 'isolated desktop release fixture' }) + '\n', stderr: '' };
      }
      // The packed service gate has its own relocation test; this fixture does not build an archive.
      if (body.includes('packed-service-node.ts') || body.includes('node-verdict.ts') || body.includes('gate-node.ts') || body.includes('gate-file-receipt-audit-node.ts') || body.includes('export-check-node.ts') || body.includes('pwa-formal-update-node.ts')) {
        return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', summary: 'isolated costly check' }) + '\n', stderr: '' };
      }
      const run = spawnSync(process.execPath, [join(import.meta.dir, '../..', body.slice(4).split(' ')[0]!), ...body.slice(4).split(' ').slice(1)], {
        cwd: join(import.meta.dir, '../..'), encoding: 'utf8', env: { ...env, ELANOUS_GRAPH_CONTEXT: opts.env?.ELANOUS_GRAPH_CONTEXT },
      });
      return { exitCode: run.status ?? 2, stdout: run.stdout, stderr: run.stderr };
    };
    const first = await runGraph(graph, { input: { version: '0.2.4', previousVersion: '0.2.3' }, deps: { root, runBash: real } });
    expect(first.status).toBe('awaiting-approval');
    expect(first.path.slice(-2)).toEqual(['auto-approve', 'approve-publish']);
    expect(first.pending?.message).toContain('v0.2.4');
    expect(first.nodes.find((node) => node.nodeId === 'notes-check')?.ok).toBe(true);
    const nodeOutputs = first.nodes.filter((node) => node.output !== undefined).map((node) => [node.nodeId,
      JSON.parse(String(node.output).trim().split('\n').at(-1)!)] as const);
    const branchOutputs = Object.values(first.fanOuts ?? {}).flatMap((fanout) => Object.entries(fanout.branches)
      .filter(([, branch]) => branch.output !== undefined)
      .map(([branchId, branch]) => [branchId, JSON.parse(String(branch.output).trim().split('\n').at(-1)!)] as const));
    const outputs = Object.fromEntries([...nodeOutputs, ...branchOutputs]);
    expect(outputs['cut-branch'].commit).toBe(sha);
    expect(outputs.prepare.commit).toBe(sha);
    expect(outputs.prepare.candidate).toEndWith('dist/elanous.tgz');
    expect(outputs.docs.worktree).toEndWith('/tree');
    expect(JSON.parse(String(first.nodes.find((node) => node.nodeId === 'notes-check')?.output))).toMatchObject({ ok: true, checked: { files: 1 + outputs.docs.flipped.length } });
    expect(readFileSync(join(outputs.docs.worktree, 'release/public/docs/releases/0.2.4.md'), 'utf8')).toMatch(/^# 0\.2\.4\n\n## Behavior changes\n\n- Release change\n/);
    expect(JSON.parse(readFileSync(join(outputs.docs.worktree, 'website/pages.json'), 'utf8')).pages).toContainEqual(expect.objectContaining({ id: 'releases/0.2.4' }));
    decideGraphApproval(first.graphId, first.runId, 'approved', 'fixture-approver', root);
    const resumed = await runGraph(graph, { resumeRunId: first.runId, deps: { root, runBash: real } });
    expect(resumed.status).toBe('done');
    const transcript = readFileSync(calls, 'utf8');
    expect(transcript).toContain('pr land --commit-message release: 0.2.4');
    const devBumpHold = transcript.split('\n').find((line) => line.includes('pr land --commit-message version: 0.2.5-dev.0'));
    expect(devBumpHold).toContain('--hold');
    const devBumpHead = readFileSync(join(root, 'dev-bump-head'), 'utf8');
    const readyIndex = transcript.indexOf('gh pr ready 42');
    const pinnedLandIndex = transcript.indexOf('pr land --pr 42 --expected-head');
    expect(readyIndex).toBeGreaterThan(transcript.indexOf(devBumpHold!));
    expect(pinnedLandIndex).toBeGreaterThan(readyIndex);
    expect(transcript.slice(pinnedLandIndex).split('\n')[0]).toContain(`--expected-head ${devBumpHead}`);
    expect(transcript).toContain(`--candidate ${outputs.prepare.candidate}`);
    expect(transcript).toContain(`--cwd ${outputs.docs.worktree}`);
    expect(transcript).toContain('pr land --cwd');
    expect(transcript).toContain('release publish');
    const published = JSON.parse(String(resumed.nodes.find((node) => node.nodeId === 'publish')?.output).trim().split('\n').at(-1)!);
    expect(published.tag).toBe('v0.2.4');
    expect(transcript).toContain('release verify --version 0.2.4');
    // Replay the real verify entrypoint with live notes but no installed-package proof.
    writeFileSync(join(root, 'omit-nexus'), '');
    const verifyContext = join(root, 'verify-without-nexus.json');
    writeFileSync(verifyContext, JSON.stringify({
      input: { version: '0.2.4', previousVersion: '0.2.3' },
      outputs: { 'docs-land': { outcome: 'ok' }, publish: published },
    }));
    const unproven = await real('bun scripts/release-loop/verify-node.ts', { env: { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: verifyContext } });
    expect(unproven.exitCode).toBe(1);
    expect(JSON.parse(unproven.stdout.trim().split('\n').at(-1)!)).toMatchObject({
      outcome: 'fail', verdict: 'fail', summary: 'verify failed: A158 Nexus first-run receipt missing or failed',
    });
    expect(resumed.nodes.find((node) => node.nodeId === 'prepare')?.executed).toBe(true);
    const missing = { input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: { 'version-release': { commit: sha }, prepare: { outcome: 'ok', commit: sha } } };
    const badContext = join(root, 'missing-context.json');
    writeFileSync(badContext, JSON.stringify(missing));
    const rejected = spawnSync(process.execPath, [join(import.meta.dir, 'upgrade-node.ts')], { cwd: join(import.meta.dir, '../..'), encoding: 'utf8', env: { ...env, ELANOUS_GRAPH_CONTEXT: badContext } });
    expect(rejected.status).toBe(2);
    expect(JSON.parse(rejected.stdout.trim().split('\n').at(-1)!).summary).toContain('prepare.candidate required');
    writeFileSync(badContext, JSON.stringify({ ...missing, outputs: { ...missing.outputs, prepare: { outcome: 'ok', candidate: outputs.prepare.candidate } } }));
    const rejectedCommit = spawnSync(process.execPath, [join(import.meta.dir, 'upgrade-node.ts')], { cwd: join(import.meta.dir, '../..'), encoding: 'utf8', env: { ...env, ELANOUS_GRAPH_CONTEXT: badContext } });
    expect(rejectedCommit.status).toBe(2);
    expect(JSON.parse(rejectedCommit.stdout.trim().split('\n').at(-1)!).summary).toContain('prepare.commit required');
    writeFileSync(badContext, JSON.stringify({ ...missing, outputs: { ...missing.outputs, prepare: { outcome: 'ok', commit: sha, candidate: join(root, 'absent.tgz') } } }));
    const rejectedCandidate = spawnSync(process.execPath, [join(import.meta.dir, 'upgrade-node.ts')], { cwd: join(import.meta.dir, '../..'), encoding: 'utf8', env: { ...env, ELANOUS_GRAPH_CONTEXT: badContext } });
    expect(rejectedCandidate.status).toBe(2);
    expect(JSON.parse(rejectedCandidate.stdout.trim().split('\n').at(-1)!).summary).toContain('candidate missing');
    writeFileSync(badContext, JSON.stringify({ ...missing, outputs: { ...missing.outputs, prepare: { outcome: 'ok', commit: 'c'.repeat(40), candidate: outputs.prepare.candidate } } }));
    const rejectedMismatch = spawnSync(process.execPath, [join(import.meta.dir, 'upgrade-node.ts')], { cwd: join(import.meta.dir, '../..'), encoding: 'utf8', env: { ...env, ELANOUS_GRAPH_CONTEXT: badContext } });
    expect(rejectedMismatch.status).toBe(2);
    expect(JSON.parse(rejectedMismatch.stdout.trim().split('\n').at(-1)!).summary).toContain('prepare commit differs from release commit');
    const beforeMissingTree = readFileSync(calls, 'utf8');
    writeFileSync(badContext, JSON.stringify({ input: missing.input, outputs: { publish: { outcome: 'ok', tag: 'v0.2.4' }, docs: { outcome: 'ok', branch: 'release-docs/0.2.4' } } }));
    const rejectedTree = spawnSync(process.execPath, [join(import.meta.dir, 'docs-land-node.ts')], { cwd: join(import.meta.dir, '../..'), encoding: 'utf8', env: { ...env, ELANOUS_GRAPH_CONTEXT: badContext } });
    expect(rejectedTree.status).toBe(2);
    expect(JSON.parse(rejectedTree.stdout.trim().split('\n').at(-1)!).summary).toContain('docs.worktree required');
    expect(readFileSync(calls, 'utf8')).toBe(beforeMissingTree);
  } finally {
    if (originalState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = originalState;
    rmSync(root, { recursive: true, force: true });
  }
}, { timeout: 90_000 });

test('repair 65565 proof runs the CLI and graph alongside main fail notices', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-65565-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-65565-PROOF', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict }).toEqual({ graphStatus: 'done', verdict: 'green' });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-65565-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
// source: 내부 문서 `SIMKIT`
}, 120_000);

test('release graph fail notices and the packed-service route coexist', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-65576-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-65576-PROOF', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict }).toEqual({ graphStatus: 'done', verdict: 'green' });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-65576-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
// source: 내부 문서 `SIMKIT`
}, 120_000);

// PR #65565 historical assertions retained beside main current-route checks.
describe("PR-65565 historical graph assertions", () => {
test('serial release baseline: RFC #24935 recorded figures (not a live measurement) vs projected savings, and graph boundaries', () => {
  // #24935 measured one 0.2.19 ledger: gate end → publish start ≈663s (11.1m).
  // A1's ≈646s (10.8m) is a projection, not a measured reduction; post-change runs measured: 0.
  const rfc = { measuredPostGateSeconds: 663, projectedA1SavingsSeconds: 646, measuredA1Runs: 0 };
  expect(rfc.measuredPostGateSeconds / 60).toBeCloseTo(11.1, 1);
  expect(rfc.projectedA1SavingsSeconds / 60).toBeCloseTo(10.8, 1);
  expect(rfc.measuredA1Runs).toBe(0);
  expect(rfc.measuredPostGateSeconds - rfc.projectedA1SavingsSeconds).toBe(17);
  expect(releaseDurations({ startedAt: '2026-10-08T00:00:00Z', finishedAt: '2026-10-08T01:15:00Z',
    nodes: [{ nodeId: 'gate', endedAt: '2026-10-08T00:00:00Z' },
      { nodeId: 'publish', startedAt: '2026-10-08T00:11:03Z' }] } as GraphRunState)).toEqual({ totalSeconds: 4500, gateToPublishSeconds: 663 });
  expect(releaseDurations({ nodes: [{ nodeId: 'gate' }, { nodeId: 'publish' }] } as GraphRunState)).toEqual({ totalSeconds: null, gateToPublishSeconds: null });
  const graph = loadReleaseGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml')) as {
    nodes: Array<{ node_id: string; recipe?: string; needs?: string[]; call?: string }>;
    edges: Array<{ from: string; map?: Record<string, string>; branches?: Record<string, string[]>; join?: string; warning_branches?: string[] }>;
  };
  expect(graph.nodes.find((node) => node.node_id === 'prefetch')?.recipe).toBe('cmd:docs');
  expect(graph.nodes.find((node) => node.node_id === 'tui')?.recipe).toBe('cmd:docs');
  expect(graph.nodes.find((node) => node.node_id === 'docs')?.recipe).toBe('cmd:docs');
  const next = (from: string) => {
    const edge = graph.edges.find((candidate) => candidate.from === from);
    const target = edge?.map?.ok ?? null;
    if (target !== 'packed-service') return target;
    return graph.edges.find((candidate) => candidate.from === target)?.map?.ok ?? null;
  };
  // The historical RFC figures remain a serial measurement; current concurrency is declared on join-node needs.
  expect(next('traffic-gate-passed')).toBeNull();
  expect(['gate', 'gate-cutover-switch', 'receipt-audit', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'cloud-leave-ok', 'cloud-leave-fail', 'pre-prepare-join', 'prepare', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check', 'auto-approve']
    .map(next)).toEqual(['cloud-leave-ok', null, 'traffic-gate-passed', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate-cutover-switch', 'emergency-switch', 'prepare', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check', 'auto-approve', 'publish']);
  expect(graph.edges.find((edge) => edge.from === 'cutoff')).toMatchObject({ warning_branches: ['prefetch'] });
  expect(graph.nodes.find((node) => node.node_id === 'checklist-gate')?.needs).toEqual(['cutoff']);
  expect(graph.nodes.find((node) => node.node_id === 'prefetch')?.needs).toEqual(['cutoff']);
  expect(graph.nodes.find((node) => node.node_id === 'export-check')?.needs).toEqual(['traffic-gate-passed']);
  expect(graph.nodes.find((node) => node.node_id === 'regression-suite')?.needs).toEqual(['cutoff']);
  expect(graph.nodes.find((node) => node.node_id === 'pre-gate-join')?.needs).toEqual(['checklist-gate', 'regression-suite', 'prefetch']);
  expect(graph.edges.find((edge) => edge.from === 'pre-gate-join')?.map).toEqual({ ok: 'cloud-approval-check', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.nodes.find((node) => node.node_id === 'pod-reuse-prep')?.call).toBe('pod-reuse-prep@1');
  expect(graph.edges.find((edge) => edge.from === 'cloud-join')?.map).toEqual({ ok: 'pod-reuse-prep', fail: 'cloud-leave-join-fail', error: 'cloud-leave-join-fail' });
  expect(graph.edges.find((edge) => edge.from === 'pod-reuse-prep')?.map).toEqual({ reuse: 'gate', legacy: 'gate', skip: 'gate', failed: 'gate', error: 'gate' });
  expect(graph.edges.find((edge) => edge.from === 'gate')?.map).toEqual({ ok: 'cloud-leave-ok', waived: 'receipt-audit', fail: 'cloud-leave-fail', error: 'cloud-leave-error' });
  expect(graph.nodes.find((node) => node.node_id === 'emergency-switch')).toMatchObject({ kind: 'judge', recipe: 'cmd:emergency-switch' });
  expect(graph.nodes.find((node) => node.node_id === 'emergency-gate')).toMatchObject({ kind: 'gate', recipe: 'cmd:emergency-gate' });
  expect(graph.edges.find((edge) => edge.from === 'emergency-switch')?.map).toMatchObject({ switch: 'emergency-gate', 'stay-normal': 'gate-triage' });
  expect(graph.edges.find((edge) => edge.from === 'emergency-gate')?.map).toEqual({ ok: 'traffic-gate-passed', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'receipt-audit')?.map).toEqual({ ok: 'traffic-gate-passed', fail: 'residual-run', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'residual-run')?.map).toEqual({ ok: 'receipt-audit-recheck', fail: 'emergency-switch', error: 'gate-triage' });
  expect(graph.edges.find((edge) => edge.from === 'gate-heal-decision')?.map)
    .toEqual({ ok: 'gate-same-run-recheck', 'waived-known-issue': 'traffic-gate-passed', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'gate-same-run-recheck')?.map)
    .toEqual({ ok: 'gate', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'traffic-gate-passed')).toMatchObject({
    warning_branches: ['mac-smoke'],
  });
  expect(graph.nodes.find((node) => node.node_id === 'pre-prepare-join')?.needs).toEqual(['mac-smoke', 'pwa', 'export-check']);
  expect(graph.edges.find((edge) => edge.from === 'pre-prepare-join')?.map).toEqual({ ok: 'prepare', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'tui')?.map).toEqual({ ok: 'docs', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'docs')?.map).toEqual({ ok: 'known-issues', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'auto-approve')?.map).toEqual({ ok: 'publish', fail: 'approve-publish', error: 'approve-publish' });
  expect(graph.edges.find((edge) => edge.from === 'approve-publish')?.map).toEqual({ ok: 'publish', fail: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'publish')?.map).toEqual({ ok: 'npm-publish', partial: 'approve-continue', unknown: 'approve-continue', fail: 'approve-continue', error: 'approve-continue' });
});

test('release notes-check gates approval with a recipe and failure routes', () => {
  const graph = loadReleaseGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml')) as {
    nodes: Array<{ node_id: string; kind: string; recipe?: string; max_visits: number }>;
    edges: Array<{ from: string; map: Record<string, string> }>;
  };
  const recipes = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8')) as Record<string, { command?: string; timeout_ms?: number }>;
  expect(graph.nodes.find((node) => node.node_id === 'notes-check')).toMatchObject({ node_id: 'notes-check', kind: 'gate', recipe: 'cmd:notes-check', max_visits: 1 });
  expect(graph.nodes.find((node) => node.node_id === 'known-issues')).toMatchObject({ kind: 'agent', recipe: 'cmd:known-issues', max_visits: 1 });
  expect(graph.edges.find((edge) => edge.from === 'docs')?.map).toEqual({ ok: 'known-issues', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'known-issues')?.map).toEqual({ ok: 'notes-check', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(recipes['known-issues']).toEqual({ command: 'bun scripts/release-loop/known-issues-node.ts', timeout_ms: 600000 });
  expect(graph.edges.find((edge) => edge.from === 'notes-check')?.map).toEqual({ ok: 'auto-approve', fail: 'notes-repair', error: 'notes-repair' });
  expect(graph.edges.find((edge) => edge.from === 'notes-repair')?.map).toEqual({ ok: 'notes-recheck', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'notes-recheck')?.map).toEqual({ ok: 'auto-approve', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.nodes.find((node) => node.node_id === 'notes-repair')).toMatchObject({ kind: 'agent', recipe: 'cmd:docs', max_visits: 1 });
  expect(graph.nodes.find((node) => node.node_id === 'notes-recheck')).toMatchObject({ kind: 'gate', recipe: 'cmd:notes-check', max_visits: 1 });
  expect(graph.nodes.find((node) => node.node_id === 'auto-approve')).toMatchObject({ kind: 'gate', recipe: 'cmd:auto-approve', max_visits: 1 });
  expect(graph.nodes.find((node) => node.node_id === 'approve-publish')).toMatchObject({ kind: 'hitl', recipe: 'approval:publish' });
  expect(graph.edges.find((edge) => edge.from === 'auto-approve')?.map).toEqual({ ok: 'publish', fail: 'approve-publish', error: 'approve-publish' });
  expect(graph.edges.find((edge) => edge.from === 'approve-publish')?.map).toEqual({ ok: 'publish', fail: 'traffic-failed-restore' });
  expect(recipes['notes-check']).toEqual({ command: 'bun scripts/announce-loop/check-node.ts --json', timeout_ms: 600000 });
  expect(recipes['auto-approve']).toEqual({ command: 'bun scripts/release-loop/auto-approve-node.ts', timeout_ms: 600000 });
});

test('historical graph recipe fail notices and timeouts stay intact', () => {
  const graph = loadReleaseGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml')) as { nodes: ReleaseGraphNode[] };
  const recipes = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8')) as Record<string, { timeout_ms?: number; command?: string; approval?: string }>;
  expect(graph.nodes.filter((node) => node.max_visits !== 1).map((node) => [node.node_id, node.max_visits])).toEqual([
    ['gate', 4], ['cloud-leave-ok', 4], ['cloud-leave-fail', 4], ['cloud-leave-error', 4], ['cloud-leave-join-fail', 4],
    ['gate-cutover-switch', 4], ['emergency-switch', 4], ['receipt-audit', 3], ['residual-run', 3], ['receipt-audit-recheck', 3], ['gate-triage', 3],
  ]);
  expect(graph.nodes.filter((node) => notifyOnValues(node.notify).length > 0 && notifyOnValues(node.notify).every((value) => value === 'fail')).map((node) => node.node_id)).toEqual(['gate', 'pwa', 'prepare', 'pwa-formal-update', 'desktop-win-verdict']);
  expect(recipes.gate?.timeout_ms).toBe(14_400_000);
  expect(recipes.pwa?.timeout_ms).toBe(1_800_000);
  expect(recipes['pwa-formal-update']?.timeout_ms).toBe(1_800_000);
  expect(recipes.prepare?.timeout_ms).toBe(1_800_000);
  expect(recipes.publish?.approval).toContain('되돌릴 수 없다');
  expect(recipes['publish-command']?.command).toContain('publish-node.ts');
});
});
