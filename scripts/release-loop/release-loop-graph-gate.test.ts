// HOT-FILE-SPLIT-RELEASE-LOOP-GRAPH-TEST-A2F394 — split from release-loop-graph.test.ts (behavior-invariant).
import { setDefaultTimeout, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as yaml } from 'yaml';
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
import type { GraphNotifySetting, ReleaseGraphNode } from './release-loop-graph.test-harness.js';
// Bun caches static imports across test files, but setDefaultTimeout applies to the importing file only.
// A separate instance registers the harness timeout and isolation hooks for this file even when run after release-loop-graph-publish.test.ts.
const {
  runPrLand, runPublish, runGraph, graphPath,
  elapsedSeconds, releaseDurations, notifyOnValues, GRAPH_NOTIFY_KNOWN,
} = await import(
  './release-loop-graph.test-harness.js' + '?gate'
) as typeof import('./release-loop-graph.test-harness.js');

test('cutoff routes through checklist-gate before the costly gate', () => {
  const graph = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), 'utf8')) as {
    nodes: Array<{ id: string; type: string; recipe?: string; max_visits: number; needs?: string[] }>;
    edges: Array<{ from: string; map: Record<string, string>; branches?: Record<string, string[]>; warning_branches?: string[] }>;
  };
  const recipes = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8')) as Record<string, { command?: string; timeout_ms?: number }>;
  // source: #22256 - checklist gate visit bound.
  expect(graph.nodes.find((node) => node.id === 'checklist-gate')).toMatchObject({ type: 'gate', recipe: 'cmd:checklist-gate', max_visits: 1 });
  expect(graph.edges.find((edge) => edge.from === 'cutoff')?.map).toEqual({ fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'export-check')).toBeUndefined();
  expect(graph.nodes.find((node) => node.id === 'regression-suite')?.needs).toEqual(['cutoff']);
  expect(graph.nodes.find((node) => node.id === 'pre-gate-join')?.needs).toEqual(['checklist-gate', 'regression-suite', 'prefetch']);
  expect(graph.edges.find((edge) => edge.from === 'checklist-gate')).toBeUndefined();
  expect(recipes['checklist-gate']).toEqual({ command: 'bun scripts/release-loop/checklist-gate-node.ts', timeout_ms: 600000 });
  // source: #35909 - same-run recheck visit bound.
  expect(graph.nodes.find((node) => node.id === 'gate-same-run-recheck')).toMatchObject({ type: 'gate', recipe: 'cmd:gate-same-run-recheck', max_visits: 1 });
  expect(recipes['gate-same-run-recheck']).toEqual({ command: 'bun scripts/release-loop/gate-same-run-recheck-node.ts', timeout_ms: 600000 });
  // source: #35950 - M2.1 visit bounds derive from receipt-audit to residual-run to re-audit paths; gate permits repair/recheck returns.
  expect(graph.nodes.find((node) => node.id === 'receipt-audit')).toMatchObject({ type: 'gate', recipe: 'cmd:receipt-audit', max_visits: 3 });
  // source: #35950 - M2.1 visit bounds derive from receipt-audit to residual-run to re-audit paths; gate permits repair/recheck returns.
  expect(graph.nodes.find((node) => node.id === 'residual-run')).toMatchObject({ type: 'gate', recipe: 'cmd:gate', max_visits: 3 });
  // source: #35950 - M2.1 visit bounds derive from receipt-audit to residual-run to re-audit paths; gate permits repair/recheck returns.
  expect(graph.nodes.find((node) => node.id === 'receipt-audit-recheck')).toMatchObject({ type: 'gate', recipe: 'cmd:receipt-audit', max_visits: 3 });
  // source: #35950 - M2.1 visit bounds derive from receipt-audit to residual-run to re-audit paths; gate permits repair/recheck returns.
  expect(recipes['receipt-audit']).toEqual({ command: 'bun scripts/release-loop/gate-file-receipt-audit-node.ts', timeout_ms: 1_800_000 });
});

