import { expect, setDefaultTimeout, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideGraphApproval, runGraph, type GraphRunOptions } from '../../src/graph-runner/runner.js';
import { releaseGateCutoverPath } from '../../src/graph-runner/release-gate-cutover-policy.js';
import { parse as parseYaml } from 'yaml';
import type { GraphContext } from './node-verdict.js';
import { runTrafficNode } from './traffic-node.js';
import { applyReleaseTrafficEvent, trafficOptionsFromConfig, type TrafficFile } from './traffic-transition.js';
import { readWorldPhase, recordWorldPhaseFact, worldPhaseRailRefusal } from '../../src/world-phase/index.js';
import { readGraphFile } from '../../src/graph-v2/graph-document.js';

const GRAPH = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
const RECIPES = join(import.meta.dir, '../../graphs/release/recipes.yaml');

// The graph test launches the actual traffic recipe as a child Bun process, including under gate-pod load.
setDefaultTimeout(60_000);

test('named release graph lowers traffic after gate and restores it only after verify succeeds', async () => {
  const graph = readGraphFile(GRAPH) as {
    nodes: Array<{ node_id: string; kind: string; recipe?: string; needs?: string[] }>;
    edges: Array<{ from: string; on: string; map: Record<string, string>; branches?: Record<string, string[]>; join?: string; warning_branches?: string[] }>;
  };
  const recipes = parseYaml(readFileSync(RECIPES, 'utf8')) as Record<string, { command: string }>;
  const edge = (from: string) => graph.edges.find((item) => item.from === from && item.on === 'outcome')?.map;
  const gateTraffic = 'traffic-gate-passed';
  const verifyTraffic = 'traffic-verify-complete';

  // Cloud capacity drains before the pinned cutover policy selects the traffic path.
  expect(edge('gate')).toEqual({ ok: 'cloud-leave-ok', waived: 'receipt-audit', fail: 'cloud-leave-fail', error: 'cloud-leave-error' });
  expect(edge('cloud-leave-ok')).toEqual({ ok: 'gate-cutover-switch', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(edge('gate-cutover-switch')).toEqual({ legacy: gateTraffic, audit: 'receipt-audit', error: 'traffic-failed-restore' });
  expect(graph.edges.find((item) => item.from === gateTraffic)).toMatchObject({ warning_branches: ['mac-smoke'] });
  expect(graph.nodes.find((node) => node.node_id === 'pre-prepare-join')?.needs).toEqual(['mac-smoke', 'pwa', 'export-check']);
  // RELEASE-DESKTOP-ASSETS-IN-GRAPH (#45405): verify → desktop build · assets upload · feed release → the verify traffic event.
  expect(edge('verify')).toMatchObject({ ok: 'desktop-build', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(edge('desktop-feed-release')).toMatchObject({ ok: 'release-outside-update-check', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(edge('release-outside-update-check')).toMatchObject({ ok: verifyTraffic, fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(edge(verifyTraffic)).toEqual({ ok: 'pwa-formal-update', fail: 'pwa-formal-update', error: 'pwa-formal-update' });
  expect(edge('pwa-formal-update')).toEqual({ ok: 'vault-note', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });

  for (const [nodeId, recipeId] of [[gateTraffic, 'traffic-gate-passed'], [verifyTraffic, 'traffic-verify-complete']]) {
    const node = graph.nodes.find((item) => item.node_id === nodeId);
    expect(node).toMatchObject({ kind: 'gate', recipe: `cmd:${recipeId}` });
    expect(recipes[recipeId]?.command).toBe(`bun scripts/release-loop/traffic-node.ts ${nodeId}`);
  }

  const root = mkdtempSync(join(tmpdir(), 'release-traffic-graph-'));
  const trafficFile = join(root, 'traffic.json');
  const initial: TrafficFile = {
    global: 'yellow', reason: 'preserve-reason', updatedAt: 'preserve-time', extra: { preserve: true },
    seats: { ...Object.fromEntries(['OP', 'TC', 'MK', 'UX'].map((seat) => [seat, { perCycle: 8, keep: seat }])), EXTRA: 17 as unknown as Record<string, unknown> },
  };
  writeFileSync(trafficFile, JSON.stringify(initial));
  let afterGate: TrafficFile | undefined;
  let afterVerify: TrafficFile | undefined;
  try {
    const options: GraphRunOptions = {
      input: { version: '0.2.34', previousVersion: '0.2.33' },
      deps: {
        root,
        runBash: async (command, options) => {
          const env = options.env ?? { NODE_ENV: 'test' as const };
          const contextPath = env.ELANOUS_GRAPH_CONTEXT!;
          const context = JSON.parse(contextPath.trimStart().startsWith('{') ? contextPath : readFileSync(contextPath, 'utf8')) as GraphContext;
          if (context.nodeId === gateTraffic || context.nodeId === verifyTraffic) {
            const recipeId = context.nodeId === gateTraffic ? 'traffic-gate-passed' : 'traffic-verify-complete';
            expect(command).toBe(recipes[recipeId]?.command);
            const [executable, ...args] = command.split(/\s+/);
            const run = spawnSync(executable!, args, {
              cwd: join(import.meta.dir, '../..'), encoding: 'utf8',
              env: { ...process.env, ...env, ELANOUS_RELEASE_TRAFFIC_FILE: trafficFile, ELANOUS_STATE_DIR: join(root, 'state') },
            });
            if (run.status !== 0 || run.error) throw new Error(`traffic recipe failed: ${context.nodeId}: ${run.stderr || run.error || run.status}`);
            const snapshot = JSON.parse(readFileSync(trafficFile, 'utf8')) as TrafficFile;
            if (context.nodeId === gateTraffic) afterGate = snapshot;
            else afterVerify = snapshot;
            return { exitCode: run.status ?? 1, stdout: run.stdout, stderr: run.stderr };
          }
          const outcome = context.nodeId === 'gate-cutover-switch' ? releaseGateCutoverPath(context.input) : 'ok';
          return { exitCode: 0, stdout: `${JSON.stringify({ outcome, verdict: 'pass', summary: 'fixture' })}\n`, stderr: '' };
        },
      },
    };
    // WIN-AUTO-UPDATE-CHAIN-1218 (#46899): the release graph ends with an owner approval for the signed Windows upload, and an approval accepts only a release version (no -rc suffix).
    const awaiting = await runGraph(GRAPH, options);
    expect(awaiting.pending?.nodeId).toBe('approve-win-signed-upload');
    decideGraphApproval(awaiting.graphId, awaiting.runId, 'approved', 'OP', root);
    const state = await runGraph(GRAPH, { resumeRunId: awaiting.runId, deps: options.deps });

    expect(state.status).toBe('done');
    const nodeTime = (nodeId: string) => state.nodes.find((node) => node.nodeId === nodeId);
    expect(Date.parse(nodeTime(gateTraffic)!.startedAt!)).toBeGreaterThanOrEqual(Date.parse(nodeTime('gate')!.endedAt!));
    expect(Date.parse(nodeTime(verifyTraffic)!.startedAt!)).toBeGreaterThanOrEqual(Date.parse(nodeTime('verify')!.endedAt!));
    expect(state.path).toContain(gateTraffic);
    expect(state.path).toContain(verifyTraffic);
    expect(afterGate).toMatchObject({ global: 'yellow', reason: 'preserve-reason', updatedAt: 'preserve-time' });
    expect(['OP', 'TC', 'MK', 'UX'].every((seat) => afterGate?.seats[seat]?.perCycle === 3)).toBe(true);
    expect(afterVerify).toMatchObject({ global: 'green', reason: 'preserve-reason', updatedAt: 'preserve-time', extra: { preserve: true } });
    expect(['OP', 'TC', 'MK', 'UX'].every((seat) => afterVerify?.seats[seat]?.perCycle === 6 && afterVerify.seats[seat]?.keep === seat)).toBe(true);
    expect(afterVerify?.seats.EXTRA as unknown).toBe(17);
    expect(afterVerify?.releaseLifecycle).toMatchObject({ runId: state.runId, version: '0.2.34', stage: 2, event: 'verify-complete', startedAt: state.startedAt });

    const sameRunContext: GraphContext = { runId: state.runId, input: { version: '0.2.34', previousVersion: '0.2.33' }, outputs: {} };
    const beforeSameRunReplay = readFileSync(trafficFile, 'utf8');
    expect(await applyReleaseTrafficEvent(sameRunContext, 'gate-passed', { trafficFile })).toMatchObject({ applied: true, stage: 2, reason: 'already-applied' });
    expect(readFileSync(trafficFile, 'utf8')).toBe(beforeSameRunReplay);

    const previousContext: GraphContext = { runId: `older-${state.runId}`, input: { version: '0.2.33', previousVersion: '0.2.32' }, outputs: {} };
    const before = readFileSync(trafficFile, 'utf8');
    expect(await applyReleaseTrafficEvent(previousContext, 'gate-passed', { trafficFile })).toMatchObject({ applied: false, reason: 'different-run-is-current' });
    expect(readFileSync(trafficFile, 'utf8')).toBe(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('traffic writer failure reports to OP and records fail while graph warning edges continue', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-traffic-writer-failure-'));
  const reports: string[] = [];
  const context: GraphContext = {
    nodeId: 'traffic-gate-passed', runId: 'failed-writer-run',
    input: { version: '0.2.34', previousVersion: '0.2.33' }, outputs: {},
  };
  const output: string[] = [];
  const originalLog = console.log;
  console.log = (line?: unknown) => output.push(String(line ?? ''));
  try {
    const exitCode = await runTrafficNode(context.nodeId, {
      NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: JSON.stringify(context), ELANOUS_STATE_DIR: root,
    }, {
      options: { trafficFile: join(root, 'missing-traffic.json') },
      report: (body) => reports.push(body),
    });
    expect(exitCode).toBe(1);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain('traffic file does not exist');
    expect(reports[0]).toContain('failed-writer-run');
    const result = JSON.parse(output.at(-1)!) as { outcome: string; verdict: string; summary: string };
    expect(result).toMatchObject({ outcome: 'fail', verdict: 'fail' });
    expect(result.summary).toContain('release graph continues with warning');
  } finally { console.log = originalLog; rmSync(root, { recursive: true, force: true }); }
});

test('an ignored gate event reports that the traffic reduction was not applied', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-traffic-stale-gate-'));
  const trafficFile = join(root, 'traffic.json');
  writeFileSync(trafficFile, JSON.stringify({
    global: 'yellow',
    seats: Object.fromEntries(['OP', 'TC', 'MK', 'UX'].map((seat) => [seat, { perCycle: 8 }])),
    releaseLifecycle: {
      runId: 'newer-run', version: '0.2.35', stage: 1, event: 'gate-passed',
      startedAt: '2026-10-19T01:00:00.000Z', updatedAt: '2026-10-19T01:10:00.000Z',
    },
  } satisfies TrafficFile));
  const stale: GraphContext = {
    nodeId: 'traffic-gate-passed', runId: 'stale-run', startedAt: '2026-10-19T00:00:00.000Z',
    input: { version: '0.2.34', previousVersion: '0.2.33' }, outputs: {},
  };
  const reports: string[] = [];
  try {
    expect(await runTrafficNode('traffic-gate-passed', {
      NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: JSON.stringify(stale), ELANOUS_STATE_DIR: root,
    }, {
      options: { trafficFile }, report: (body) => reports.push(body),
    })).toBe(1);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain('stale-run');
    expect(reports[0]).toContain('different-run-is-current');
    expect(JSON.parse(readFileSync(trafficFile, 'utf8'))).toMatchObject({ releaseLifecycle: { runId: 'newer-run' } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a same-version retry replaces an incomplete gate run and rejects its late verify', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-traffic-retry-'));
  const trafficFile = join(root, 'traffic.json');
  writeFileSync(trafficFile, JSON.stringify({
    global: 'yellow',
    seats: Object.fromEntries(['OP', 'TC', 'MK', 'UX'].map((seat) => [seat, { perCycle: 8 }])),
  } satisfies TrafficFile));
  const prior: GraphContext = { runId: 'first-attempt', startedAt: '2026-10-19T00:00:00.000Z', input: { version: '0.2.34-rc.2', previousVersion: '0.2.33' }, outputs: { 'npm-publish': { outcome: 'ok' } } };
  const retry: GraphContext = { runId: 'retry-attempt', startedAt: '2026-10-19T01:00:00.000Z', input: { version: '0.2.34-rc.2', previousVersion: '0.2.33' }, outputs: { 'npm-publish': { outcome: 'ok' } } };
  try {
    expect(await applyReleaseTrafficEvent(prior, 'gate-passed', { trafficFile }))
      .toMatchObject({ applied: true, stage: 1 });
    expect(await applyReleaseTrafficEvent(retry, 'gate-passed', { trafficFile }))
      .toMatchObject({ applied: true, stage: 1 });
    const retryState = JSON.parse(readFileSync(trafficFile, 'utf8')) as TrafficFile;
    expect(retryState.releaseLifecycle).toMatchObject({ runId: 'retry-attempt', version: '0.2.34-rc.2', stage: 1 });
    expect(['OP', 'TC', 'MK', 'UX'].every((seat) => retryState.seats[seat]?.perCycle === 3)).toBe(true);

    const beforeLateVerify = readFileSync(trafficFile, 'utf8');
    expect(await applyReleaseTrafficEvent(prior, 'verify-complete', { trafficFile }))
      .toMatchObject({ applied: false, reason: 'different-run-is-current' });
    expect(readFileSync(trafficFile, 'utf8')).toBe(beforeLateVerify);

    expect(await applyReleaseTrafficEvent(retry, 'verify-complete', { trafficFile }))
      .toMatchObject({ applied: true, stage: 2 });
    const verified = JSON.parse(readFileSync(trafficFile, 'utf8')) as TrafficFile;
    expect(verified.global).toBe('green');
    expect(['OP', 'TC', 'MK', 'UX'].every((seat) => verified.seats[seat]?.perCycle === 6)).toBe(true);

    const nextRetry: GraphContext = { runId: 'post-verify-retry', startedAt: '2026-10-19T02:00:00.000Z', input: retry.input, outputs: {} };
    const beforeCompletedRetry = readFileSync(trafficFile, 'utf8');
    expect(await applyReleaseTrafficEvent(nextRetry, 'gate-passed', { trafficFile }))
      .toMatchObject({ applied: false, stage: 2, reason: 'different-run-is-current' });
    expect(readFileSync(trafficFile, 'utf8')).toBe(beforeCompletedRetry);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('legacy traffic policy overrides do not change fixed rates', () => {
  const options = trafficOptionsFromConfig({ NODE_ENV: 'test' }, {
    trafficFile: '/tmp/release-traffic-fixed-rates.json', trafficHalfPerCycle: 1, trafficFullPerCycle: 2,
  } as Parameters<typeof trafficOptionsFromConfig>[1]);
  expect(options).toEqual({ trafficFile: '/tmp/release-traffic-fixed-rates.json' });
});

test('blank traffic path values fall through and nonblank values are trimmed', () => {
  for (const envValue of ['', '   ']) {
    expect(trafficOptionsFromConfig({ NODE_ENV: 'test', ELANOUS_RELEASE_TRAFFIC_FILE: envValue }, {
      trafficFile: '/config/traffic.json',
    } as Parameters<typeof trafficOptionsFromConfig>[1])).toEqual({ trafficFile: '/config/traffic.json' });
  }
  expect(trafficOptionsFromConfig({ NODE_ENV: 'test', ELANOUS_RELEASE_TRAFFIC_FILE: ' /env/traffic.json ' }, {
    trafficFile: '/config/traffic.json',
  } as Parameters<typeof trafficOptionsFromConfig>[1])).toEqual({ trafficFile: '/env/traffic.json' });
  expect(trafficOptionsFromConfig({ NODE_ENV: 'test' }, { trafficFile: ' /config/traffic.json ' } as Parameters<typeof trafficOptionsFromConfig>[1]))
    .toEqual({ trafficFile: '/config/traffic.json' });
  expect(trafficOptionsFromConfig({ NODE_ENV: 'test' }, { trafficFile: '   ' } as Parameters<typeof trafficOptionsFromConfig>[1])).toEqual({});
  expect(trafficOptionsFromConfig({ NODE_ENV: 'test' }, { trafficFile: { unexpected: true } } as unknown as Parameters<typeof trafficOptionsFromConfig>[1])).toEqual({});
});

test('traffic transition has no implicit production file path and records a skipped node', async () => {
  expect(trafficOptionsFromConfig({ NODE_ENV: 'test' }, {})).toEqual({});
  const context: GraphContext = {
    nodeId: 'traffic-gate-passed', runId: 'unconfigured-run',
    input: { version: '0.2.34', previousVersion: '0.2.33' }, outputs: {},
  };
  const output: string[] = [];
  const reports: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => { output.push(args.map(String).join(' ')); };
  try {
    expect(await runTrafficNode(context.nodeId, { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: JSON.stringify(context) }, {
      options: {}, report: (body) => reports.push(body),
    })).toBe(1);
  } finally { console.log = originalLog; }
  expect(output.some((line) => line.includes('traffic-file-unset: gate-passed skipped'))).toBe(true);
  expect(JSON.parse(output.at(-1)!).outcome).toBe('fail');
  expect(reports).toHaveLength(1);
  expect(reports[0]).toContain('traffic-file-unset');
});

test('a verified run recovers traffic after OP clears an earlier gate write lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-traffic-gate-write-failure-'));
  const trafficFile = join(root, 'traffic.json');
  writeFileSync(trafficFile, JSON.stringify({
    global: 'yellow',
    seats: Object.fromEntries(['OP', 'TC', 'MK', 'UX'].map((seat) => [seat, { perCycle: 3 }])),
    releaseLifecycle: {
      runId: 'earlier-attempt', version: '0.2.34-rc.2', stage: 1, event: 'gate-passed',
      startedAt: '2026-10-19T00:00:00.000Z', updatedAt: '2026-10-19T00:10:00.000Z',
    },
  } satisfies TrafficFile));
  const current: GraphContext = {
    nodeId: 'traffic-verify-complete', runId: 'verified-attempt', startedAt: '2026-10-19T01:00:00.000Z',
    input: { version: '0.2.34-rc.2', previousVersion: '0.2.33' }, outputs: { 'npm-publish': { outcome: 'ok' } },
  };
  const reports: string[] = [];
  try {
    mkdirSync(`${trafficFile}.lock.d`);
    writeFileSync(`${trafficFile}.lock.d/pid`, `${process.pid}\n`);
    expect(await runTrafficNode('traffic-gate-passed', {
      NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: JSON.stringify({ ...current, nodeId: 'traffic-gate-passed' }), ELANOUS_STATE_DIR: root,
    }, {
      options: { trafficFile, lockTimeoutMs: 20 },
      report: (body) => reports.push(body),
    })).toBe(1);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain('verified-attempt');
    expect(reports[0]).toContain('traffic-lock-timeout');
    expect(reports[0]).toContain('stale 의심 경로');
    rmSync(`${trafficFile}.lock.d`, { recursive: true, force: true });

    expect(await applyReleaseTrafficEvent(current, 'verify-complete', { trafficFile }))
      .toMatchObject({ applied: true, stage: 2 });
    const recovered = JSON.parse(readFileSync(trafficFile, 'utf8')) as TrafficFile;
    expect(recovered.global).toBe('green');
    expect(['OP', 'TC', 'MK', 'UX'].every((seat) => recovered.seats[seat]?.perCycle === 6)).toBe(true);
    expect(recovered.releaseLifecycle).toMatchObject({ runId: 'verified-attempt', stage: 2 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the TypeScript traffic writer leaves a suspected stale lock for OP to inspect', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-traffic-stale-lock-'));
  const trafficFile = join(root, 'traffic.json');
  writeFileSync(trafficFile, JSON.stringify({
    global: 'yellow',
    seats: Object.fromEntries(['OP', 'TC', 'MK', 'UX'].map((seat) => [seat, { perCycle: 8 }])),
  } satisfies TrafficFile));
  const lock = `${trafficFile}.lock.d`;
  mkdirSync(lock);
  writeFileSync(`${lock}/pid`, '2147483647\n');
  const staleTime = new Date(Date.now() - 120_000);
  utimesSync(lock, staleTime, staleTime);
  const before = readFileSync(trafficFile, 'utf8');
  try {
    await expect(applyReleaseTrafficEvent({
      runId: 'stale-lock-operator-recovery', input: { version: '0.2.34', previousVersion: '0.2.33' }, outputs: {},
    }, 'gate-passed', { trafficFile, lockTimeoutMs: 20 })).rejects.toThrow('traffic lock timeout');
    expect(readFileSync(`${lock}/pid`, 'utf8')).toBe('2147483647\n');
    expect(readFileSync(trafficFile, 'utf8')).toBe(before);
    expect(readdirSync(root).some((name) => name.includes('.lock.d.stale.'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// WORLD-PHASE-PRODUCER-MISSING PR2: the release graph's traffic events write the world.phase window graph:rail reads.
const phaseSeats = () => Object.fromEntries(['OP', 'TC', 'MK', 'UX'].map((seat) => [seat, { perCycle: 8 }]));
const phaseStartedAt = '2026-12-16T04:00:00.000Z';
const phaseContext = (nodeId: string, runId = 'phase-run', outputs: GraphContext['outputs'] = {}): GraphContext => ({
  nodeId, runId, startedAt: phaseStartedAt, input: { version: '0.4.16', previousVersion: '0.4.15' }, outputs,
});
/** r8: the ledger ref carries the run's order key — `<version>@<runId>@<startedAt>`. */
const phaseRef = (version: string, runId: string, startedAt = phaseStartedAt) => `${version}@${runId}@${startedAt}`;
const published = { 'npm-publish': { outcome: 'ok' } } as unknown as GraphContext['outputs'];
const phaseRows = (ledger: string): Array<{ state: string; source: string; ref?: string }> => {
  try { return readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; }
};
const phaseFixture = (prefix: string) => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const trafficFile = join(root, 'traffic.json');
  writeFileSync(trafficFile, JSON.stringify({ global: 'yellow', seats: phaseSeats() } satisfies TrafficFile));
  const ledger = join(root, 'fed-state', 'facts.jsonl');
  return { root, trafficFile, ledger, options: { trafficFile, worldPhase: { path: ledger } } };
};

test('release traffic events write the world.phase window: cut → gate-window · publish → publish · verify → default_phase', async () => {
  const { root, ledger, options } = phaseFixture('release-world-phase-seq-');
  try {
    expect(await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', options)).toMatchObject({ applied: true, worldPhase: 'gate-window' });
    expect(phaseRows(ledger)).toMatchObject([{ state: 'gate-window', source: 'graph:release-loop', ref: phaseRef('0.4.16', 'phase-run') }]);
    expect(worldPhaseRailRefusal(readWorldPhase({ path: ledger }))).toContain('world phase gate-window does not allow rail installation');
    const gate = await applyReleaseTrafficEvent(phaseContext('traffic-gate-passed'), 'gate-passed', options);
    expect(gate.applied).toBe(true);
    expect(gate.worldPhase).toBeUndefined();
    expect(phaseRows(ledger)).toHaveLength(1);
    expect(await applyReleaseTrafficEvent(phaseContext('traffic-npm-published', 'phase-run', published), 'npm-published', options))
      .toMatchObject({ applied: true, worldPhase: 'publish' });
    expect(await applyReleaseTrafficEvent(phaseContext('traffic-verify-complete', 'phase-run', published), 'verify-complete', options))
      .toMatchObject({ applied: true, worldPhase: 'dev-normal' });
    expect(phaseRows(ledger).map((row) => row.state)).toEqual(['gate-window', 'publish', 'dev-normal']);
    expect(worldPhaseRailRefusal(readWorldPhase({ path: ledger }))).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a failed release returns world.phase to default_phase even when traffic keeps full after publish', async () => {
  const cut = phaseFixture('release-world-phase-failed-cut-');
  const pub = phaseFixture('release-world-phase-failed-pub-');
  try {
    await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', cut.options);
    expect(await applyReleaseTrafficEvent(phaseContext('traffic-failed-restore'), 'failed', cut.options)).toMatchObject({ applied: true, worldPhase: 'dev-normal' });
    expect(phaseRows(cut.ledger).map((row) => row.state)).toEqual(['gate-window', 'dev-normal']);

    await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', pub.options);
    await applyReleaseTrafficEvent(phaseContext('traffic-npm-published', 'phase-run', published), 'npm-published', pub.options);
    expect(await applyReleaseTrafficEvent(phaseContext('traffic-failed-restore'), 'failed', pub.options))
      .toMatchObject({ applied: false, reason: 'published-keeps-full', worldPhase: 'dev-normal' });
    expect(phaseRows(pub.ledger).map((row) => row.state)).toEqual(['gate-window', 'publish', 'dev-normal']);
    expect(JSON.parse(readFileSync(pub.trafficFile, 'utf8'))).toMatchObject({ global: 'green' });
  } finally { rmSync(cut.root, { recursive: true, force: true }); rmSync(pub.root, { recursive: true, force: true }); }
});

test('world.phase writes: none for another current run · none for the same phase · none without a target · fail-open on a bad ledger', async () => {
  const other = phaseFixture('release-world-phase-other-');
  const same = phaseFixture('release-world-phase-same-');
  const none = phaseFixture('release-world-phase-none-');
  const bad = phaseFixture('release-world-phase-bad-');
  try {
    await applyReleaseTrafficEvent(phaseContext('traffic-cut-start', 'owner-run'), 'cut-start', other.options);
    expect(await applyReleaseTrafficEvent(phaseContext('traffic-failed-restore', 'stale-run'), 'failed', other.options))
      .toMatchObject({ applied: false, reason: 'different-run-is-current' });
    expect(phaseRows(other.ledger).map((row) => row.state)).toEqual(['gate-window']);

    recordWorldPhaseFact({ phase: 'gate-window', source: 'graph:release-loop', ref: '0.4.16@phase-run', path: same.ledger });
    const repeat = await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', same.options);
    expect(repeat.applied).toBe(true);
    expect(repeat.worldPhase).toBeUndefined();
    expect(phaseRows(same.ledger)).toHaveLength(1);
    // the same phase written by someone else (OP · another run) is re-recorded so the window's owner is this run
    recordWorldPhaseFact({ phase: 'gate-window', source: 'OP', path: same.ledger });
    const owner = await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', same.options);
    expect(owner.worldPhase).toBe('gate-window');
    expect(phaseRows(same.ledger).at(-1)).toMatchObject({ source: 'graph:release-loop', ref: phaseRef('0.4.16', 'phase-run') });

    expect(await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', { trafficFile: none.trafficFile })).toMatchObject({ applied: true });
    expect(phaseRows(none.ledger)).toEqual([]);

    mkdirSync(bad.ledger, { recursive: true }); // a directory where the ledger file should be: unreadable and unwritable
    const logs: string[] = [];
    const result = await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start',
      { ...bad.options, log: (event) => logs.push(event) });
    expect(result).toMatchObject({ applied: true, stage: 0 });
    expect(result.worldPhase).toBeUndefined();
    expect(logs).toContain('world-phase-write-failed');
    expect(JSON.parse(readFileSync(bad.trafficFile, 'utf8'))).toMatchObject({ global: 'gate' });
    expect(worldPhaseRailRefusal(readWorldPhase({ path: bad.ledger }))).toContain('world.phase ledger unreadable');
  } finally { for (const f of [other, same, none, bad]) rmSync(f.root, { recursive: true, force: true }); }
});

test('the live traffic node writes into its universe ledger (ELANOUS_STATE_DIR) and ELANOUS_RELEASE_WORLD_PHASE=0 turns it off', async () => {
  const on = phaseFixture('release-world-phase-node-on-');
  const off = phaseFixture('release-world-phase-node-off-');
  const originalLog = console.log;
  console.log = () => {};
  try {
    const env = (f: typeof on) => ({ NODE_ENV: 'test' as const, ELANOUS_GRAPH_CONTEXT: JSON.stringify(phaseContext('traffic-cut-start')), ELANOUS_STATE_DIR: f.root,
      ELANOUS_RELEASE_TRAFFIC_FILE: f.trafficFile });
    expect(await runTrafficNode('traffic-cut-start', env(on), { report: () => {} })).toBe(0);
    expect(phaseRows(on.ledger)).toMatchObject([{ state: 'gate-window', source: 'graph:release-loop', ref: phaseRef('0.4.16', 'phase-run') }]);
    expect(await runTrafficNode('traffic-cut-start', { ...env(off), ELANOUS_RELEASE_WORLD_PHASE: '0' }, { report: () => {} })).toBe(0);
    expect(phaseRows(off.ledger)).toEqual([]);
  } finally { console.log = originalLog; rmSync(on.root, { recursive: true, force: true }); rmSync(off.root, { recursive: true, force: true }); }
});

test('a replayed event of the same run never moves world.phase back (resume / retry after verify or publish)', async () => {
  const { root, ledger, options } = phaseFixture('release-world-phase-replay-');
  try {
    await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', options);
    await applyReleaseTrafficEvent(phaseContext('traffic-npm-published', 'phase-run', published), 'npm-published', options);
    // verify-complete is traffic-idempotent after npm-published (same stage) yet still a forward phase step
    expect(await applyReleaseTrafficEvent(phaseContext('traffic-verify-complete', 'phase-run', published), 'verify-complete', options))
      .toMatchObject({ applied: true, reason: 'already-applied', worldPhase: 'dev-normal' });
    const logs: string[] = [];
    const replayCut = await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', { ...options, log: (event) => logs.push(event) });
    expect(replayCut).toMatchObject({ applied: true, reason: 'already-applied' });
    expect(replayCut.worldPhase).toBeUndefined();
    const replayPublish = await applyReleaseTrafficEvent(phaseContext('traffic-npm-published', 'phase-run', published), 'npm-published',
      { ...options, log: (event) => logs.push(event) });
    expect(replayPublish).toMatchObject({ applied: true, reason: 'already-applied' });
    expect(replayPublish.worldPhase).toBeUndefined();
    expect(logs.filter((event) => event === 'world-phase-replay-kept')).toHaveLength(2);
    expect(phaseRows(ledger).map((row) => row.state)).toEqual(['gate-window', 'publish', 'dev-normal']);
    expect(worldPhaseRailRefusal(readWorldPhase({ path: ledger }))).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a resumed cut after a restore in the same run reopens the window (a real transition, not a replay)', async () => {
  const { root, ledger, options } = phaseFixture('release-world-phase-resume-');
  try {
    await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', options);
    await applyReleaseTrafficEvent(phaseContext('traffic-failed-restore'), 'failed', options);
    expect(await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', options)).toMatchObject({ applied: true, worldPhase: 'gate-window' });
    expect(phaseRows(ledger).map((row) => row.state)).toEqual(['gate-window', 'dev-normal', 'gate-window']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a replay is kept forward even against a bare-version ref row written before refs carried the run', async () => {
  const { root, trafficFile, ledger, options } = phaseFixture('release-world-phase-oldref-');
  try {
    const plain = { trafficFile };
    await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', plain);
    await applyReleaseTrafficEvent(phaseContext('traffic-npm-published', 'phase-run', published), 'npm-published', plain);
    recordWorldPhaseFact({ phase: 'dev-normal', source: 'graph:release-loop', ref: '0.4.16', path: ledger });
    const replay = await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', options);
    expect(replay).toMatchObject({ applied: true, reason: 'already-applied' });
    expect(replay.worldPhase).toBeUndefined();
    expect(phaseRows(ledger).map((row) => row.state)).toEqual(['dev-normal']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the phase is written under the traffic lock, and a stale run cannot reopen a newer run window', async () => {
  const { root, trafficFile, ledger, options } = phaseFixture('release-world-phase-lock-');
  try {
    const lockHeld: boolean[] = [];
    const log = (event: string) => { if (event === 'world-phase-written') lockHeld.push(existsSync(`${trafficFile}.lock.d`)); };
    await applyReleaseTrafficEvent(phaseContext('traffic-cut-start', 'run-a'), 'cut-start', { ...options, log });
    expect(lockHeld).toEqual([true]);
    const newer: GraphContext = { ...phaseContext('traffic-cut-start', 'run-b'), input: { version: '0.4.17', previousVersion: '0.4.16' } };
    expect(await applyReleaseTrafficEvent(newer, 'cut-start', options)).toMatchObject({ applied: true, worldPhase: 'gate-window' });
    expect(await applyReleaseTrafficEvent(phaseContext('traffic-failed-restore', 'run-a'), 'failed', options))
      .toMatchObject({ applied: false, reason: 'different-run-is-current' });
    expect(phaseRows(ledger).map((row) => `${row.state}@${row.ref}`)).toEqual([`gate-window@${phaseRef('0.4.16', 'run-a')}`, `gate-window@${phaseRef('0.4.17', 'run-b')}`]);
    expect(worldPhaseRailRefusal(readWorldPhase({ path: ledger }))).toContain('world phase gate-window');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('traffic unset · unreadable · lock timeout: the event still writes its own phase (a cut closes rail · a verify reopens it)', async () => {
  const unset = phaseFixture('release-world-phase-unset-');
  const missing = phaseFixture('release-world-phase-missing-');
  const locked = phaseFixture('release-world-phase-locked-');
  const originalLog = console.log;
  console.log = () => {};
  try {
    await expect(applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', { worldPhase: { path: unset.ledger } }))
      .rejects.toThrow('traffic file path is not configured');
    expect(phaseRows(unset.ledger)).toMatchObject([{ state: 'gate-window', source: 'graph:release-loop', ref: phaseRef('0.4.16', 'phase-run') }]);
    const reports: string[] = [];
    expect(await runTrafficNode('traffic-verify-complete', { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: JSON.stringify(phaseContext('traffic-verify-complete', 'phase-run', published)) },
      { options: { worldPhase: { path: unset.ledger } }, report: (body) => reports.push(body) })).toBe(1);
    expect(reports[0]).toContain('world.phase → dev-normal');
    expect(phaseRows(unset.ledger).map((row) => row.state)).toEqual(['gate-window', 'dev-normal']);

    rmSync(missing.trafficFile);
    await expect(applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', missing.options)).rejects.toThrow('traffic file does not exist');
    await expect(applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', missing.options)).rejects.toThrow('traffic file does not exist');
    expect(phaseRows(missing.ledger).map((row) => row.state)).toEqual(['gate-window']);
    // recovery: the traffic file comes back and the run ends (failed) — the window closes and rail reopens
    writeFileSync(missing.trafficFile, JSON.stringify({ global: 'yellow', seats: phaseSeats() } satisfies TrafficFile));
    expect(await applyReleaseTrafficEvent(phaseContext('traffic-failed-restore'), 'failed', missing.options)).toMatchObject({ worldPhase: 'dev-normal' });
    expect(worldPhaseRailRefusal(readWorldPhase({ path: missing.ledger }))).toBeNull();

    mkdirSync(`${locked.trafficFile}.lock.d`);
    writeFileSync(`${locked.trafficFile}.lock.d/pid`, '1\n');
    await expect(applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', { ...locked.options, lockTimeoutMs: 1 }))
      .rejects.toThrow('traffic lock timeout');
    expect(phaseRows(locked.ledger).map((row) => row.state)).toEqual(['gate-window']);
    expect(JSON.parse(readFileSync(locked.trafficFile, 'utf8'))).toMatchObject({ global: 'yellow' });
  } finally {
    console.log = originalLog;
    for (const f of [unset, missing, locked]) rmSync(f.root, { recursive: true, force: true });
  }
});

// r1 delta ② (review 05:17): two release processes interleave on the real traffic lock. Each child runs the real
// applyReleaseTrafficEvent; the holder pauses inside its world.phase write (still holding the lock) while the other one starts.
const INTERLEAVE_DRIVER = `
import { writeFileSync } from 'node:fs';
import { applyReleaseTrafficEvent } from ${JSON.stringify(join(import.meta.dir, 'traffic-transition.ts'))};
const e = process.env;
const context = JSON.parse(e.IL_CONTEXT);
const hold = Number(e.IL_HOLD_MS || '0');
const log = (name) => {
  if (name !== 'world-phase-written' || !hold) return;
  writeFileSync(e.IL_MARK, 'held');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, hold);
};
const r = await applyReleaseTrafficEvent(context, e.IL_EVENT, { trafficFile: e.IL_TRAFFIC, worldPhase: { path: e.IL_LEDGER }, log });
console.log(JSON.stringify({ ...r, endedAt: Date.now() }));
`;
const runInterleaved = (driver: string, env: Record<string, string>) => new Promise<{ code: number; out: string }>((done) => {
  const child = spawn(process.execPath, [driver], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += String(chunk); });
  child.stderr.on('data', (chunk) => { out += String(chunk); });
  child.on('close', (code) => done({ code: code ?? 1, out }));
});
const waitFor = async (path: string) => { for (let i = 0; i < 400 && !existsSync(path); i += 1) await new Promise((r) => setTimeout(r, 25)); };

test('two release processes interleaving on the traffic lock: the newer window stays closed in both orders', async () => {
  for (const holder of ['stale-failed', 'newer-cut'] as const) {
    const { root, trafficFile, ledger, options } = phaseFixture(`release-world-phase-interleave-${holder}-`);
    try {
      // run A opened its window (newer-cut: before phase facts existed, so B's cut is the one that writes — and holds — the lock)
      await applyReleaseTrafficEvent(phaseContext('traffic-cut-start', 'run-a'), 'cut-start', holder === 'stale-failed' ? options : { trafficFile });
      const driver = join(root, 'driver.ts');
      writeFileSync(driver, INTERLEAVE_DRIVER);
      const failedA = { IL_CONTEXT: JSON.stringify(phaseContext('traffic-failed-restore', 'run-a')), IL_EVENT: 'failed' };
      const cutB = { IL_CONTEXT: JSON.stringify({ ...phaseContext('traffic-cut-start', 'run-b'), input: { version: '0.4.17', previousVersion: '0.4.16' } }),
        IL_EVENT: 'cut-start' };
      const [first, second] = holder === 'stale-failed' ? [failedA, cutB] : [cutB, failedA];
      const mark = join(root, 'held');
      const base = { IL_TRAFFIC: trafficFile, IL_LEDGER: ledger, IL_MARK: mark, NODE_ENV: 'test' };
      const holding = runInterleaved(driver, { ...base, ...first, IL_HOLD_MS: '1500' });
      await waitFor(mark);
      expect(existsSync(mark)).toBe(true); // the holder is inside its phase write, lock held
      const startedSecond = Date.now();
      const waiting = runInterleaved(driver, { ...base, ...second, IL_HOLD_MS: '0' });
      const [h, w] = await Promise.all([holding, waiting]);
      expect(h.code).toBe(0);
      expect(w.code).toBe(0);
      const hEnd = JSON.parse(h.out.trim().split('\n').at(-1)!).endedAt as number;
      const wEnd = JSON.parse(w.out.trim().split('\n').at(-1)!).endedAt as number;
      expect(wEnd).toBeGreaterThanOrEqual(hEnd); // the second process waited for the lock
      expect(wEnd - startedSecond).toBeGreaterThan(500);
      // stale-failed holds: A restores (default) then B cuts (gate-window) · newer-cut holds: B cuts, A's late failed is ignored
      expect(phaseRows(ledger).map((row) => row.state)).toEqual(holder === 'stale-failed' ? ['gate-window', 'dev-normal', 'gate-window'] : ['gate-window']);
      expect(worldPhaseRailRefusal(readWorldPhase({ path: ledger }))).toContain('world phase gate-window does not allow rail installation');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('a resumed cut whose traffic cannot be decided still closes rail — unverified fails closed, not to the run order (r4 delta)', async () => {
  const { root, trafficFile, ledger, options } = phaseFixture('release-world-phase-resume-unverified-');
  try {
    await applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', options);
    await applyReleaseTrafficEvent(phaseContext('traffic-failed-restore'), 'failed', options); // interrupted: window closed, rail open
    expect(worldPhaseRailRefusal(readWorldPhase({ path: ledger }))).toBeNull();
    rmSync(trafficFile); // the resumed cut-start cannot read traffic
    await expect(applyReleaseTrafficEvent(phaseContext('traffic-cut-start'), 'cut-start', options)).rejects.toThrow('traffic file does not exist');
    expect(phaseRows(ledger).map((row) => row.state)).toEqual(['gate-window', 'dev-normal', 'gate-window']);
    expect(worldPhaseRailRefusal(readWorldPhase({ path: ledger }))).toContain('world phase gate-window does not allow rail installation');
    // the resumed run then ends with traffic still unreadable — its verify reopens rail
    await expect(applyReleaseTrafficEvent(phaseContext('traffic-verify-complete', 'phase-run', published), 'verify-complete', options)).rejects.toThrow();
    expect(phaseRows(ledger).at(-1)?.state).toBe('dev-normal');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an old run late unverified failed cannot reopen a newer run window (r5 delta · asymmetric fail-closed)', async () => {
  const { root, trafficFile, ledger, options } = phaseFixture('release-world-phase-late-unverified-');
  try {
    await applyReleaseTrafficEvent(phaseContext('traffic-cut-start', 'run-a'), 'cut-start', options);
    const newer: GraphContext = { ...phaseContext('traffic-cut-start', 'run-b'), input: { version: '0.4.17', previousVersion: '0.4.16' } };
    await applyReleaseTrafficEvent(newer, 'cut-start', options);
    // run A's failed arrives late and cannot take the traffic lock (unverified)
    mkdirSync(`${trafficFile}.lock.d`);
    writeFileSync(`${trafficFile}.lock.d/pid`, '1\n');
    const logs: string[] = [];
    await expect(applyReleaseTrafficEvent(phaseContext('traffic-failed-restore', 'run-a'), 'failed', { ...options, lockTimeoutMs: 1, log: (event) => logs.push(event) }))
      .rejects.toThrow('traffic lock timeout');
    expect(logs).toContain('world-phase-open-refused');
    expect(phaseRows(ledger).at(-1)).toMatchObject({ state: 'gate-window', ref: phaseRef('0.4.17', 'run-b') });
    expect(worldPhaseRailRefusal(readWorldPhase({ path: ledger }))).toContain('world phase gate-window does not allow rail installation');
    // run B itself (its own window) may still reopen while unverified
    await expect(applyReleaseTrafficEvent({ ...newer, nodeId: 'traffic-failed-restore' }, 'failed', { ...options, lockTimeoutMs: 1 })).rejects.toThrow();
    expect(phaseRows(ledger).at(-1)).toMatchObject({ state: 'dev-normal', ref: phaseRef('0.4.17', 'run-b') });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a stale run unverified close over a closed window keeps the owner, so its unverified failed cannot reopen it (r6 delta)', async () => {
  const { root, trafficFile, ledger, options } = phaseFixture('release-world-phase-stale-close-');
  try {
    await applyReleaseTrafficEvent(phaseContext('traffic-cut-start', 'run-a'), 'cut-start', options);
    const newer: GraphContext = { ...phaseContext('traffic-cut-start', 'run-b'), input: { version: '0.4.17', previousVersion: '0.4.16' } };
    await applyReleaseTrafficEvent(newer, 'cut-start', options);
    mkdirSync(`${trafficFile}.lock.d`);
    writeFileSync(`${trafficFile}.lock.d/pid`, '1\n');
    const logs: string[] = [];
    const locked = { ...options, lockTimeoutMs: 1, log: (event: string) => logs.push(event) };
    // run A replays its cut while traffic is locked (unverified close over B's closed window) → nothing written
    await expect(applyReleaseTrafficEvent(phaseContext('traffic-cut-start', 'run-a'), 'cut-start', locked)).rejects.toThrow('traffic lock timeout');
    expect(logs).toContain('world-phase-close-kept');
    expect(phaseRows(ledger).at(-1)).toMatchObject({ state: 'gate-window', ref: phaseRef('0.4.17', 'run-b') });
    // … so A's unverified failed is still not the window owner
    await expect(applyReleaseTrafficEvent(phaseContext('traffic-failed-restore', 'run-a'), 'failed', locked)).rejects.toThrow('traffic lock timeout');
    expect(logs).toContain('world-phase-open-refused');
    expect(phaseRows(ledger).at(-1)).toMatchObject({ state: 'gate-window', ref: phaseRef('0.4.17', 'run-b') });
    expect(worldPhaseRailRefusal(readWorldPhase({ path: ledger }))).toContain('world phase gate-window does not allow rail installation');
    // the window's owner B still reopens it with its own unverified failed
    await expect(applyReleaseTrafficEvent({ ...newer, nodeId: 'traffic-failed-restore' }, 'failed', locked)).rejects.toThrow('traffic lock timeout');
    expect(phaseRows(ledger).at(-1)).toMatchObject({ state: 'dev-normal', ref: phaseRef('0.4.17', 'run-b') });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// r8 (review r5–r7: blocking one crossing of two runs let the engine find the mirror crossing) — the window owner is decided by run
// order, so every crossing of two runs is one table: run A (older) and run B (newer) each close (cut-start) then open (failed or
// verify-complete) · every arrival order of those four events (6) · each event verified (traffic decided it) or unverified (the
// traffic lock was held: lock timeout) (16) · B newer by version or by a later start of the same version (2) · the ledger starting
// with no fact (unknown) or with OP's dev-normal (2) · the open event failed or verify-complete (2) = 768 rows. The r6 crossing is
// the row «B.c✓ A.c✗ A.o✗ B.o…», the r7 mirror is «A.c✓ B.c✗ A.o✗ B.o…», and the r8 review's ended window (an older-version hotfix
// cut after the newer run finished, windows not overlapping) is every «B.c B.o A.c A.o» row.
type CrossRun = 'A' | 'B';
type CrossStep = { run: CrossRun; kind: 'close' | 'open'; verified: boolean };
type CrossPair = 'version' | 'same-version-later-start';
type CrossOpen = 'failed' | 'verify-complete';
type CrossInitial = 'unknown' | 'dev-normal';
const CROSS_RUNS: Record<CrossPair, Record<CrossRun, { runId: string; version: string; previousVersion: string; startedAt: string }>> = {
  version: {
    A: { runId: 'run-a', version: '0.4.16', previousVersion: '0.4.15', startedAt: phaseStartedAt },
    B: { runId: 'run-b', version: '0.4.17', previousVersion: '0.4.16', startedAt: phaseStartedAt },
  },
  'same-version-later-start': {
    A: { runId: 'run-a', version: '0.4.16', previousVersion: '0.4.15', startedAt: phaseStartedAt },
    B: { runId: 'run-b', version: '0.4.16', previousVersion: '0.4.15', startedAt: '2026-12-16T05:00:00.000Z' },
  },
};
/** The six arrival orders: A's close before A's open, B's close before B's open. */
const CROSS_ORDERS: CrossRun[][] = [['A', 'A', 'B', 'B'], ['A', 'B', 'A', 'B'], ['A', 'B', 'B', 'A'], ['B', 'A', 'A', 'B'], ['B', 'A', 'B', 'A'], ['B', 'B', 'A', 'A']];
const crossRows = (): Array<{ steps: CrossStep[]; initial: CrossInitial }> => CROSS_ORDERS.flatMap((order) => Array.from({ length: 16 }, (_, bits) => {
  const seen: Partial<Record<CrossRun, boolean>> = {};
  const steps = order.map((run, index) => {
    const step: CrossStep = { run, kind: seen[run] ? 'open' : 'close', verified: !(bits & (1 << index)) };
    seen[run] = true;
    return step;
  });
  return (['unknown', 'dev-normal'] as const).map((initial) => ({ steps, initial }));
}).flat());
const crossLabel = (steps: CrossStep[]) => steps.map((s) => `${s.run}.${s.kind === 'close' ? 'c' : 'o'}${s.verified ? '✓' : '✗'}`).join(' ');

/** The spec, written without the implementation (verified or not, by whichever traffic reason): the owner = the newest run whose
 *  window is live (it closed and has not ended) · a close by the live owner, a newer run, or with no live owner takes the window ·
 *  a close by a run older than the live owner changes nothing · only the owner's open reopens rail, and it ends the window (no
 *  owner: the next close of either run takes it). */
const crossOracle = (steps: CrossStep[], initial: CrossInitial) => {
  let phase: string = initial;
  let owner: CrossRun | undefined;
  let bCutLive = false;
  const states: Array<{ phase: string; owner?: CrossRun; bCutLive: boolean; tookFree: boolean }> = [];
  for (const step of steps) {
    let tookFree = false;
    if (step.kind === 'close') {
      tookFree = !owner;
      if (!owner || owner === step.run || (step.run === 'B' && owner === 'A')) { phase = 'gate-window'; owner = step.run; }
      if (step.run === 'B') bCutLive = true;
    } else {
      if (owner === step.run) { phase = 'dev-normal'; owner = undefined; }
      if (step.run === 'B') bCutLive = false;
    }
    states.push({ phase, ...(owner ? { owner } : {}), bCutLive, tookFree });
  }
  return states;
};

const runCrossTable = async (pair: CrossPair, open: CrossOpen) => {
  const failures: string[] = [];
  let rows = 0;
  for (const { steps, initial } of crossRows()) {
    rows += 1;
    const { root, trafficFile, ledger, options } = phaseFixture('release-world-phase-cross-');
    try {
      if (initial === 'dev-normal') recordWorldPhaseFact({ phase: 'dev-normal', source: 'OP', path: ledger });
      const expected = crossOracle(steps, initial);
      const label = `${pair}/${open}/${initial} ${crossLabel(steps)}`;
      for (const [index, step] of steps.entries()) {
        const run = CROSS_RUNS[pair][step.run];
        const nodeId = step.kind === 'close' ? 'traffic-cut-start' : open === 'failed' ? 'traffic-failed-restore' : 'traffic-verify-complete';
        const event = step.kind === 'close' ? 'cut-start' : open;
        const context: GraphContext = { nodeId, runId: run.runId, startedAt: run.startedAt,
          input: { version: run.version, previousVersion: run.previousVersion }, outputs: event === 'verify-complete' ? published : {} };
        if (step.verified) await applyReleaseTrafficEvent(context, event, { ...options, log: () => {} });
        else {
          mkdirSync(`${trafficFile}.lock.d`);
          writeFileSync(`${trafficFile}.lock.d/pid`, '1\n');
          const error = await applyReleaseTrafficEvent(context, event, { ...options, lockTimeoutMs: 0, log: () => {} }).then(() => '', (e: unknown) => String(e));
          rmSync(`${trafficFile}.lock.d`, { recursive: true, force: true });
          if (!error.includes('traffic lock timeout')) failures.push(`${label} step ${index}: unverified event did not time out (${error})`);
        }
        const rowsNow = phaseRows(ledger);
        const phase = rowsNow.at(-1)?.state ?? 'unknown';
        const railOpen = worldPhaseRailRefusal(readWorldPhase({ path: ledger })) === null;
        // owner read from the rows alone: the run of the last release row, if that row closes rail (an opening row ends the window)
        const lastRelease = rowsNow.filter((row) => row.source === 'graph:release-loop').at(-1);
        const owner = lastRelease && (lastRelease.state === 'gate-window' || lastRelease.state === 'publish')
          ? (lastRelease.ref?.split('@')[1] === 'run-a' ? 'A' : 'B') : undefined;
        const want = expected[index]!;
        if (phase !== want.phase || owner !== want.owner || railOpen !== (want.phase === 'dev-normal')) {
          failures.push(`${label} step ${index}: got ${phase}/${owner ?? '-'}/rail ${railOpen ? 'open' : 'closed'} · want ${want.phase}/${want.owner ?? '-'}`);
          break;
        }
        // invariants, stated apart from the oracle's phase:
        // ① while the newer run's cut is in progress, no event (of either run, verified or not) leaves rail open
        if (want.bCutLive && railOpen) failures.push(`${label} step ${index}: rail open while B's cut is in progress`);
        // ② the owner run's open reopens rail
        if (step.kind === 'open' && expected[index - 1]?.owner === step.run && !railOpen) failures.push(`${label} step ${index}: the owner's ${open} did not reopen rail`);
        // ③ no fact yet (unknown): the first close writes gate-window even unverified (r7 exception)
        if (index === 0 && initial === 'unknown' && phase !== 'gate-window') failures.push(`${label}: the first close over unknown wrote no gate-window`);
        // ④ a close while no window is live (the other run never closed or already ended) takes it — an older run's cut after the
        //    newer run finished closes rail (r8 review: an ended window is not an owner)
        if (step.kind === 'close' && want.tookFree && (railOpen || owner !== step.run)) failures.push(`${label} step ${index}: a close with no live window did not take it`);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
  return { rows, failures };
};

for (const pair of ['version', 'same-version-later-start'] as const) {
  for (const open of ['failed', 'verify-complete'] as const) {
    test(`two runs × close/open × verified/unverified × arrival order — final phase · owner · rail by run order (r8 · ${pair} · ${open})`, async () => {
      const { rows, failures } = await runCrossTable(pair, open);
      expect(rows).toBe(192);
      expect(failures).toEqual([]);
    });
  }
}
