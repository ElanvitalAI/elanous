// HOT-FILE-SPLIT-RELEASE-LOOP-GRAPH-TEST-A2F394: shared preamble extracted from release-loop-graph.test.ts
// so different features stop editing the same file. Behavior-invariant split.
import { setDefaultTimeout, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as yaml } from 'yaml';
import { runGraph as runGraphActual, type GraphRunState } from '../../src/graph-runner/runner.js';
import { runPrLand as realRunPrLand } from '../../src/cli/pr-cli.js';
import { runPublish as realRunPublish } from './publish-node.js';
import { afterEach as freezeIsolationAfterEach, beforeEach as freezeIsolationBeforeEach } from 'bun:test';
import { rmSync as freezeIsolationRm } from 'node:fs';
import { resetEffectiveInstanceRoot as freezeIsolationReset } from '../../src/instance/resolve.js';

export {
  setDefaultTimeout, describe, expect, test,
  spawnSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
  tmpdir, join, yaml,
};

// Both freeze authorities are isolated for merge and publish fixtures: the operational root (injected or
// subprocess HOME) and the local universe (ELANOUS_STATE_DIR). Never read or write the real ~/.elanous.
export let isolatedFreezeRoot = '';
let isolatedStateDirForFreeze = '';
let savedStateDirForFreeze: string | undefined;
freezeIsolationBeforeEach(() => {
  isolatedFreezeRoot = mkdtempSync(join(tmpdir(), 'pr-land-freeze-'));
  isolatedStateDirForFreeze = mkdtempSync(join(tmpdir(), 'pr-land-state-'));
  savedStateDirForFreeze = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = isolatedStateDirForFreeze;
  freezeIsolationReset();
});
freezeIsolationAfterEach(() => {
  if (savedStateDirForFreeze === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = savedStateDirForFreeze;
  freezeIsolationReset();
  freezeIsolationRm(isolatedFreezeRoot, { recursive: true, force: true });
  freezeIsolationRm(isolatedStateDirForFreeze, { recursive: true, force: true });
});
export const runPrLand: typeof realRunPrLand = (opts = {}, deps = {}) => realRunPrLand(opts, { prodFreezeRoot: isolatedFreezeRoot, ...deps });
export const runPublish: typeof realRunPublish = (run, prodFreezeRoot, clock, approvalRoot) =>
  realRunPublish(run, prodFreezeRoot ?? isolatedFreezeRoot, clock, approvalRoot);
// Real Bun/CLI subprocesses can exceed Bun's 5 s test default under gate-pod load (spawn limit plus headroom).
setDefaultTimeout(60_000);

// Historical release fixtures exercise the audited route explicitly. The production default is legacy.
export const runGraph: typeof runGraphActual = (path, options = {}) => {
  if (!path.startsWith(join(import.meta.dir, '../..', 'graphs', 'release')) || options.dryRun) return runGraphActual(path, options);
  const runBash = options.deps?.runBash;
  return runGraphActual(path, { ...options,
    ...(options.input && typeof options.input === 'object' && !Array.isArray(options.input)
      ? { input: { cutSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', candidatePath: 'fixture:release-graph', ...options.input,
        graphCutover: 'audit', graphCutoverEvidenceId: 'test-hard-rehearsal-and-shadow' } } : {}),
    ...(runBash ? { deps: { ...options.deps, runBash: async (command, args) => {
      const contextPath = args.env?.ELANOUS_GRAPH_CONTEXT;
      let context: { graphId?: string; nodeId?: string } | undefined;
      if (contextPath) {
        context = JSON.parse(readFileSync(contextPath, 'utf8')) as { graphId?: string; nodeId?: string };
        if (context.graphId === 'pod-reuse-prep' && context.nodeId === 'pending')
          return { exitCode: 0, stdout: JSON.stringify({ outcome: 'legacy', verdict: 'legacy', reason: 'prep-body-pending', receiptPath: '' }), stderr: '' };
      }
      if (command.includes('gate-cutover-switch-node.ts')) return Promise.resolve(spawnSync('/bin/bash', ['-c', command], { maxBuffer: 16 * 1024 * 1024,
        cwd: join(import.meta.dir, '../..'), env: { ...process.env, ...args.env }, encoding: 'utf8',
      })).then(result => ({ exitCode: result.status ?? 2, stdout: result.stdout, stderr: result.stderr }));
      const result = await runBash(command, args);
      // Source: release cutoff records the pinned cutoff SHA; older graph fixtures omitted this production field.
      if (context?.graphId === 'release-loop' && context.nodeId === 'cutoff' && result.exitCode === 0) {
        try {
          const output = JSON.parse(result.stdout) as Record<string, unknown>;
          if (!output.cutoff || typeof output.cutoff !== 'object') output.cutoff = { sha: 'a'.repeat(40) };
          return { ...result, stdout: JSON.stringify(output) };
        } catch { /* Preserve malformed fixture output so the graph still fails closed. */ }
      }
      // DESKTOP-WIN-SIGN-RAIL: historical fixtures have no Windows signing host; default desktop-win-sign to its skip_windows (partial) route unless the fixture explicitly returns signed: true.
      if (context?.graphId === 'release-loop' && context.nodeId === 'desktop-win-sign' && result.exitCode === 0) {
        try {
          const output = JSON.parse(result.stdout) as Record<string, unknown>;
          if (output.outcome === 'ok' && output.signed !== true) {
            return { ...result, stdout: JSON.stringify({ ...output, outcome: 'partial', signed: false, fallback: 'skip_windows' }) + '\n' };
          }
        } catch { /* Preserve malformed fixture output so the graph still fails closed. */ }
      }
      return result;
    } } } : {}),
  });
};

export const graphPath = (file: string) => join(import.meta.dir, `../../graphs/release/${file}`);
export function elapsedSeconds(startedAt: string | undefined, endedAt: string | undefined): number | null {
  const start = Date.parse(startedAt ?? '');
  const end = Date.parse(endedAt ?? '');
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? (end - start) / 1000 : null;
}
export function releaseDurations(state: GraphRunState): { totalSeconds: number | null; gateToPublishSeconds: number | null } {
  const gate = state.nodes.find((node) => node.nodeId === 'gate');
  const publish = state.nodes.find((node) => node.nodeId === 'publish');
  return { totalSeconds: elapsedSeconds(state.startedAt, state.finishedAt),
    gateToPublishSeconds: elapsedSeconds(gate?.endedAt, publish?.startedAt) };
}
export type GraphNotifySetting = boolean | string | { on?: string | string[]; enabled?: boolean };
export type ReleaseGraphNode = { id: string; node_id?: string; type: string; notify?: GraphNotifySetting; max_visits: number };
export const GRAPH_NOTIFY_KNOWN = new Set(['always', 'all', 'node', 'ok', 'fail', 'success', 'failure', 'approval']);
export function notifyOnValues(notify: GraphNotifySetting | undefined): string[] {
  if (notify === undefined || typeof notify === 'boolean') return [];
  if (typeof notify === 'string') return [notify];
  if (notify.on === undefined) return [];
  return Array.isArray(notify.on) ? notify.on : [notify.on];
}