test('RELEASE-GRAPH-RECEIPT-AUDIT: missing file receipts run a residual gate and repeat the audit before traffic resumes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-file-receipt-residual-'));
  let audits = 0;
  try {
    const state = await runGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), {
      input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash: async (_body, options) => {
        const nodeId = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')).nodeId as string;
        if (nodeId === 'receipt-audit' && ++audits === 1)
          return { exitCode: 1, stdout: '{"outcome":"fail","verdict":"fail","summary":"missing file receipts"}\n', stderr: '' };
        return { exitCode: 0, stdout: '{"outcome":"ok","verdict":"pass","summary":"fixture"}\n', stderr: '' };
      } },
    });
    expect(state.path.slice(0, 16)).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-ok',
      'gate-cutover-switch', 'receipt-audit', 'residual-run', 'receipt-audit-recheck']);
    expect(state.status).toBe('done');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('RELEASE-GRAPH-FANOUT: checklist gate overlaps prefetch and its failure restores traffic', async () => {
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const nodeTimes = new Map<string, { start: number; end: number }>();
  const run = async (checklistFails: boolean) => {
    const root = mkdtempSync(join(tmpdir(), 'release-checklist-prefetch-fanout-'));
    try {
      const state = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash: async (_body, options) => {
        const nodeId = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')).nodeId as string;
        const start = performance.now();
        if (nodeId === 'checklist-gate') await Bun.sleep(120);
        if (nodeId === 'prefetch') await Bun.sleep(80);
        const end = performance.now();
        nodeTimes.set(nodeId, { start, end });
        const fail = checklistFails && nodeId === 'checklist-gate';
        return { exitCode: fail ? 1 : 0, stdout: JSON.stringify({ outcome: fail ? 'fail' : 'ok', verdict: fail ? 'fail' : 'pass', summary: 'fixture' }) + '\n', stderr: '' };
      } } });
      return state;
    } finally { rmSync(root, { recursive: true, force: true }); }
  };
  const passed = await run(false);
  const checklist = nodeTimes.get('checklist-gate')!;
  const prefetch = nodeTimes.get('prefetch')!;
  expect(checklist.start).toBeLessThan(prefetch.end);
  expect(prefetch.start).toBeLessThan(checklist.end);
  expect(passed.fanOuts?.['cutoff:ok']?.branches).toMatchObject({
    'checklist-gate': { status: 'done' }, prefetch: { status: 'done' },
  });
  nodeTimes.clear();
  const failed = await run(true);
  expect(failed.path).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'traffic-failed-restore', 'failed']);
  expect(failed.fanOuts?.['cutoff:ok']?.branches['checklist-gate']).toMatchObject({ status: 'failed' });
  expect(failed.path).not.toContain('gate');
}, 15_000);

test('public export check fails after gate and blocks prepare/publish', async () => {
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const graph = yaml(readFileSync(graphPath, 'utf8')) as {
    nodes: Array<{ id: string; type: string; recipe?: string; max_visits: number; needs?: string[] }>;
    edges: Array<{ from: string; map: Record<string, string>; branches?: Record<string, string[]>; warning_branches?: string[] }>;
  };
  const recipes = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8')) as Record<string, { command?: string; timeout_ms?: number }>;
  // 출처: #35805 release graph visit bound
  expect(graph.nodes.find((node) => node.id === 'export-check')).toMatchObject({ type: 'gate', recipe: 'cmd:export-check', max_visits: 1 });
  // 출처: #35805 release graph visit bound
  expect(graph.nodes.find((node) => node.id === 'mac-smoke')).toMatchObject({ type: 'gate', recipe: 'cmd:mac-smoke', max_visits: 1 });
  expect(graph.edges.find((edge) => edge.from === 'export-check')).toBeUndefined();
  expect(graph.nodes.find((node) => node.id === 'regression-suite')?.needs).toEqual(['cutoff']);
  expect(graph.nodes.find((node) => node.id === 'pre-gate-join')?.needs).toEqual(['checklist-gate', 'regression-suite', 'prefetch']);
  expect(graph.edges.find((edge) => edge.from === 'gate')?.map).toEqual({ ok: 'cloud-leave-ok', waived: 'receipt-audit', fail: 'cloud-leave-fail', error: 'cloud-leave-error' });
  expect(recipes['mac-smoke']).toEqual({ command: 'bun scripts/release-loop/mac-smoke-node.ts', timeout_ms: 1_800_000 });
  expect(recipes['export-check']).toEqual({ command: 'bun scripts/release-loop/export-check-node.ts', timeout_ms: 1_800_000 });
  const root = mkdtempSync(join(tmpdir(), 'release-export-failed-'));
  try {
    const state = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash: async (body) => ({
      exitCode: body.includes('export-check-node.ts') ? 1 : 0,
      stdout: JSON.stringify(body.includes('export-check-node.ts') ? { outcome: 'fail', verdict: 'fail', summary: 'leak', step: 'export', tail: 'leak' } : { outcome: 'ok', verdict: 'pass', summary: 'fake' }) + '\n', stderr: '',
    }) } });
    expect(state.status).toBe('failed');
    expect(state.path).toContain('gate');
    expect(state.path).toContain('pre-prepare-join');
    expect(state.path).not.toContain('prepare');
    expect(state.path).not.toContain('publish');
    expect(state.fanOuts?.['cutoff:ok']?.branches).toMatchObject({ 'checklist-gate': { status: 'done' }, prefetch: { status: 'done' } });
    expect(state.fanOuts?.['traffic-gate-passed:ok']?.branches['export-check']).toMatchObject({ status: 'failed' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mac-smoke fail and error are warning-only: the graph continues to pwa and publishing', async () => {
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  for (const outcome of ['fail', 'error'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'release-mac-smoke-failed-'));
    try {
      const state = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash: async (body) => ({
        exitCode: body.includes('mac-smoke-node.ts') ? outcome === 'fail' ? 1 : 2 : 0,
        stdout: JSON.stringify(body.includes('mac-smoke-node.ts') ? { outcome, verdict: 'fail', summary: '측정 불가' } : { outcome: 'ok', verdict: 'pass', summary: 'fake' }) + '\n', stderr: '',
      }) } });
      expect(state.status).toBe('done');
      expect(state.path).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-ok', 'gate-cutover-switch', 'receipt-audit', 'traffic-gate-passed', 'pre-prepare-join', 'prepare', 'packed-service', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check', 'auto-approve', 'publish', 'npm-publish', 'release-published-event', 'traffic-npm-published', 'release-post-publish-join', 'verify', 'desktop-build', 'desktop-win-sign', 'desktop-assets-upload', 'desktop-feed-release', 'release-outside-update-check', 'traffic-verify-complete', 'pwa-formal-update', 'vault-note', 'release-story', 'ops-upgrade', 'release-showcase', 'desktop-win-verdict', 'done']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('GATE-NODES-PARALLEL: a crashed or failed prefetch node never stops the release — the graph continues to the gate', async () => {
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  for (const outcome of ['fail', 'error'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'release-prefetch-failed-'));
    try {
      const state = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash: async (body, opts) => {
        const prefetch = body.includes('docs-node.ts') && JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')).nodeId === 'prefetch';
        return prefetch ? { exitCode: outcome === 'fail' ? 1 : 2, stdout: '', stderr: 'worker spawn error' }
          : { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', summary: 'fake' }) + '\n', stderr: '' };
      } } });
      expect(state.path.slice(0, 14)).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-ok', 'gate-cutover-switch', 'receipt-audit']);
      expect(state.status).toBe('done');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('RELEASE-GRAPH-FANOUT: post-publish main writers serialize and join failures report after both finish', async () => {
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const graph = yaml(readFileSync(graphPath, 'utf8')) as {
    nodes: Array<{ id: string; needs?: string[]; resource_locks?: string[] }>;
    edges: Array<{ from: string; map?: Record<string, string>; branches?: Record<string, string[]>; join?: string }>;
  };
  expect(graph.edges.find((edge) => edge.from === 'traffic-npm-published')?.map).toBeUndefined();
  expect(graph.nodes.find((node) => node.id === 'release-post-publish-join')?.needs).toEqual(['docs-land', 'version-dev-bump']);
  expect(graph.nodes.find((node) => node.id === 'docs-land')?.resource_locks).toEqual(['main-write']);
  expect(graph.nodes.find((node) => node.id === 'version-dev-bump')?.resource_locks).toEqual(['main-write']);
  expect(graph.edges.find((edge) => edge.from === 'release-post-publish-join')?.map).toEqual({ ok: 'verify', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'verify')?.map).toEqual({ ok: 'desktop-build', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'traffic-verify-complete')?.map).toEqual({ ok: 'pwa-formal-update', fail: 'pwa-formal-update', error: 'pwa-formal-update' });
  expect(graph.nodes.find((node) => node.id === 'pwa-formal-update')).toMatchObject({ type: 'gate', recipe: 'cmd:pwa-formal-update' });
  expect(graph.edges.find((edge) => edge.from === 'pwa-formal-update')?.map).toEqual({ ok: 'vault-note', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  for (const [failing, nodeId] of [['docs-land-node.ts', 'docs-land'], ['version-node.ts dev-bump', 'version-dev-bump'], ['verify-node.ts', 'verify']] as const) {
    const root = mkdtempSync(join(tmpdir(), 'release-devbump-always-'));
    try {
      let activeMainWriters = 0;
      let maxActiveMainWriters = 0;
      let signalFirstMainWriter!: () => void;
      const firstMainWriterStarted = new Promise<void>((resolve) => { signalFirstMainWriter = resolve; });
      let releaseFirstMainWriter!: () => void;
      const firstMainWriterBarrier = new Promise<void>((resolve) => { releaseFirstMainWriter = resolve; });
      let firstMainWriterHeld = false;
      let secondMainWriterStarted = false;
      const mainWriterCalls = { docsLand: 0, versionDevBump: 0 };
      const statePromise = runGraph(graphPath, {
        input: { version: '9.9.9', previousVersion: '0.2.3' },
        deps: { root, runBash: async (body) => {
          const docsLand = body.includes('docs-land-node.ts');
          const versionDevBump = body.includes('version-node.ts dev-bump');
          if (docsLand || versionDevBump) {
            if (docsLand) mainWriterCalls.docsLand++;
            if (versionDevBump) mainWriterCalls.versionDevBump++;
            activeMainWriters++;
            maxActiveMainWriters = Math.max(maxActiveMainWriters, activeMainWriters);
            if (!firstMainWriterHeld) {
              firstMainWriterHeld = true;
              signalFirstMainWriter();
              await firstMainWriterBarrier;
            } else secondMainWriterStarted = true;
            activeMainWriters--;
          }
          const failed = body.includes(failing);
          return { exitCode: failed ? 1 : 0,
            stdout: JSON.stringify(failed ? { outcome: 'fail', verdict: 'fail', summary: '이미 있는 릴리스' } : { outcome: 'ok', verdict: 'pass', summary: 'fake' }) + '\n', stderr: '' };
        } },
      });
      await firstMainWriterStarted;
      expect(secondMainWriterStarted).toBe(false);
      releaseFirstMainWriter();
      const state = await statePromise;
      expect(state.status).toBe('failed');
      expect(mainWriterCalls).toEqual({ docsLand: 1, versionDevBump: 1 });
      expect(maxActiveMainWriters).toBe(1);
      // Both independent post-publish branches finish before the failed join routes to the failure tail.
      expect(state.fanOuts?.['traffic-npm-published:ok']?.branches['version-dev-bump']).toMatchObject({
        status: nodeId === 'version-dev-bump' ? 'failed' : 'done',
      });
      expect(state.path.slice(-4)).toEqual(nodeId === 'verify'
        ? ['release-post-publish-join', 'verify', 'traffic-failed-restore', 'failed']
        : ['traffic-npm-published', 'release-post-publish-join', 'traffic-failed-restore', 'failed']);
      // the failure stays reported as-is in the failing node's own output
      const output = nodeId === 'docs-land' || nodeId === 'version-dev-bump'
        ? state.fanOuts?.['traffic-npm-published:ok']?.branches[nodeId]?.output
        : state.nodes.find((node) => node.nodeId === nodeId)?.output;
      expect(JSON.parse(String(output))).toMatchObject({ outcome: 'fail', summary: '이미 있는 릴리스' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('real graph commands stop at approval before publish', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-approval-'));
  try {
    const state = await runGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), {
      input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash: async (body) => ({ exitCode: body.includes('auto-approve-node.ts') ? 1 : 0, stdout: body.includes('auto-approve-node.ts') ? '{"outcome":"fail","verdict":"fail","summary":"unmeasured"}\n' : '{"outcome":"ok","verdict":"pass","summary":"fake"}\n', stderr: '' }) },
    });
    expect(state.status).toBe('awaiting-approval');
    expect(state.path).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-ok', 'gate-cutover-switch', 'receipt-audit', 'traffic-gate-passed', 'pre-prepare-join', 'prepare', 'packed-service', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check', 'auto-approve', 'approve-publish']);
    expect(state.pending?.nodeId).toBe('approve-publish');
    // Source: the release graph now runs pod-reuse-prep before its regression suite node and hard gate, after the traffic-prep entry.
    // source: #64833 - packed-service adds one executed node before approval.
    expect(state.executed).toBe(24);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real checklist gate stops the graph before the costly gate when a red item exists', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-checklist-failure-'));
  const ledger = join(root, '.elanous');
  const dir = join(ledger, 'release', '9.9.9');
  const commands: string[] = [];
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'checklist.json'), JSON.stringify({ version: '9.9.9', released: '', dev: '', items: [{ id: 'K13', title: 'Block release', status: 'red', updatedAt: new Date().toISOString(), updatedBy: 'TC' }], history: [] }));
    const state = await runGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), {
      input: { version: '9.9.9', previousVersion: '0.2.3' },
      deps: { root, runBash: async (body, opts) => {
        commands.push(body);
        if (body.includes('checklist-gate-node.ts')) {
          const run = spawnSync(process.execPath, [join(import.meta.dir, 'checklist-gate-node.ts')], {
            cwd: join(import.meta.dir, '../..'), encoding: 'utf8', env: { ...opts.env, HOME: root, ELANOUS_STATE_DIR: ledger },
          });
          return { exitCode: run.status ?? 2, stdout: run.stdout, stderr: run.stderr };
        }
        return { exitCode: 0, stdout: '{"outcome":"ok","verdict":"pass"}\n', stderr: '' };
      } },
    });
    expect(state.status).toBe('failed');
    expect(state.path).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'traffic-failed-restore', 'failed']);
    expect(JSON.parse(String(state.fanOuts?.['cutoff:ok']?.branches['checklist-gate']?.output))).toMatchObject({ outcome: 'fail', red: ['K13'] });
    // Source: the regression suite is one additional command before the existing checklist join; traffic-prep is the entry command.
    expect(commands).toHaveLength(10);
    expect(commands.some((command) => command.includes('/gate-node.ts') && !command.includes('checklist-gate-node.ts'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('regression suite difference stops the release before the hard gate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-regression-suite-failure-'));
  const commands: string[] = [];
  try {
    const state = await runGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), {
      input: { version: '9.9.9', previousVersion: '0.2.3' },
      deps: { root, runBash: async (body) => {
        commands.push(body);
        return body.includes('regression-suite-node.ts')
          ? { exitCode: 1, stdout: '{"outcome":"fail","verdict":"fail","summary":"one receipt changed"}\n', stderr: '' }
          : { exitCode: 0, stdout: '{"outcome":"ok","verdict":"pass","summary":"fixture"}\n', stderr: '' };
      } },
    });
    expect(state.status).toBe('failed');
    expect(state.path).toContain('pre-gate-join');
    expect(state.path).not.toContain('gate');
    expect(commands.some((command) => command.includes('regression-suite-node.ts'))).toBe(true);
    expect(commands.some((command) => command.includes('/gate-node.ts'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('gate regression routes to failed before preparing or publishing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-regression-'));
  const commands: string[] = [];
  try {
    const state = await runGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), {
      input: { version: '9.9.9', previousVersion: '0.2.3' },
      deps: { root, runBash: async (body) => {
        commands.push(body);
        return body.includes('/gate-node.ts')
          ? { exitCode: 1, stdout: '{"outcome":"fail","verdict":"fail","summary":"new regression"}\n', stderr: '' }
          : { exitCode: 0, stdout: '{"outcome":"ok","verdict":"pass","summary":"fake"}\n', stderr: '' };
      } },
    });
    expect(state.status).toBe('failed');
    expect(state.path).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-fail', 'emergency-switch', 'gate-triage', 'traffic-failed-restore', 'failed']);
    // Source: the regression suite command runs in the cutoff fan-out before this failing hard gate; traffic-prep is the entry command.
    expect(commands).toHaveLength(16);
    expect(commands.some((command) => command.includes('gate-triage-node.ts'))).toBe(true);
    expect(commands.some((command) => command.includes('publish-node.ts'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('shadow triage error cannot turn a failed gate into a passing release', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-triage-error-'));
  try {
    const state = await runGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), {
      input: { version: '9.9.9', previousVersion: '0.2.3' },
      deps: { root, runBash: async (body) => body.includes('/gate-triage-node.ts')
        ? { exitCode: 2, stdout: '{"outcome":"error","verdict":"fail","summary":"triage unavailable"}\n', stderr: '' }
        : body.includes('/gate-node.ts')
          ? { exitCode: 1, stdout: '{"outcome":"fail","verdict":"fail","summary":"regression"}\n', stderr: '' }
          : { exitCode: 0, stdout: '{"outcome":"ok","verdict":"pass","summary":"fake"}\n', stderr: '' } },
    });
    expect(state.status).toBe('awaiting-approval');
    expect(state.path).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-fail', 'emergency-switch', 'gate-triage', 'gate-heal-decision']);
    expect(state.pending?.nodeId).toBe('gate-heal-decision');
    expect(state.path).not.toContain('publish');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rejecting adaptive gate repair restores traffic before the run fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-heal-rejected-'));
  try {
    const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
    const options = { deps: { root, runBash: async (body: string) => body.includes('/gate-triage-node.ts')
      ? { exitCode: 1, stdout: '{"outcome":"fail","verdict":"fail"}\n', stderr: '' }
      : body.includes('/gate-node.ts')
        ? { exitCode: 1, stdout: '{"outcome":"fail","verdict":"fail"}\n', stderr: '' }
        : { exitCode: 0, stdout: '{"outcome":"ok","verdict":"pass"}\n', stderr: '' } } };
    const waiting = await runGraph(graphPath, { runId: 'release-heal-rejected', input: { version: '9.9.9', previousVersion: '0.2.3' }, ...options });
    expect(waiting.status).toBe('awaiting-approval');
    expect(waiting.pending?.nodeId).toBe('gate-heal-decision');
    decideGraphApproval(waiting.graphId, waiting.runId, 'rejected', 'fixture-owner', root);
    const rejected = await runGraph(graphPath, { resumeRunId: waiting.runId, ...options });
    expect(rejected.status).toBe('failed');
    expect(rejected.path.slice(-3)).toEqual(['gate-heal-decision', 'traffic-failed-restore', 'failed']);
    expect(rejected.path).not.toContain('publish');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rejecting exhausted gate-repair recovery restores traffic before the run fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-repair-recovery-rejected-'));
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const commands: string[] = [];
  try {
    const runBash: NonNullable<GraphRunOptions['deps']>['runBash'] = async (body, opts) => {
      commands.push(body);
      if (body.includes('gate-node.ts --json'))
        return { exitCode: 1, stdout: JSON.stringify({ outcome: 'fail', commit: 'd'.repeat(40),
          introduced: ['src/example.test.ts > introduced regression'] }), stderr: '' };
      if (body.includes('gate-triage-node.ts')) {
        const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { input: Record<string, unknown> };
        return { exitCode: 0, stdout: JSON.stringify({ ...classifyGateShadow({ outcome: 'regression',
          commit: 'd'.repeat(40), introduced: ['src/example.test.ts > introduced regression'], preexisting: 0,
          fixed: null, knownEnv: 0, knownEnvCleared: [], stalledEnv: [], rcNonzeroNoFailures: [], durationMs: 10 }),
          gateExecutionId: context.input.adaptiveGateExecutionId }), stderr: '' };
      }
      if (body.includes('gate-repair-node.ts'))
        return { exitCode: 2, stdout: JSON.stringify({ outcome: 'recovery-required', verdict: 'fail',
          summary: 'bounded landing receipt recovery exhausted' }), stderr: 'receipt recovery exhausted' };
      return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok' }), stderr: '' };
    };
    const options = { deps: { root, runBash } };
    const waiting = await runGraph(graphPath, { runId: 'release-repair-recovery-rejected',
      input: { version: '9.9.9', previousVersion: '0.2.3', gateExecutor: 'pod' }, ...options });
    expect(waiting.status).toBe('awaiting-approval');
    expect(waiting.pending?.nodeId).toBe('gate-repair-recovery');
    decideGraphApproval(waiting.graphId, waiting.runId, 'rejected', 'fixture-owner', root);
    const rejected = await runGraph(graphPath, { resumeRunId: waiting.runId, ...options });
    expect(rejected.status).toBe('failed');
    expect(rejected.path.slice(-3)).toEqual(['gate-repair-recovery', 'traffic-failed-restore', 'failed']);
    expect(commands.some((body) => body.includes('traffic-node.ts traffic-failed-restore'))).toBe(true);
    expect(rejected.path).not.toContain('publish');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('notes-check failure is repaired once and a still-failing recheck fails without approval or publishing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-notes-failure-'));
  const commands: string[] = [];
  try {
    const state = await runGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), {
      input: { version: '9.9.9', previousVersion: '0.2.3' },
      deps: { root, runBash: async (body) => {
        commands.push(body);
        return body.includes('announce-loop/check-node.ts')
          ? { exitCode: 1, stdout: '{"outcome":"fail","findings":[{"rule":"B11"}]}\n', stderr: '' }
          : { exitCode: 0, stdout: '{"outcome":"ok","verdict":"pass"}\n', stderr: '' };
      } },
    });
    expect(state.status).toBe('failed');
    expect(state.path.slice(-7)).toEqual(['docs', 'known-issues', 'notes-check', 'notes-repair', 'notes-recheck', 'traffic-failed-restore', 'failed']);
    expect(commands.at(-2)).toContain('check-node.ts');
    expect(commands.at(-1)).toContain('traffic-node.ts traffic-failed-restore');
    expect(commands.filter((command) => command.includes('announce-loop/check-node.ts'))).toHaveLength(2);
    expect(commands.some((command) => command.includes('publish-node.ts'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

